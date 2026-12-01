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
 * 更新清单地址，按国内实际速度排序（实测数据）：
 *   Gitee CDN   ~400ms   ← 首选，直连 CDN，绕过 raw 页面的 60 秒缓存
 *   jsDelivr   ~1200ms   ← 备用
 *   ghproxy     ~800ms   ← 备用
 *   官方 raw    超时     ← 兜底
 */
const MANIFEST_URLS = [
  // Gitee 对象存储直链（raw 页面会 302 到这里，直接写可以少一次跳转且不吃缓存）
  'https://raw.giteeusercontent.com/laomaing/resolve-media-library/raw/main/version.json',
  // Gitee raw 页面（内部会 302，updater 会跟随）
  'https://gitee.com/laomaing/resolve-media-library/raw/main/version.json?t=' + Date.now(),
  // jsDelivr CDN
  'https://cdn.jsdelivr.net/gh/laomaia/resolve-media-library@main/version.json',
  // GitHub 代理
  'https://ghproxy.net/https://raw.githubusercontent.com/laomaia/resolve-media-library/main/version.json',
  // GitHub 官方
  'https://raw.githubusercontent.com/laomaia/resolve-media-library/main/version.json',
];

const DEFAULT_MANIFEST_URL = MANIFEST_URLS[0];
const FALLBACK_URLS = MANIFEST_URLS.slice(1);

const CHECK_TIMEOUT = 12000;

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
  // 用户显式指定地址时只试那一个；否则按可靠性顺序依次重试
  const urls = opts.url ? [opts.url] : MANIFEST_URLS;

  let raw = null;
  let lastError = '';
  const tried = [];

  for (const url of urls) {
    try {
      raw = await fetchText(url);
      break;
    } catch (err) {
      lastError = (err && err.message) || '未知错误';
      tried.push(`${new URL(url).hostname}: ${lastError}`);
      raw = null;
    }
  }

  if (raw === null) {
    return {
      ok: false,
      error: lastError ? `所有地址均失败（${lastError}）` : '无法连接到更新服务器',
      tried,
    };
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, error: '版本信息格式错误' };
  }

  if (!data || typeof data.version !== 'string') {
    return { ok: false, error: '版本信息缺少 version 字段' };
  }

  const hasUpdate = compareVersion(data.version, currentVersion) > 0;

  return {
    ok: true,
    hasUpdate,
    current: String(currentVersion || ''),
    remote: {
      version: data.version,
      notes: typeof data.notes === 'string' ? data.notes : '',
      downloadUrl: typeof data.downloadUrl === 'string' ? data.downloadUrl : '',
      publishedAt: typeof data.publishedAt === 'string' ? data.publishedAt : '',
    },
  };
}

module.exports = {
  DEFAULT_MANIFEST_URL,
  MANIFEST_URLS,
  FALLBACK_URLS,
  parseVersion,
  compareVersion,
  fetchText,
  checkUpdate,
};
