'use strict';

/**
 * 自动更新测试
 * 运行： node test/updater.test.js
 */

const assert = require('assert');
const http = require('http');

const updater = require('../plugin/com.dsh.mediaimport/updater');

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

// 起一个本地服务器模拟 GitHub 返回 version.json
function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

(async function main() {
  console.log('\n== 版本解析与比较 ==');

  test('parseVersion 处理各种写法', () => {
    assert.deepStrictEqual(updater.parseVersion('2.5'), [2, 5]);
    assert.deepStrictEqual(updater.parseVersion('v2.5.1'), [2, 5, 1]);
    assert.deepStrictEqual(updater.parseVersion('2.5.0'), [2, 5, 0]);
    assert.deepStrictEqual(updater.parseVersion(''), [0]);
  });

  test('相等版本', () => {
    assert.strictEqual(updater.compareVersion('2.5', '2.5'), 0);
    assert.strictEqual(updater.compareVersion('2.5', '2.5.0'), 0);
    assert.strictEqual(updater.compareVersion('v2.5.0', '2.5'), 0);
  });

  test('新版本大于旧版本', () => {
    assert.strictEqual(updater.compareVersion('2.6', '2.5'), 1);
    assert.strictEqual(updater.compareVersion('2.5.1', '2.5'), 1);
    assert.strictEqual(updater.compareVersion('3.0', '2.9.9'), 1);
  });

  test('旧版本小于新版本', () => {
    assert.strictEqual(updater.compareVersion('2.4', '2.5'), -1);
    assert.strictEqual(updater.compareVersion('2.5', '2.5.1'), -1);
    assert.strictEqual(updater.compareVersion('1.9', '2.0'), -1);
  });

  test('多位版本号正确比较', () => {
    assert.strictEqual(updater.compareVersion('2.10', '2.9'), 1, '2.10 应大于 2.9');
    assert.strictEqual(updater.compareVersion('10.0', '9.9'), 1);
  });

  console.log('\n== 检查更新（本地服务器）==');

  await testAsync('发现新版本', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version: '2.6',
        notes: '修复若干问题',
        downloadUrl: 'https://example.com/dl',
        publishedAt: '2026-12-02',
      }));
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.hasUpdate, true);
    assert.strictEqual(r.remote.version, '2.6');
    assert.strictEqual(r.remote.notes, '修复若干问题');
    assert.strictEqual(r.remote.downloadUrl, 'https://example.com/dl');

    server.close();
  });

  await testAsync('已是最新版本', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.5' }));
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.hasUpdate, false);

    server.close();
  });

  await testAsync('远端版本更旧时不提示更新', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.0' }));
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.hasUpdate, false);

    server.close();
  });

  await testAsync('404 返回错误而不抛异常', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(404);
      res.end('Not Found');
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes('404'), `错误信息应含 404，实际: ${r.error}`);

    server.close();
  });

  await testAsync('JSON 格式错误时不会崩，且报错可读', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('这不是 JSON');
    });

    // 指定单一地址：格式错误会被跳过，最终无有效清单
    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error, '应有错误信息');
    assert.ok(Array.isArray(r.tried), '应返回尝试记录');
    assert.ok(r.tried.some((t) => t.includes('格式') || t.includes('version')), `尝试记录应说明原因，实际: ${JSON.stringify(r.tried)}`);

    server.close();
  });

  await testAsync('缺少 version 字段时被跳过', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ notes: '没有版本号' }));
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, false);
    assert.ok(r.tried.some((t) => t.includes('version')), `尝试记录应提到 version，实际: ${JSON.stringify(r.tried)}`);

    server.close();
  });

  await testAsync('连接失败不崩', async () => {
    // 用一个肯定没监听的端口
    const r = await updater.checkUpdate('2.5', { url: 'http://127.0.0.1:1/version.json' });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error);
  });

  await testAsync('超大响应被拒绝', async () => {
    const { server, port } = await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      // 持续发送超过 256KB
      const chunk = 'x'.repeat(64 * 1024);
      let sent = 0;
      const timer = setInterval(() => {
        if (sent >= 8) {
          clearInterval(timer);
          res.end();
          return;
        }
        res.write(chunk);
        sent += 1;
      }, 10);
    });

    const r = await updater.checkUpdate('2.5', { url: `http://127.0.0.1:${port}/version.json` });
    assert.strictEqual(r.ok, false);

    server.close();
  });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
