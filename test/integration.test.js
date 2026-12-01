'use strict';

/**
 * 端到端集成测试
 *
 * 用一个本地 HTTP 服务器模拟坚果云 WebDAV，
 * 验证「列目录 → 下载 → 状态判定 → 拖拽前检查」整条链。
 *
 * 运行： node test/integration.test.js
 */

const assert = require('assert');
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { URL } = require('url');

const { WebDAVClient } = require('../plugin/com.dsh.mediaimport/webdav');
const { LocalLibrary, toLocalPath } = require('../plugin/com.dsh.mediaimport/library');

let passed = 0;
let failed = 0;

function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

function bad(name, err) {
  failed += 1;
  console.log(`  ✗ ${name}`);
  console.log(`      ${err && err.message}`);
}

async function step(name, fn) {
  try {
    await fn();
    ok(name);
  } catch (err) {
    bad(name, err);
  }
}

// ── 假的坚果云 WebDAV 服务器 ───────────────────────────────────
const FILES = {
  '素材库/音效/转场/whoosh_01.wav': Buffer.alloc(48000, 1),
  '素材库/音效/转场/riser_02.wav': Buffer.alloc(96000, 2),
  '素材库/音乐/bgm_happy.mp3': Buffer.alloc(204800, 3),
  '素材库/绿幕/explosion.mp4': Buffer.alloc(512000, 4),
};

const DIRS = new Set([
  '素材库',
  '素材库/音效',
  '素材库/音效/转场',
  '素材库/音乐',
  '素材库/绿幕',
]);

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildPropfind(basePath, relPath) {
  const prefix = relPath ? `${relPath}/` : '';
  const entries = [];

  // 自身
  entries.push({ path: relPath, isDir: true, size: 0 });

  for (const d of DIRS) {
    if (prefix === '' && !d.includes('/')) entries.push({ path: d, isDir: true, size: 0 });
    else if (prefix && d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) {
      entries.push({ path: d, isDir: true, size: 0 });
    }
  }

  for (const [file, buf] of Object.entries(FILES)) {
    if (prefix === '' ) {
      // 根目录只列出直属子项
      if (!file.slice('素材库/'.length).includes('/')) entries.push({ path: file, isDir: false, size: buf.length });
    } else if (file.startsWith(prefix) && !file.slice(prefix.length).includes('/')) {
      entries.push({ path: file, isDir: false, size: buf.length });
    }
  }

  const parts = entries.map((e) => {
    const enc = e.path.split('/').map(encodeURIComponent).join('/');
    const href = `/dav/${enc}${e.isDir ? '/' : ''}`;
    const rt = e.isDir ? '<d:resourcetype><d:collection/></d:resourcetype>' : '<d:resourcetype/>';
    const len = e.isDir ? '' : `<d:getcontentlength>${e.size}</d:getcontentlength>`;
    return `<d:response>
      <d:href>${href}</d:href>
      <d:propstat>
        <d:prop><d:displayname>${escapeXml(path.posix.basename(e.path) || 'dav')}</d:displayname>${rt}${len}</d:prop>
        <d:status>HTTP/1.1 200 OK</d:status>
      </d:propstat>
    </d:response>`;
  });

  return `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">${parts.join('')}</d:multistatus>`;
}

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const parsed = new URL(req.url, 'http://localhost');
      const rel = decodeURIComponent(parsed.pathname.replace(/^\/dav\/?/, '')).replace(/\/$/, '');

      // 认证检查
      const auth = req.headers.authorization || '';
      const expected = `Basic ${Buffer.from('team@example.com:app-pass').toString('base64')}`;
      if (auth !== expected) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
      }

      if (req.method === 'PROPFIND') {
        if (rel && !DIRS.has(rel)) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
        res.end(buildPropfind('/dav', rel));
        return;
      }

      if (req.method === 'GET') {
        const buf = FILES[rel];
        if (!buf) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': buf.length,
        });
        res.end(buf);
        return;
      }

      res.writeHead(405);
      res.end();
    });

    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

(async function main() {
  const { server, port } = await startServer();
  const baseUrl = `http://127.0.0.1:${port}/dav/`;
  const creds = { username: 'team@example.com', password: 'app-pass' };

  console.log('\n== 集成：WebDAV 列目录 ==');

  await step('认证失败给出明确提示', async () => {
    const c = new WebDAVClient({ baseUrl, username: 'team@example.com', password: 'wrong' });
    await assert.rejects(
      () => c.list('素材库'),
      /认证失败/
    );
  });

  await step('列出根目录', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const items = await c.list('素材库');
    assert.ok(items.length >= 3, `应有至少 3 个条目，实际 ${items.length}`);
    assert.ok(items.some((i) => i.isDir && i.name === '音效'));
    assert.ok(items.some((i) => i.isDir && i.name === '音乐'));
  });

  await step('列出子目录并识别文件大小', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const items = await c.list('素材库/音效/转场');
    const wav = items.find((i) => i.name === 'whoosh_01.wav');
    assert.ok(wav, '应找到 whoosh_01.wav');
    assert.strictEqual(wav.size, 48000);
    assert.strictEqual(wav.isDir, false);
  });

  await step('路径不存在时报错', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    await assert.rejects(() => c.list('素材库/不存在'), /路径不存在|列目录失败/);
  });

  await step('walk 递归遍历整棵树', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const res = await c.walk('素材库', { maxDepth: 6 });
    assert.strictEqual(res.files.length, 4, `应找到 4 个文件，实际 ${res.files.length}`);

    const names = res.files.map((f) => f.name).sort();
    assert.deepStrictEqual(names, [
      'bgm_happy.mp3',
      'explosion.mp4',
      'riser_02.wav',
      'whoosh_01.wav',
    ]);
  });

  console.log('\n== 集成：下载与缓存 ==');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-int-'));

  await step('下载文件并写入正确的本地路径', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const rel = '素材库/音效/转场/whoosh_01.wav';
    const local = toLocalPath(root, rel);

    const r = await c.download(rel, local);
    assert.strictEqual(r.size, 48000);

    const st = await fsp.stat(local);
    assert.strictEqual(st.size, 48000, '本地文件大小应与云端一致');
    assert.ok(!fs.existsSync(`${local}.part`), '不应残留 .part 临时文件');
  });

  await step('下载不存在的文件报错', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const local = toLocalPath(root, '素材库/none.wav');
    await assert.rejects(() => c.download('素材库/none.wav', local), /不存在|404/);
  });

  await step('下载进度回调递增', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const rel = '素材库/绿幕/explosion.mp4';
    const local = toLocalPath(root, rel);

    const ratios = [];
    await c.download(rel, local, {
      onProgress: (p) => ratios.push(p.ratio),
    });

    assert.ok(ratios.length > 0, '应有进度回调');
    const last = ratios[ratios.length - 1];
    assert.ok(last > 0.9, `最后进度应接近 1，实际 ${last}`);
  });

  console.log('\n== 集成：索引与状态 ==');

  await step('遍历后建索引，decorate 反映真实状态', async () => {
    const c = new WebDAVClient({ baseUrl, ...creds });
    const res = await c.walk('素材库', { maxDepth: 6 });

    const lib = new LocalLibrary(root);
    await lib.load();
    await lib.saveIndex({
      updatedAt: Date.now(),
      remoteRoot: '素材库',
      files: res.files.map((f) => ({
        path: f.path,
        name: f.name,
        size: f.size,
      })),
      dirs: res.dirs,
    });

    // 只下载其中两个
    for (const rel of ['素材库/音效/转场/whoosh_01.wav', '素材库/绿幕/explosion.mp4']) {
      await c.download(rel, toLocalPath(root, rel));
    }

    const items = lib.decorate();
    assert.strictEqual(items.length, 4);

    const local = items.filter((i) => i.status === 'local');
    const remote = items.filter((i) => i.status === 'remote');
    assert.strictEqual(local.length, 2, `应有两个已下载，实际 ${local.length}`);
    assert.strictEqual(remote.length, 2);

    const wav = items.find((i) => i.name === 'whoosh_01.wav');
    assert.strictEqual(wav.status, 'local');
    assert.deepStrictEqual(wav.category, ['素材库', '音效', '转场'].slice(0, 2));
  });

  await step('文件被截断时判定为不完整', async () => {
    const lib = new LocalLibrary(root);
    await lib.load();

    const target = '素材库/音乐/bgm_happy.mp3';
    const local = toLocalPath(lib.root, target);
    await fsp.mkdir(path.dirname(local), { recursive: true });
    await fsp.writeFile(local, Buffer.alloc(100)); // 只有 100 字节，云端是 204800

    const items = lib.decorate();
    const mp3 = items.find((i) => i.name === 'bgm_happy.mp3');
    assert.strictEqual(mp3.status, 'partial');
  });

  await step('拖拽前检查：未下载的文件本地不存在', async () => {
    const lib = new LocalLibrary(root);
    await lib.load();

    const notDownloaded = toLocalPath(lib.root, '素材库/音效/转场/riser_02.wav');
    assert.ok(!fs.existsSync(notDownloaded), '未下载的文件不应存在于本地');

    const downloaded = toLocalPath(lib.root, '素材库/音效/转场/whoosh_01.wav');
    assert.ok(fs.existsSync(downloaded), '已下载的文件应存在');
    const st = await fsp.stat(downloaded);
    assert.ok(st.isFile());
  });

  await step('清理缓存后索引仍在', async () => {
    const lib = new LocalLibrary(root);
    await lib.load();
    await lib.clearLocal();

    assert.strictEqual(lib.getIndex().files.length, 4, '索引应保留');
    assert.strictEqual(lib.stats().localCount, 0, '本地应为空');
  });

  // 清理
  fs.rmSync(root, { recursive: true, force: true });
  server.close();

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
