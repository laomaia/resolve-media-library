'use strict';

/**
 * 自动更新安装器
 *
 * 流程：
 *   1. 从多个源依次尝试下载 zip（GitHub 优先，失败回退 Gitee）
 *   2. 解压到临时目录
 *   3. 校验包内容（必须有 manifest.xml）
 *   4. 备份当前插件目录
 *   5. 逐个复制新文件（跳过被占用的 .node）
 *   6. 失败则回滚
 *
 * 重要：达芬奇运行时 JS/HTML/CSS 可以覆盖，但 WorkflowIntegration.node
 * 被占用无法替换。该文件是达芬奇官方桥接模块，版本更新不需要它变化，
 * 所以直接跳过 —— 保留下来的旧 .node 仍然可用。
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { URL } = require('url');
const { execFile } = require('child_process');

/** 下载源，GitHub 优先，失败回退 Gitee */
function buildAssetUrls(version) {
  const v = String(version || '').replace(/^v/i, '');
  const tag = `v${v}`;
  const name = `resolve-media-library-${tag}.zip`;

  return [
    // GitHub Release 附件
    `https://github.com/laomaia/resolve-media-library/releases/download/${tag}/${name}`,
    // GitHub 代理
    `https://ghproxy.net/https://github.com/laomaia/resolve-media-library/releases/download/${tag}/${name}`,
    // Gitee 发行版附件
    `https://gitee.com/laomaing/resolve-media-library/releases/download/${tag}/${name}`,
  ];
}

/** 下载到本地文件，支持重定向，返回 { ok, path, source, error } */
function downloadTo(url, destPath, opts = {}) {
  const timeout = Number(opts.timeout) || 60000;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const redirectsLeft = opts.redirectsLeft === undefined ? 5 : opts.redirectsLeft;

  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`地址无效: ${url}`));
      return;
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        headers: { 'User-Agent': 'ResolveMediaLibrary/Updater', Accept: '*/*' },
      },
      (res) => {
        const status = res.statusCode || 0;

        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error('重定向次数过多'));
            return;
          }
          const next = new URL(res.headers.location, url).toString();
          downloadTo(next, destPath, { timeout, onProgress, redirectsLeft: redirectsLeft - 1 })
            .then(resolve, reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }

        const total = Number(res.headers['content-length']) || 0;
        let received = 0;

        const out = fs.createWriteStream(destPath);
        let settled = false;
        const fail = (err) => {
          if (settled) return;
          settled = true;
          out.destroy();
          fsp.unlink(destPath).catch(() => {});
          reject(err);
        };

        res.on('data', (chunk) => {
          received += chunk.length;
          if (onProgress) onProgress({ received, total, ratio: total > 0 ? received / total : 0 });
        });
        res.on('error', fail);
        out.on('error', fail);
        res.pipe(out);

        out.on('finish', () => {
          if (settled) return;
          settled = true;
          if (total > 0 && received !== total) {
            fsp.unlink(destPath).catch(() => {});
            reject(new Error(`下载不完整 (${received}/${total})`));
            return;
          }
          resolve({ ok: true, path: destPath, size: received });
        });
      }
    );

    req.setTimeout(timeout, () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

/** 用系统自带 tar 解压 zip（Windows 10+ 自带 bsdtar） */
function extractZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    fsp.mkdir(destDir, { recursive: true })
      .then(() => {
        execFile('tar', ['-xf', zipPath, '-C', destDir], { timeout: 60000 }, (err, stdout, stderr) => {
          if (err) {
            reject(new Error(`解压失败: ${stderr || err.message}`));
            return;
          }
          resolve({ ok: true, dir: destDir });
        });
      })
      .catch(reject);
  });
}

/** 在解压目录里找到插件文件夹（含 manifest.xml 的那层） */
async function findPluginDir(rootDir) {
  const target = 'com.dsh.mediaimport';

  // 优先找同名目录
  const candidates = [
    path.join(rootDir, target),
    rootDir,
  ];

  for (const dir of candidates) {
    try {
      const st = await fsp.stat(path.join(dir, 'manifest.xml'));
      if (st.isFile()) return dir;
    } catch {
      // 继续
    }
  }

  // 兜底：递归找 manifest.xml
  const stack = [rootDir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const p = path.join(cur, e.name);
      if (e.isDirectory()) {
        stack.push(p);
      } else if (e.name === 'manifest.xml') {
        return cur;
      }
    }
  }

  throw new Error('压缩包里找不到 manifest.xml');
}

/**
 * 把新版本装到目标目录
 *
 * @param {string} srcDir   解压出来的插件目录
 * @param {string} targetDir 已安装的插件目录
 * @returns {Promise<{ok:boolean, copied:number, skipped:string[], error?:string}>}
 */
async function installFiles(srcDir, targetDir) {
  const skipped = [];
  let copied = 0;

  const walk = async (rel) => {
    const srcPath = path.join(srcDir, rel);
    const entries = await fsp.readdir(srcPath, { withFileTypes: true });

    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      const srcChild = path.join(srcDir, childRel);
      const dstChild = path.join(targetDir, childRel);

      if (entry.isDirectory()) {
        await fsp.mkdir(dstChild, { recursive: true });
        await walk(childRel);
        continue;
      }

      // .node 被达芬奇占用，跳过（它是官方桥接模块，不需要更新）
      if (entry.name.toLowerCase().endsWith('.node')) {
        try {
          await fsp.access(dstChild);
          skipped.push(childRel);
          continue;
        } catch {
          // 目标不存在，可以写入
        }
      }

      try {
        await fsp.mkdir(path.dirname(dstChild), { recursive: true });
        await fsp.copyFile(srcChild, dstChild);
        copied += 1;
      } catch (err) {
        const code = err && err.code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          skipped.push(childRel);
        } else {
          throw err;
        }
      }
    }
  };

  await walk('');
  return { ok: true, copied, skipped };
}

/** 备份当前插件目录 */
async function backupDir(targetDir, backupRoot) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupRoot, `backup-${stamp}`);

  await fsp.mkdir(dest, { recursive: true });

  const walk = async (rel) => {
    const srcPath = path.join(targetDir, rel);
    const entries = await fsp.readdir(srcPath, { withFileTypes: true });

    for (const entry of entries) {
      const childRel = rel ? path.join(rel, entry.name) : entry.name;
      const srcChild = path.join(targetDir, childRel);
      const dstChild = path.join(dest, childRel);

      if (entry.isDirectory()) {
        await fsp.mkdir(dstChild, { recursive: true });
        await walk(childRel);
      } else {
        // .node 占用了也要尽量备份（读一般没问题）
        try {
          await fsp.copyFile(srcChild, dstChild);
        } catch {
          // 备份失败不影响主流程
        }
      }
    }
  };

  try {
    await walk('');
    return { ok: true, path: dest };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '备份失败' };
  }
}

module.exports = {
  buildAssetUrls,
  downloadTo,
  extractZip,
  findPluginDir,
  installFiles,
  backupDir,
};
