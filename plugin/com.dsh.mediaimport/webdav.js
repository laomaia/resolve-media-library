'use strict';

/**
 * 极简 WebDAV 客户端（纯 Node 内置模块，零第三方依赖）
 *
 * 只实现素材库需要的三个动作：
 *   - PROPFIND 列目录
 *   - GET      下载文件
 *   - 递归遍历整棵目录树
 *
 * 坚果云注意点：
 *   - 必须用「应用密码」，不是登录密码
 *   - 免费版限制 600 次请求 / 30 分钟，所以遍历必须串行且带缓存
 *   - 单次请求最多返回 750 个条目，需要分页（这里用 Depth:1 逐层规避）
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { URL } = require('url');

const DEFAULTS = {
  timeout: 30000,
  maxRedirects: 5,
  maxDepth: 8,
  maxEntries: 5000,
  userAgent: 'ResolveMediaLibrary/1.0',
};

// ── 工具 ──────────────────────────────────────────────────────

/** 逐段百分号编码，保留斜杠 */
function encodePath(p) {
  return String(p)
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** 规范化远程相对路径：统一斜杠、折叠重复斜杠、去掉首尾斜杠 */
function normalizeRemotePath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function joinRemote(base, rel) {
  const a = normalizeRemotePath(base);
  const b = normalizeRemotePath(rel);
  if (!a) return b;
  if (!b) return a;
  return `${a}/${b}`;
}

/** 从完整 href 里剥掉 WebDAV 根路径，得到相对路径 */
function relativeFromHref(href, basePath) {
  if (!href) return '';
  let p = String(href).trim();

  if (/^https?:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      return '';
    }
  } else {
    p = p.split('#')[0].split('?')[0];
  }

  p = safeDecode(p);
  const bp = safeDecode(String(basePath || '')).replace(/\/+$/, '');

  if (bp && p.startsWith(bp)) p = p.slice(bp.length);
  return normalizeRemotePath(p);
}

// ── WebDAV 响应解析 ───────────────────────────────────────────

/**
 * 解析 207 Multi-Status。
 * 不同服务器命名空间前缀不同（D:、d:、ns1:、或无前缀），
 * 所以匹配标签时统一忽略前缀。
 */
function parseMultiStatus(xml, basePath) {
  const text = String(xml || '');
  const results = [];

  const responseRe = /<\w*:?response\b[^>]*>([\s\S]*?)<\/\w*:?response>/gi;
  let match;

  while ((match = responseRe.exec(text)) !== null) {
    const block = match[1];

    // 优先取 status 为 200 的 propstat，避免把 404 的属性当成有效值
    let scope = block;
    const propstats = block.match(/<\w*:?propstat\b[^>]*>([\s\S]*?)<\/\w*:?propstat>/gi);
    if (propstats && propstats.length > 0) {
      const ok = propstats.find((ps) => {
        const sm = ps.match(/<\w*:?status\b[^>]*>([\s\S]*?)<\/\w*:?status>/i);
        return sm && /\b200\b/.test(sm[1]);
      });
      if (ok) scope = ok;
    }

    const hrefMatch = scope.match(/<\w*:?href\b[^>]*>([\s\S]*?)<\/\w*:?href>/i)
      || block.match(/<\w*:?href\b[^>]*>([\s\S]*?)<\/\w*:?href>/i);
    if (!hrefMatch) continue;

    const hrefRaw = hrefMatch[1].trim();
    const relPath = relativeFromHref(hrefRaw, basePath);
    const isCollection = /<\w*:?collection\b/i.test(scope);

    const lenMatch = scope.match(/<\w*:?getcontentlength\b[^>]*>\s*(\d+)\s*<\//i);
    const mtimeMatch = scope.match(/<\w*:?getlastmodified\b[^>]*>([\s\S]*?)<\/\w*:?getlastmodified>/i);
    const ctypeMatch = scope.match(/<\w*:?getcontenttype\b[^>]*>([\s\S]*?)<\/\w*:?getcontenttype>/i);
    const dispMatch = scope.match(/<\w*:?displayname\b[^>]*>([\s\S]*?)<\/\w*:?displayname>/i);

    const segments = relPath.split('/').filter(Boolean);
    const name = segments.length > 0 ? segments[segments.length - 1] : '';

    results.push({
      path: relPath,
      name: (dispMatch ? safeXmlText(dispMatch[1]) : '') || name,
      isDir: isCollection,
      size: lenMatch ? Number(lenMatch[1]) : 0,
      mtime: mtimeMatch ? safeXmlText(mtimeMatch[1]) : '',
      contentType: ctypeMatch ? safeXmlText(ctypeMatch[1]) : '',
    });
  }

  return results;
}

function safeXmlText(s) {
  return String(s || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

// ── 客户端 ────────────────────────────────────────────────────

class WebDAVClient {
  constructor(options = {}) {
    const baseUrl = String(options.baseUrl || '').trim();
    if (!baseUrl) throw new Error('缺少 WebDAV 地址');

    const parsed = new URL(baseUrl);
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('WebDAV 地址必须以 http:// 或 https:// 开头');

    this.baseUrl = baseUrl;
    this.origin = parsed.origin;
    // 形如 /dav；用于把服务器返回的绝对路径还原成相对路径
    this.basePath = safeDecode(parsed.pathname).replace(/\/+$/, '');

    this.username = String(options.username || '');
    this.password = String(options.password || '');
    this.timeout = Number(options.timeout) || DEFAULTS.timeout;
    this.maxRedirects = Number(options.maxRedirects) || DEFAULTS.maxRedirects;
    this.userAgent = options.userAgent || DEFAULTS.userAgent;
  }

  /** 相对路径 → 完整请求地址 */
  buildUrl(relPath) {
    const enc = encodePath(normalizeRemotePath(relPath));
    const tail = enc ? `/${enc}` : '';
    return `${this.origin}${this.basePath}${tail}`;
  }

  authHeader() {
    if (!this.username && !this.password) return null;
    const raw = `${this.username}:${this.password}`;
    return `Basic ${Buffer.from(raw, 'utf8').toString('base64')}`;
  }

  /** 发一个请求，自动处理重定向；返回 { statusCode, headers, body } */
  request(method, url, { headers = {}, body = null, wantBody = true, onData = null } = {}, redirectsLeft = this.maxRedirects) {
    return new Promise((resolve, reject) => {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        reject(new Error(`地址无效：${url}`));
        return;
      }

      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : http;

      const finalHeaders = {
        'User-Agent': this.userAgent,
        Accept: '*/*',
        ...headers,
      };

      // 只在同源时附加凭据，避免重定向把密码带到第三方主机
      const sameOrigin = parsed.origin === this.origin;
      const auth = this.authHeader();
      if (auth && sameOrigin) finalHeaders.Authorization = auth;

      if (body !== null) {
        finalHeaders['Content-Length'] = Buffer.byteLength(body);
      }

      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (isHttps ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method,
          headers: finalHeaders,
        },
        (res) => {
          const status = res.statusCode || 0;

          // 重定向
          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            if (redirectsLeft <= 0) {
              reject(new Error('重定向次数过多'));
              return;
            }
            const next = new URL(res.headers.location, url).toString();
            const nextMethod = status === 303 ? 'GET' : method;
            const nextBody = nextMethod === 'GET' ? null : body;
            this.request(nextMethod, next, { headers, body: nextBody, wantBody, onData }, redirectsLeft - 1)
              .then(resolve, reject);
            return;
          }

          const chunks = [];
          res.on('data', (chunk) => {
            if (onData) onData(chunk, res);
            else if (wantBody) chunks.push(chunk);
          });
          res.on('end', () => {
            resolve({
              statusCode: status,
              headers: res.headers,
              body: wantBody ? Buffer.concat(chunks).toString('utf8') : '',
            });
          });
          res.on('error', reject);
        }
      );

      req.setTimeout(this.timeout, () => {
        req.destroy(new Error('请求超时'));
      });
      req.on('error', reject);
      if (body !== null) req.write(body);
      req.end();
    });
  }

  /** 列一层目录 */
  async propfind(relPath, depth = '1') {
    const url = this.buildUrl(relPath);
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<d:propfind xmlns:d="DAV:"><d:prop>' +
      '<d:displayname/><d:resourcetype/><d:getcontentlength/>' +
      '<d:getlastmodified/><d:getcontenttype/>' +
      '</d:prop></d:propfind>';

    const res = await this.request('PROPFIND', url, {
      headers: {
        Depth: depth,
        'Content-Type': 'application/xml; charset=utf-8',
      },
      body,
    });

    if (res.statusCode === 401) throw new Error('认证失败：请检查账号和「应用密码」');
    if (res.statusCode === 403) throw new Error('没有访问权限');
    if (res.statusCode === 404) throw new Error('云端路径不存在');
    if (res.statusCode !== 207 && res.statusCode !== 200) {
      throw new Error(`列目录失败（HTTP ${res.statusCode}）`);
    }

    return parseMultiStatus(res.body, this.basePath);
  }

  /** 列出某目录的直接子项（去掉代表自身的条目） */
  async list(relPath) {
    const items = await this.propfind(relPath, '1');
    const self = normalizeRemotePath(relPath).toLowerCase();
    return items.filter((it) => {
      const p = normalizeRemotePath(it.path).toLowerCase();
      return p && p !== self;
    });
  }

  /**
   * 递归遍历目录树
   * @returns {Promise<{ files: object[], dirs: string[], truncated: boolean, requests: number }>}
   */
  async walk(relPath, options = {}) {
    const maxDepth = Number(options.maxDepth) || DEFAULTS.maxDepth;
    const maxEntries = Number(options.maxEntries) || DEFAULTS.maxEntries;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const isCancelled = typeof options.isCancelled === 'function' ? options.isCancelled : () => false;

    const root = normalizeRemotePath(relPath);
    const files = [];
    const dirs = [];
    let requests = 0;
    let truncated = false;

    const queue = [{ path: root, depth: 0 }];

    while (queue.length > 0) {
      if (isCancelled()) break;

      const current = queue.shift();

      let items;
      try {
        items = await this.list(current.path);
        requests += 1;
      } catch (err) {
        // 单个目录失败不应中断整次遍历
        dirs.push(current.path);
        if (onProgress) onProgress({ requests, files: files.length, current: current.path, error: err.message });
        continue;
      }

      for (const item of items) {
        if (item.isDir) {
          dirs.push(item.path);
          if (current.depth + 1 < maxDepth) {
            queue.push({ path: item.path, depth: current.depth + 1 });
          } else {
            truncated = true;
          }
        } else {
          if (files.length >= maxEntries) {
            truncated = true;
            continue;
          }
          files.push(item);
        }
      }

      if (onProgress) {
        onProgress({ requests, files: files.length, current: current.path, error: '' });
      }

      if (files.length >= maxEntries) {
        truncated = true;
        break;
      }
    }

    return { files, dirs, truncated, requests };
  }

  /**
   * 下载文件到本地路径
   * 先写 .part，完成后再改名，避免半截文件被当成已下载
   */
  async download(relPath, localPath, options = {}) {
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    const isCancelled = typeof options.isCancelled === 'function' ? options.isCancelled : () => false;

    const url = this.buildUrl(relPath);
    await fsp.mkdir(path.dirname(localPath), { recursive: true });
    const partPath = `${localPath}.part`;

    return new Promise((resolve, reject) => {
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        reject(new Error(`地址无效：${url}`));
        return;
      }

      const lib = parsed.protocol === 'https:' ? https : http;
      const headers = { 'User-Agent': this.userAgent };
      const auth = this.authHeader();
      if (auth) headers.Authorization = auth;

      const req = lib.request(
        {
          protocol: parsed.protocol,
          hostname: parsed.hostname,
          port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
          path: `${parsed.pathname}${parsed.search}`,
          method: 'GET',
          headers,
        },
        (res) => {
          const status = res.statusCode || 0;

          if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
            res.resume();
            const next = new URL(res.headers.location, url).toString();
            // 跟随重定向重新下载
            this.downloadAbsolute(next, localPath, options).then(resolve, reject);
            return;
          }

          if (status === 401) {
            res.resume();
            reject(new Error('认证失败：请检查账号和「应用密码」'));
            return;
          }
          if (status === 404) {
            res.resume();
            reject(new Error('云端文件不存在'));
            return;
          }
          if (status !== 200) {
            res.resume();
            reject(new Error(`下载失败（HTTP ${status}）`));
            return;
          }

          const total = Number(res.headers['content-length']) || 0;
          let received = 0;
          const out = fs.createWriteStream(partPath);
          let settled = false;

          const fail = (err) => {
            if (settled) return;
            settled = true;
            out.destroy();
            fsp.unlink(partPath).catch(() => {});
            reject(err);
          };

          res.on('data', (chunk) => {
            if (isCancelled()) {
              req.destroy();
              fail(new Error('已取消'));
              return;
            }
            received += chunk.length;
            if (onProgress) onProgress({ received, total, ratio: total > 0 ? received / total : 0 });
          });

          res.on('error', fail);
          out.on('error', fail);

          res.pipe(out);

          out.on('finish', async () => {
            if (settled) return;
            settled = true;
            try {
              if (total > 0 && received !== total) {
                await fsp.unlink(partPath).catch(() => {});
                reject(new Error(`下载不完整（${received}/${total} 字节）`));
                return;
              }
              await fsp.rename(partPath, localPath);
              resolve({ size: received });
            } catch (err) {
              reject(err);
            }
          });
        }
      );

      req.setTimeout(this.timeout, () => req.destroy(new Error('下载超时')));
      req.on('error', (err) => {
        fsp.unlink(partPath).catch(() => {});
        reject(err);
      });
      req.end();
    });
  }

  /** 供重定向复用：按完整 URL 下载 */
  async downloadAbsolute(absUrl, localPath, options = {}) {
    const tmpClient = new WebDAVClient({
      baseUrl: absUrl,
      username: this.username,
      password: this.password,
      timeout: this.timeout,
    });
    return tmpClient.download('', localPath, options);
  }

  /** 测试连接 */
  async testConnection() {
    const items = await this.propfind('', '1');
    return { ok: true, entries: items.length };
  }
}

module.exports = {
  WebDAVClient,
  DEFAULTS,
  encodePath,
  normalizeRemotePath,
  joinRemote,
  relativeFromHref,
  parseMultiStatus,
};
