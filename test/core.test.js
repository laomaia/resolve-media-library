'use strict';

/**
 * 核心逻辑测试（不依赖 Electron / 网络）
 * 运行： node test/core.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  normalizeRemotePath,
  joinRemote,
  encodePath,
  relativeFromHref,
  parseMultiStatus,
} = require('../plugin/com.dsh.mediaimport/webdav');

const {
  toLocalPath,
  toRemotePath,
  classifyEntry,
  firstSegments,
  LocalLibrary,
} = require('../plugin/com.dsh.mediaimport/library');

const { mergeConfig } = require('../plugin/com.dsh.mediaimport/config');

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message}`);
  }
}

async function testAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}`);
    console.log(`      ${err && err.message}`);
  }
}

// 真实坚果云风格的 PROPFIND 响应（带命名空间前缀）
const PROPFIND_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/%E7%B4%A0%E6%9D%90%E5%BA%93/</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>素材库</d:displayname>
        <d:resourcetype><d:collection/></d:resourcetype>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/%E7%B4%A0%E6%9D%90%E5%BA%93/whoosh_01.wav</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>whoosh_01.wav</d:displayname>
        <d:resourcetype/>
        <d:getcontentlength>48000</d:getcontentlength>
        <d:getlastmodified>Mon, 01 Dec 2026 10:00:00 GMT</d:getlastmodified>
        <d:getcontenttype>audio/wav</d:getcontenttype>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/%E7%B4%A0%E6%9D%90%E5%BA%93/bgm_happy.mp3</d:href>
    <d:propstat>
      <d:prop>
        <d:displayname>bgm_happy.mp3</d:displayname>
        <d:resourcetype/>
        <d:getcontentlength>5242880</d:getcontentlength>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

(async function main() {
  console.log('\n== webdav：路径处理 ==');

  test('normalizeRemotePath 统一斜杠与首尾', () => {
    assert.strictEqual(normalizeRemotePath('/a/b/'), 'a/b');
    assert.strictEqual(normalizeRemotePath('a\\b'), 'a/b');
    assert.strictEqual(normalizeRemotePath('///a///b///'), 'a/b');
  });

  test('joinRemote 拼接路径', () => {
    assert.strictEqual(joinRemote('/素材库', '音效/a.wav'), '素材库/音效/a.wav');
    assert.strictEqual(joinRemote('', 'a.wav'), 'a.wav');
    assert.strictEqual(joinRemote('素材库', ''), '素材库');
  });

  test('encodePath 只编码内容不编码斜杠', () => {
    assert.strictEqual(encodePath('音效/转场/a.wav'), '%E9%9F%B3%E6%95%88/%E8%BD%AC%E5%9C%BA/a.wav');
    assert.strictEqual(encodePath('a/b'), 'a/b');
  });

  test('relativeFromHref 剥离 WebDAV 根路径', () => {
    assert.strictEqual(
      relativeFromHref('/dav/%E7%B4%A0%E6%9D%90%E5%BA%93/a.wav', '/dav'),
      '素材库/a.wav'
    );
    assert.strictEqual(
      relativeFromHref('https://dav.jianguoyun.com/dav/x/y.mp3', '/dav'),
      'x/y.mp3'
    );
  });

  console.log('\n== webdav：207 解析 ==');

  test('解析文件与目录', () => {
    const items = parseMultiStatus(PROPFIND_XML, '/dav');
    assert.strictEqual(items.length, 3);

    const dir = items.find((i) => i.isDir);
    assert.ok(dir, '应识别出目录');
    assert.strictEqual(dir.path, '素材库');

    const wav = items.find((i) => i.name === 'whoosh_01.wav');
    assert.ok(wav, '应找到 wav 文件');
    assert.strictEqual(wav.isDir, false);
    assert.strictEqual(wav.size, 48000);
    assert.strictEqual(wav.contentType, 'audio/wav');

    const mp3 = items.find((i) => i.name === 'bgm_happy.mp3');
    assert.strictEqual(mp3.size, 5242880);
  });

  test('兼容无前缀命名空间', () => {
    const xml = `<?xml version="1.0"?>
      <multistatus xmlns="DAV:">
        <response>
          <href>/dav/test.mov</href>
          <propstat>
            <prop><resourcetype/><getcontentlength>1024</getcontentlength></prop>
            <status>HTTP/1.1 200 OK</status>
          </propstat>
        </response>
      </multistatus>`;
    const items = parseMultiStatus(xml, '/dav');
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].name, 'test.mov');
    assert.strictEqual(items[0].size, 1024);
  });

  test('忽略 404 的 propstat 块', () => {
    const xml = `<multistatus xmlns:d="DAV:">
      <d:response>
        <d:href>/dav/x.wav</d:href>
        <d:propstat>
          <d:prop><d:getcontentlength/></d:prop>
          <d:status>HTTP/1.1 404 Not Found</d:status>
        </d:propstat>
        <d:propstat>
          <d:prop><d:getcontentlength>999</d:getcontentlength></d:prop>
          <d:status>HTTP/1.1 200 OK</d:status>
        </d:propstat>
      </d:response>
    </multistatus>`;
    const items = parseMultiStatus(xml, '/dav');
    assert.strictEqual(items[0].size, 999, '应取 200 的 propstat');
  });

  test('空响应不崩', () => {
    assert.deepStrictEqual(parseMultiStatus('', '/dav'), []);
    assert.deepStrictEqual(parseMultiStatus(null, '/dav'), []);
  });

  console.log('\n== library：路径与状态 ==');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-lib-'));

  test('toLocalPath 防路径穿越', () => {
    const root = 'C:\\lib';
    const p = toLocalPath(root, '音效/a.wav');
    assert.ok(p.endsWith(path.join('media', '音效', 'a.wav')));

    assert.throws(() => toLocalPath(root, '../../evil.txt'), /非法路径/);
  });

  test('toRemotePath 与 toLocalPath 互逆', () => {
    const root = 'C:\\lib';
    const local = toLocalPath(root, '音效/转场/a.wav');
    assert.strictEqual(toRemotePath(root, local), '音效/转场/a.wav');
  });

  test('firstSegments 取分类', () => {
    assert.deepStrictEqual(firstSegments('音效/转场/a.wav', 2), ['音效', '转场']);
    assert.deepStrictEqual(firstSegments('a.wav', 2), []);
  });

  test('classifyEntry 三种状态', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cls-'));

    // 不存在 → remote
    const missing = path.join(dir, 'none.wav');
    assert.strictEqual(classifyEntry({ size: 100 }, missing).status, 'remote');

    // 大小一致 → local
    const ok = path.join(dir, 'ok.wav');
    fs.writeFileSync(ok, Buffer.alloc(100));
    assert.strictEqual(classifyEntry({ size: 100 }, ok).status, 'local');

    // 大小不符 → partial
    const part = path.join(dir, 'part.wav');
    fs.writeFileSync(part, Buffer.alloc(50));
    assert.strictEqual(classifyEntry({ size: 100 }, part).status, 'partial');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log('\n== library：索引与统计 ==');

  await testAsync('LocalLibrary 保存并读取索引', async () => {
    const lib = new LocalLibrary(path.join(tmpRoot, 'lib1'));
    await lib.load();

    await lib.saveIndex({
      updatedAt: 12345,
      remoteRoot: '素材库',
      files: [
        { path: '音效/a.wav', name: 'a.wav', size: 100 },
        { path: '音乐/b.mp3', name: 'b.mp3', size: 200 },
      ],
      dirs: [],
    });

    const lib2 = new LocalLibrary(path.join(tmpRoot, 'lib1'));
    await lib2.load();
    assert.strictEqual(lib2.getIndex().files.length, 2);
    assert.strictEqual(lib2.getIndex().updatedAt, 12345);
  });

  await testAsync('decorate 补全状态与分类', async () => {
    const root = path.join(tmpRoot, 'lib2');
    const lib = new LocalLibrary(root);
    await lib.load();

    await lib.saveIndex({
      updatedAt: Date.now(),
      remoteRoot: '',
      files: [
        { path: '音效/a.wav', name: 'a.wav', size: 100 },
        { path: '音乐/b.mp3', name: 'b.mp3', size: 200 },
      ],
      dirs: [],
    });

    // 只落地第一个文件
    const localA = toLocalPath(root, '音效/a.wav');
    await fs.promises.mkdir(path.dirname(localA), { recursive: true });
    await fs.promises.writeFile(localA, Buffer.alloc(100));

    const items = lib.decorate();
    const a = items.find((i) => i.name === 'a.wav');
    const b = items.find((i) => i.name === 'b.mp3');

    assert.strictEqual(a.status, 'local');
    assert.strictEqual(b.status, 'remote');
    assert.deepStrictEqual(a.category, ['音效']);
    assert.deepStrictEqual(b.category, ['音乐']);
  });

  await testAsync('stats 统计本地与云端占用', async () => {
    const lib = new LocalLibrary(path.join(tmpRoot, 'lib2'));
    await lib.load();
    const s = lib.stats();
    assert.strictEqual(s.total, 2);
    assert.strictEqual(s.localCount, 1);
    assert.strictEqual(s.localBytes, 100);
    assert.strictEqual(s.remoteBytes, 300);
  });

  await testAsync('setTags 与时长缓存写入元数据', async () => {
    const lib = new LocalLibrary(path.join(tmpRoot, 'lib2'));
    await lib.load();
    await lib.setTags('音效/a.wav', ['快', '金属感', '快']);
    await lib.setDuration('音效/a.wav', 1.239);

    const lib2 = new LocalLibrary(path.join(tmpRoot, 'lib2'));
    await lib2.load();
    assert.deepStrictEqual(lib2.meta.tags['音效/a.wav'], ['快', '金属感']);
    assert.strictEqual(lib2.meta.durations['音效/a.wav'], 1.24);
  });

  await testAsync('clearLocal 只删本地不删索引', async () => {
    const lib = new LocalLibrary(path.join(tmpRoot, 'lib2'));
    await lib.load();
    const res = await lib.clearLocal();
    assert.ok(res.removed >= 1);

    const lib3 = new LocalLibrary(path.join(tmpRoot, 'lib2'));
    await lib3.load();
    assert.strictEqual(lib3.getIndex().files.length, 2, '索引应保留');
    assert.strictEqual(lib3.stats().localCount, 0, '本地应为空');
  });

  console.log('\n== config：合并与默认值 ==');

  test('空配置回退默认值', () => {
    const cfg = mergeConfig(null);
    assert.strictEqual(cfg.webdav.baseUrl, 'https://dav.jianguoyun.com/dav/');
    assert.strictEqual(cfg.webdav.remoteRoot, '/素材库');
    assert.strictEqual(cfg.settings.autoRefreshOnStart, true);
  });

  test('部分配置补齐字段', () => {
    const cfg = mergeConfig({ webdav: { username: 'me@x.com' } });
    assert.strictEqual(cfg.webdav.username, 'me@x.com');
    assert.strictEqual(cfg.webdav.baseUrl, 'https://dav.jianguoyun.com/dav/', '缺省字段应保留');
  });

  // 清理
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
