'use strict';

/**
 * 标签系统测试
 * 运行： node test/tags.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tags = require('../plugin/com.dsh.mediaimport/tags');
const tagstore = require('../plugin/com.dsh.mediaimport/tagstore');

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
  console.log('\n== 标签体系 ==');

  test('两个维度：情绪 + 风格', () => {
    assert.ok(tags.DIMENSIONS.mood);
    assert.ok(tags.DIMENSIONS.style);
    assert.strictEqual(tags.DIMENSIONS.mood.label, '情绪');
    assert.strictEqual(tags.DIMENSIONS.style.label, '风格');
  });

  test('情绪含常用标签', () => {
    const need = ['热血', '温暖', '紧张', '忧伤', '欢快'];
    for (const t of need) {
      assert.ok(tags.DIMENSIONS.mood.tags.includes(t), `缺少情绪标签: ${t}`);
    }
  });

  test('风格含电影感与搞笑', () => {
    assert.ok(tags.DIMENSIONS.style.tags.includes('电影感'));
    assert.ok(tags.DIMENSIONS.style.tags.includes('搞笑'));
  });

  console.log('\n== 自动识别 ==');

  test('英文关键词：搞笑', () => {
    const r = tags.detectTags('bgm_funny_01.mp3');
    assert.ok(r.style.includes('搞笑'), `应识别为搞笑，实际: ${JSON.stringify(r)}`);
  });

  test('英文关键词：电影感 + 热血', () => {
    const r = tags.detectTags('cinematic_epic_main.mp3');
    assert.ok(r.style.includes('电影感'));
    assert.ok(r.mood.includes('热血'));
  });

  test('中文关键词：搞笑', () => {
    const r = tags.detectTags('搞笑_轻快.mp3');
    assert.ok(r.style.includes('搞笑'));
  });

  test('多标签组合：温暖 + 钢琴', () => {
    const r = tags.detectTags('warm_piano_theme.mp3');
    assert.ok(r.mood.includes('温暖'));
    assert.ok(r.style.includes('钢琴'));
  });

  test('紧张 + 悬疑', () => {
    const r = tags.detectTags('tension_suspense_dark.mp3');
    assert.ok(r.mood.includes('紧张'));
    assert.ok(r.mood.includes('悬疑'));
  });

  test('中国风', () => {
    const r = tags.detectTags('中国风_古筝.mp3');
    assert.ok(r.style.includes('中国风'));
  });

  test('普通音效不误打标签', () => {
    const r = tags.detectTags('whoosh_fast_01.wav');
    assert.deepStrictEqual(r.mood, []);
    assert.deepStrictEqual(r.style, []);
  });

  test('词边界：love 不误命中 glove', () => {
    const r1 = tags.detectTags('love_song.mp3');
    assert.ok(r1.mood.includes('浪漫'), 'love_song 应为浪漫');

    const r2 = tags.detectTags('glove_factory.mp3');
    assert.ok(!r2.mood.includes('浪漫'), 'glove 不应命中 love');
  });

  test('大小写不敏感', () => {
    const r = tags.detectTags('BGM_FUNNY_01.MP3');
    assert.ok(r.style.includes('搞笑'));
  });

  console.log('\n== 标签分组与规范化 ==');

  test('dimensionOf 判断维度', () => {
    assert.strictEqual(tags.dimensionOf('温暖'), 'mood');
    assert.strictEqual(tags.dimensionOf('钢琴'), 'style');
    assert.strictEqual(tags.dimensionOf('不存在的标签'), 'other');
  });

  test('groupTags 按维度分组', () => {
    const g = tags.groupTags(['温暖', '钢琴', '热血']);
    assert.deepStrictEqual(g.mood, ['温暖', '热血']);
    assert.deepStrictEqual(g.style, ['钢琴']);
  });

  test('normalizeTags 去重、过滤未知、按维度排序', () => {
    const n = tags.normalizeTags(['钢琴', '温暖', '温暖', '', '乱写的', '热血']);
    assert.deepStrictEqual(n, ['温暖', '热血', '钢琴']);
  });

  test('resolveTags 手动优先', () => {
    const auto = { mood: ['热血'], style: ['电影感'] };
    // 有手动标签 → 用手动
    assert.deepStrictEqual(tags.resolveTags(auto, ['轻松'], true), ['轻松']);
    // 无手动 → 用自动
    assert.deepStrictEqual(tags.resolveTags(auto, [], true), ['热血', '电影感']);
    // 禁用自动且无手动 → 空
    assert.deepStrictEqual(tags.resolveTags(auto, [], false), []);
  });

  console.log('\n== 标签文件读写 ==');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-tags-'));
  const mediaFile = path.join(tmp, 'bgm_test.mp3');
  fs.writeFileSync(mediaFile, Buffer.alloc(100));

  await testAsync('写入标签生成 .meta.json', async () => {
    const r = await tagstore.writeMeta(mediaFile, ['温暖', '钢琴'], true);
    assert.deepStrictEqual(r.tags, ['温暖', '钢琴']);

    const mp = tagstore.metaPathFor(mediaFile);
    assert.ok(fs.existsSync(mp), '应生成 meta 文件');

    const raw = JSON.parse(fs.readFileSync(mp, 'utf8'));
    assert.deepStrictEqual(raw.tags, ['温暖', '钢琴']);
    assert.strictEqual(raw.manual, true);
    assert.ok(raw.updatedAt, '应有时间戳');
  });

  await testAsync('读取标签', async () => {
    const m = await tagstore.readMeta(mediaFile);
    assert.deepStrictEqual(m.tags, ['温暖', '钢琴']);
    assert.strictEqual(m.manual, true);
  });

  await testAsync('同步读取标签', async () => {
    const m = tagstore.readMetaSync(mediaFile);
    assert.deepStrictEqual(m.tags, ['温暖', '钢琴']);
  });

  await testAsync('清空标签会删除文件', async () => {
    await tagstore.writeMeta(mediaFile, [], true);
    assert.ok(!fs.existsSync(tagstore.metaPathFor(mediaFile)), '空标签应删除 meta 文件');
  });

  await testAsync('无标签文件时返回空', async () => {
    const m = await tagstore.readMeta(mediaFile);
    assert.deepStrictEqual(m.tags, []);
    assert.strictEqual(m.manual, false);
  });

  await testAsync('损坏的 meta 文件不崩', async () => {
    fs.writeFileSync(tagstore.metaPathFor(mediaFile), '{不是合法json', 'utf8');
    const m = await tagstore.readMeta(mediaFile);
    assert.deepStrictEqual(m.tags, []);
  });

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log('\n== 扫描集成 ==');

  const ls = require('../plugin/com.dsh.mediaimport/localsource');

  /** 每个用例用独立目录，避免 meta 文件互相污染 */
  function freshDir(name) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `dsh-scan-${name}-`));
    fs.mkdirSync(path.join(d, '音乐'), { recursive: true });
    return d;
  }

  await testAsync('扫描时自动打标签', async () => {
    const dir = freshDir('auto');
    fs.writeFileSync(path.join(dir, '音乐', 'bgm_funny_01.mp3'), Buffer.alloc(10));
    fs.writeFileSync(path.join(dir, '音乐', 'cinematic_epic.mp3'), Buffer.alloc(10));
    fs.writeFileSync(path.join(dir, '音乐', 'unknown_song.mp3'), Buffer.alloc(10));

    const r = await ls.scan(dir);
    const funny = r.files.find((f) => f.name === 'bgm_funny_01.mp3');
    const epic = r.files.find((f) => f.name === 'cinematic_epic.mp3');

    assert.ok(funny.tags.includes('搞笑'), `funny 应有搞笑标签，实际 ${JSON.stringify(funny.tags)}`);
    assert.strictEqual(funny.tagSource, 'auto');
    assert.ok(epic.tags.includes('电影感'));
    assert.ok(epic.tags.includes('热血'));

    fs.rmSync(dir, { recursive: true, force: true });
  });

  await testAsync('手动标签覆盖自动识别', async () => {
    const dir = freshDir('manual');
    const target = path.join(dir, '音乐', 'bgm_funny_01.mp3');
    fs.writeFileSync(target, Buffer.alloc(10));
    await tagstore.writeMeta(target, ['忧伤'], true);

    const r = await ls.scan(dir);
    const funny = r.files.find((f) => f.name === 'bgm_funny_01.mp3');

    assert.deepStrictEqual(funny.tags, ['忧伤'], `应使用手动标签，实际 ${JSON.stringify(funny.tags)}`);
    assert.strictEqual(funny.tagSource, 'manual');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  await testAsync('目录名也参与识别', async () => {
    const dir = freshDir('dir');
    fs.mkdirSync(path.join(dir, '搞笑合集'), { recursive: true });
    fs.writeFileSync(path.join(dir, '搞笑合集', 'track01.mp3'), Buffer.alloc(10));

    const r = await ls.scan(dir);
    const t = r.files.find((f) => f.name === 'track01.mp3');
    assert.ok(t.tags.includes('搞笑'), `目录名应生效，实际 ${JSON.stringify(t.tags)}`);

    fs.rmSync(dir, { recursive: true, force: true });
  });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
