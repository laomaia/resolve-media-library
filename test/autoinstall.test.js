'use strict';

/**
 * 自动安装流程测试
 * 运行： node test/autoinstall.test.js
 */

const assert = require('assert');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');

const ai = require('../plugin/com.dsh.mediaimport/autoinstall');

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

(async function main() {
  console.log('\n== 下载地址生成 ==');

  test('生成三个源，GitHub 优先', () => {
    const urls = ai.buildAssetUrls('3.4');
    assert.strictEqual(urls.length, 3);
    assert.ok(urls[0].includes('github.com'), '第一个应是 GitHub');
    assert.ok(urls[1].includes('ghproxy'), '第二个应是 GitHub 代理');
    assert.ok(urls[2].includes('gitee.com'), '第三个应是 Gitee');
    urls.forEach((u) => assert.ok(u.includes('v3.4'), `地址应含 v3.4: ${u}`));
  });

  test('版本号带 v 也能处理', () => {
    const urls = ai.buildAssetUrls('v3.4');
    urls.forEach((u) => assert.ok(u.includes('v3.4'), u));
    assert.ok(!urls.some((u) => u.includes('vv3.4')), '不应出现 vv3.4');
  });

  console.log('\n== 安装流程 ==');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-test-'));

  function makeInstalled() {
    const dir = fs.mkdtempSync(path.join(tmp, 'inst-'));
    fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.js'), "const PLUGIN_VERSION = '3.2';");
    fs.writeFileSync(path.join(dir, 'js', 'renderer.js'), '// old renderer');
    fs.writeFileSync(path.join(dir, 'css', 'styles.css'), '/* old css */');
    fs.writeFileSync(path.join(dir, 'WorkflowIntegration.node'), 'OLD-NODE');
    fs.writeFileSync(path.join(dir, 'manifest.xml'), '<Version>3.2</Version>');
    return dir;
  }

  function makeNew(extra = {}) {
    const dir = fs.mkdtempSync(path.join(tmp, 'new-'));
    fs.mkdirSync(path.join(dir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.js'), "const PLUGIN_VERSION = '3.4';");
    fs.writeFileSync(path.join(dir, 'js', 'renderer.js'), '// new renderer');
    fs.writeFileSync(path.join(dir, 'css', 'styles.css'), '/* new css */');
    fs.writeFileSync(path.join(dir, 'WorkflowIntegration.node'), 'NEW-NODE');
    fs.writeFileSync(path.join(dir, 'manifest.xml'), '<Version>3.4</Version>');
    fs.writeFileSync(path.join(dir, 'autoinstall.js'), '// brand new file');
    for (const [k, v] of Object.entries(extra)) {
      fs.writeFileSync(path.join(dir, k), v);
    }
    return dir;
  }

  await testAsync('安装新版本，内容被替换', async () => {
    const inst = makeInstalled();
    const nw = makeNew();

    const r = await ai.installFiles(nw, inst);
    assert.ok(r.copied > 0, '应复制文件');

    const main = fs.readFileSync(path.join(inst, 'main.js'), 'utf8');
    assert.ok(main.includes('3.4'), `main.js 应更新，实际: ${main}`);

    const renderer = fs.readFileSync(path.join(inst, 'js', 'renderer.js'), 'utf8');
    assert.strictEqual(renderer, '// new renderer');

    fs.rmSync(inst, { recursive: true, force: true });
    fs.rmSync(nw, { recursive: true, force: true });
  });

  await testAsync('.node 文件被跳过，保持旧内容', async () => {
    const inst = makeInstalled();
    const nw = makeNew();

    const r = await ai.installFiles(nw, inst);

    const nodeContent = fs.readFileSync(path.join(inst, 'WorkflowIntegration.node'), 'utf8');
    assert.strictEqual(nodeContent, 'OLD-NODE', '.node 不应被覆盖');
    assert.ok(r.skipped.some((s) => s.includes('.node')), `应记录跳过: ${JSON.stringify(r.skipped)}`);

    fs.rmSync(inst, { recursive: true, force: true });
    fs.rmSync(nw, { recursive: true, force: true });
  });

  await testAsync('新增文件会被写入', async () => {
    const inst = makeInstalled();
    const nw = makeNew();

    assert.ok(!fs.existsSync(path.join(inst, 'autoinstall.js')), '安装前不应存在');
    await ai.installFiles(nw, inst);
    assert.ok(fs.existsSync(path.join(inst, 'autoinstall.js')), '安装后应存在');

    fs.rmSync(inst, { recursive: true, force: true });
    fs.rmSync(nw, { recursive: true, force: true });
  });

  await testAsync('备份包含所有旧文件', async () => {
    const inst = makeInstalled();
    const bkRoot = fs.mkdtempSync(path.join(tmp, 'bk-'));

    const r = await ai.backupDir(inst, bkRoot);
    assert.strictEqual(r.ok, true);
    assert.ok(fs.existsSync(r.path), '备份目录应存在');

    const mainBk = fs.readFileSync(path.join(r.path, 'main.js'), 'utf8');
    assert.ok(mainBk.includes('3.2'), '备份应是旧版本');

    const nodeBk = fs.readFileSync(path.join(r.path, 'WorkflowIntegration.node'), 'utf8');
    assert.strictEqual(nodeBk, 'OLD-NODE');

    fs.rmSync(inst, { recursive: true, force: true });
    fs.rmSync(bkRoot, { recursive: true, force: true });
  });

  console.log('\n== 查找插件目录 ==');

  await testAsync('识别同名子目录', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'ex-'));
    const sub = path.join(root, 'com.dsh.mediaimport');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'manifest.xml'), '<x/>');

    const found = await ai.findPluginDir(root);
    assert.strictEqual(path.resolve(found), path.resolve(sub));

    fs.rmSync(root, { recursive: true, force: true });
  });

  await testAsync('识别根目录就是插件目录', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'ex2-'));
    fs.writeFileSync(path.join(root, 'manifest.xml'), '<x/>');

    const found = await ai.findPluginDir(root);
    assert.strictEqual(path.resolve(found), path.resolve(root));

    fs.rmSync(root, { recursive: true, force: true });
  });

  await testAsync('递归查找深层目录', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'ex3-'));
    const deep = path.join(root, 'a', 'b', 'c');
    fs.mkdirSync(deep, { recursive: true });
    fs.writeFileSync(path.join(deep, 'manifest.xml'), '<x/>');

    const found = await ai.findPluginDir(root);
    assert.strictEqual(path.resolve(found), path.resolve(deep));

    fs.rmSync(root, { recursive: true, force: true });
  });

  await testAsync('找不到 manifest.xml 报错', async () => {
    const root = fs.mkdtempSync(path.join(tmp, 'ex4-'));
    fs.writeFileSync(path.join(root, 'readme.txt'), 'nothing');

    await assert.rejects(() => ai.findPluginDir(root), /找不到 manif/);

    fs.rmSync(root, { recursive: true, force: true });
  });

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
