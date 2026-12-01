'use strict';

/**
 * 自动更新检查
 *
 * 从 GitHub 读取 version.json，与本地版本比对。
 * 只做「检查 + 提示 + 打开下载页」，不做自动替换 ——
 * 因为插件文件被达芬奇占用，静默覆盖会损坏插件。
 *
 * version.json 格式：
 *   {
 *     "version": "2.6",
 *     "notes": "更新说明",
 *     "downloadUrl": "https://github.com/.../releases/latest",
 *     "publishedAt": "2026-12-02"
 *   }
 */

const https = require('https');
const http = require('http');
const { URL } = require('url');

/**
 * 更新清单地址，GitHub 优先，失败才回退国内源。
 *
 * 顺序设计：
 *   1. GitHub 代理 ghproxy（国内可通，且内容与 GitHub 一致）
 *   2. GitHub 官方 raw
 *   3. jsDelivr（GitHub 的 CDN 镜像）
 *   4. Gitee 对象存储直链（国内兜底）
 *   5. Gitee raw 页面（带时间戳防缓存）
 *
 * 每个地址的超时是独立的，只要有一个通就返回，不会全部超时。
 */
const GITHUB_MANIFEST =
  'https://raw.githubusercontent.com/laomaia/resolve-media-library/main/version.json';

const MANIFEST_URLS = [
  // GitHub 代理（国内可用，内容来自 GitHub）
  'https://ghproxy.net/' + GITHUB_MANIFEST,
  // GitHub 官方
  GITHUB_MANIFEST,
  // GitHub 的 jsDelivr 镜像
  'https://cdn.jsdelivr.net/gh/laomaia/resolve-media-library@main/version.json',
  // Gitee 对象存储直链（国内兜底）
  'https://raw.giteeusercontent.com/laomaing/resolve-media-library/raw/main/version.json',
  // Gitee raw 页面（带时间戳防 60 秒缓存）
  'https://gitee.com/laomaing/resolve-media-library/raw/main/version.json',
];

const DEFAULT_MANIFEST_URL = MANIFEST_URLS[0];
const FALLBACK_URLS = MANIFEST_URLS.slice(1);

/**
 * 单个地址的超时。
 * GitHub 官方在国内可能很久才失败，所以设短一些（6 秒），
 * 让它快速失败好交给下一个地址；国内源都很快，不需要长超时。
 */
const CHECK_TIMEOUT = 6000;

/** 把 "2.5" / "v2.5" / "2.5.1" 解析成可比较的数字数组 */
function parseVersion(v) {
  return String(v || '')
    .replace(/^v/i, '')
    .trim()
    .split('.')
    .map((s) => {
      const n = parseInt(s.replace(/[^0-9].*$/, ''), 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/**
 * 比较版本
 * @returns {number} a>b 返回 1，a<b 返回 -1，相等 0
 */
function compareVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length, 3);

  for (let i = 0; i < len; i += 1) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

/** 简单 GET，返回文本 */
function fetchText(url, timeout = CHECK_TIMEOUT, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error(`地址无效：${url}`));
      return;
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    const req = lib.get(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        headers: {
          'User-Agent': 'ResolveMediaLibrary/UpdateCheck',
          Accept: 'application/json, text/plain, */*',
          'Cache-Control': 'no-cache',
        },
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
          fetchText(next, timeout, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }

        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          body += c;
          // 防止异常大的响应
          if (body.length > 256 * 1024) res.destroy(new Error('响应过大'));
        });
        res.on('end', () => resolve(body));
        res.on('error', reject);
      }
    );

    req.setTimeout(timeout, () => req.destroy(new Error('检查超时')));
    req.on('error', reject);
  });
}

/**
 * 检查更新
 * @param {string} currentVersion 本地版本
 * @param {object} opts { url?: string }
 * @returns {Promise<{ok:boolean, hasUpdate?:boolean, remote?:object, error?:string}>}
 */
async function checkUpdate(currentVersion, opts = {}) {
  // 用户显式指定地址时只试那一个
  const urls = opts.url ? [opts.url] : MANIFEST_URLS;

  const tried = [];
  let best = null;        // 解析成功的清单里，版本最高的那个
  let lastError = '';

  for (const url of urls) {
    let host = url;
    try {
      host = new URL(url).hostname;
    } catch {
      // 保持原样
    }

    let raw;
    try {
      raw = await fetchText(url);
    } catch (err) {
      lastError = (err && err.message) || '未知错误';
      tried.push(`${host}: ${lastError}`);
      continue;
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      tried.push(`${host}: 格式错误`);
      continue;
    }

    if (!data || typeof data.version !== 'string') {
      tried.push(`${host}: 缺少 version`);
      continue;
    }

    tried.push(`${host}: v${data.version}`);

    // 取版本号最高的那份：避免某个镜像缓存旧版本导致误判「已是最新」
    if (!best || compareVersion(data.version, best.version) > 0) {
      best = data;
    }

    // 提前退出条件：
    //  - 显式指定地址 → 只试一个
    //  - 已经发现比本地新的版本 → 足够判断「有更新」，不再等其它源
    //  - 试完全部 GitHub 源都没发现新版本 → 用 Gitee 兜底确认一次
    if (opts.url) break;
    if (best && compareVersion(best.version, currentVersion) > 0) break;
  }

  if (!best) {
    return {
      ok: false,
      error: lastError ? `所有地址均失败（${lastError}）` : '无法连接到更新服务器',
      tried,
    };
  }

  const data = best;

  const hasUpdate = compareVersion(data.version, currentVersion) > 0;

  return {
    ok: true,
    hasUpdate,
    current: String(currentVersion || ''),
    remote: {
      version: data.version,
      notes: typeof data.notes === 'string' ? data.notes : '',
      downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : '',
      downloadUrlGithub: typeof data.downloadUrlGithub === 'string' ? data.downloadUrlGithub : '',
      publishedAt: typeof data.publishedAt === 'string' ? data.publishedAt : '',
    },
    tried,
  };
}

/**
 * 探测某个 URL 的主机是否可达（只建连，不读内容）
 * @returns {Promise<boolean>}
 */
function probeHost(url, timeout = 4000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve(false);
      return;
    }

    const lib = parsed.protocol === 'https:' ? https : http;
    let settled = false;

    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };

    const req = lib.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname || '/',
        method: 'HEAD',
        headers: { 'User-Agent': 'ResolveMediaLibrary/UpdateCheck' },
      },
      (res) => {
        // 任何 HTTP 响应都说明主机可达
        res.resume();
        done(true);
      }
    );

    req.setTimeout(timeout, () => {
      req.destroy();
      done(false);
    });
    req.on('error', () => done(false));
    req.end();
  });
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  MANIFEST_URLS,
  FALLBACK_URLS,
  parseVersion,
  compareVersion,
  fetchText,
  probeHost,
  checkUpdate,
};
