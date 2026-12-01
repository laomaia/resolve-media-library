'use strict';

/**
 * 素材类型识别测试
 * 运行： node test/mediatype.test.js
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const m = require('../plugin/com.dsh.mediaimport/mediatype');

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
  console.log('\n== 扩展名识别 ==');

  test('音频格式', () => {
    for (const ext of ['wav', 'mp3', 'aiff', 'flac', 'm4a']) {
      assert.strictEqual(m.kindOf(`a.${ext}`), 'audio', `${ext} 应为 audio`);
    }
  });

  test('视频格式', () => {
    for (const ext of ['mp4', 'mov', 'mxf', 'mkv']) {
      assert.strictEqual(m.kindOf(`a.${ext}`), 'video', `${ext} 应为 video`);
    }
  });

  test('图片格式', () => {
    for (const ext of ['png', 'jpg', 'dpx', 'exr', 'psd']) {
      assert.strictEqual(m.kindOf(`a.${ext}`), 'image', `${ext} 应为 image`);
    }
  });

  test('扩展图片格式：GIF/WebP/HEIC 等', () => {
    const exts = [
      'gif', 'webp', 'heic', 'heif', 'avif', 'svg', 'ico', 'jxl',
      'dds', 'hdr', 'pfm', 'sgi', 'jp2', 'j2k', 'pcx', 'jfif',
      'psb', 'xcf', 'tga', 'cin', 'rgb',
    ];
    for (const ext of exts) {
      assert.strictEqual(m.kindOf(`a.${ext}`), 'image', `${ext} 应为 image`);
    }
  });

  test('图片扩展名不区分大小写', () => {
    assert.strictEqual(m.kindOf('A.GIF'), 'image');
    assert.strictEqual(m.kindOf('B.Heic'), 'image');
  });

  test('非媒体文件归为 other', () => {
    for (const ext of ['txt', 'pdf', 'doc', 'json', '']) {
      assert.strictEqual(m.kindOf(`a.${ext}`), 'other');
    }
  });

  test('扩展名不区分大小写', () => {
    assert.strictEqual(m.kindOf('A.MP4'), 'video');
    assert.strictEqual(m.kindOf('B.WAV'), 'audio');
    assert.strictEqual(m.kindOf('C.PNG'), 'image');
  });

  console.log('\n== 目录优先判定 ==');

  test('音效目录下的音频一律判为音效', () => {
    assert.strictEqual(m.typeOf('whoosh.mp3', '音效/转场'), 'audio');
    assert.strictEqual(m.typeOf('boom.wav', '音效/拟音'), 'audio');
    assert.strictEqual(m.typeOf('door.mp3', '音效'), 'audio');
  });

  test('目录优先于文件名（关键行为）', () => {
    // 文件名含 bgm，但目录是音效 → 音效
    assert.strictEqual(m.typeOf('bgm01.mp3', '音效/转场'), 'audio');
    // 文件名没有 bgm 字样，但目录是 BGM → BGM
    assert.strictEqual(m.typeOf('track01.mp3', 'BGM/轻快'), 'bgm');
  });

  test('BGM 目录的多种写法', () => {
    assert.strictEqual(m.typeOf('a.mp3', 'BGM'), 'bgm');
    assert.strictEqual(m.typeOf('b.mp3', '音乐/悲伤'), 'bgm');
    assert.strictEqual(m.typeOf('c.mp3', 'Music/Chill'), 'bgm');
    assert.strictEqual(m.typeOf('d.mp3', '配乐'), 'bgm');
    assert.strictEqual(m.typeOf('e.mp3', 'ost'), 'bgm');
  });

  test('音效目录的多种写法', () => {
    assert.strictEqual(m.typeOf('a.wav', '音效库'), 'audio');
    assert.strictEqual(m.typeOf('b.wav', 'SFX'), 'audio');
    assert.strictEqual(m.typeOf('c.wav', 'Sound Effects'), 'audio');
    assert.strictEqual(m.typeOf('d.wav', 'foley'), 'audio');
  });

  test('图片与视频目录', () => {
    assert.strictEqual(m.typeOf('logo.png', '图片'), 'image');
    assert.strictEqual(m.typeOf('photo.jpg', 'Photos/2024'), 'image');
    assert.strictEqual(m.typeOf('clip.mp4', '视频/绿幕'), 'video');
    assert.strictEqual(m.typeOf('a.mov', 'footage'), 'video');
  });

  test('目录不在表里 → 回退文件名判断', () => {
    // 无关键词 → 音效
    assert.strictEqual(m.typeOf('random.mp3', '待整理'), 'audio');
    // 文件名含 bgm → BGM
    assert.strictEqual(m.typeOf('bgm_unknown.mp3', '待整理'), 'bgm');
    assert.strictEqual(m.typeOf('music_x.mp3', '杂项'), 'bgm');
  });

  test('根目录无目录 → 回退文件名判断', () => {
    assert.strictEqual(m.typeOf('bgm_root.mp3', ''), 'bgm');
    assert.strictEqual(m.typeOf('plain.mp3', ''), 'audio');
  });

  test('目录关键词用包含匹配', () => {
    // 「我的音效库」包含「音效」
    assert.strictEqual(m.typeOf('a.mp3', '我的音效库'), 'audio');
    // 「BGM收藏」包含「bgm」
    assert.strictEqual(m.typeOf('b.mp3', 'BGM收藏'), 'bgm');
    // 「音效-2024」包含「音效」
    assert.strictEqual(m.typeOf('c.wav', '音效-2024'), 'audio');
  });

  test('只看第一层，子目录不参与判定', () => {
    // 第一层是「音乐」→ BGM，即使子目录叫「音效」
    assert.strictEqual(m.typeOf('x.mp3', '音乐/音效'), 'bgm');
    // 第一层是「音效」→ 音效
    assert.strictEqual(m.typeOf('y.mp3', '音效/音乐'), 'audio');
  });

  test('目录与扩展名冲突时以扩展名为准', () => {
    // 图片目录里放视频 → 按视频
    assert.strictEqual(m.typeOf('a.mp4', '图片'), 'video');
    // 视频目录里放图片 → 按图片
    assert.strictEqual(m.typeOf('b.png', '视频'), 'image');
    // 音效目录里放 png → 按图片
    assert.strictEqual(m.typeOf('c.png', '音效'), 'image');
  });

  test('typeByDirectory 直接调用', () => {
    assert.strictEqual(m.typeByDirectory('音效'), 'audio');
    assert.strictEqual(m.typeByDirectory('BGM'), 'bgm');
    assert.strictEqual(m.typeByDirectory('图片'), 'image');
    assert.strictEqual(m.typeByDirectory('视频'), 'video');
    assert.strictEqual(m.typeByDirectory('随便什么'), null);
    assert.strictEqual(m.typeByDirectory(''), null);
  });

  console.log('\n== BGM 识别 ==');

  test('英文关键词', () => {
    assert.strictEqual(m.typeOf('bgm_happy.mp3'), 'bgm');
    assert.strictEqual(m.typeOf('music_theme.mp3'), 'bgm');
    assert.strictEqual(m.typeOf('soundtrack_01.wav'), 'bgm');
    assert.strictEqual(m.typeOf('main_OST.mp3'), 'bgm');
  });

  test('中文关键词', () => {
    assert.strictEqual(m.typeOf('背景音乐_01.wav'), 'bgm');
    assert.strictEqual(m.typeOf('轻音乐合集.mp3'), 'bgm');
    assert.strictEqual(m.typeOf('配乐_片头.mp3'), 'bgm');
    assert.strictEqual(m.typeOf('纯音乐.mp3'), 'bgm');
  });

  test('目录名含关键词也判为 BGM', () => {
    assert.strictEqual(m.typeOf('track01.mp3', '音乐/轻快'), 'bgm');
    assert.strictEqual(m.typeOf('a.wav', 'BGM库'), 'bgm');
    assert.strictEqual(m.typeOf('b.mp3', '背景音乐'), 'bgm');
  });

  test('普通音效不误判为 BGM', () => {
    assert.strictEqual(m.typeOf('whoosh.mp3'), 'audio');
    assert.strictEqual(m.typeOf('爆炸声.wav'), 'audio');
    assert.strictEqual(m.typeOf('city_ambience.wav', '音效/环境'), 'audio');
    assert.strictEqual(m.typeOf('转场 短1.mp3', '转场音效'), 'audio');
    assert.strictEqual(m.typeOf('door_close.wav', '拟音'), 'audio');
  });

  test('视频图片不受 BGM 关键词影响', () => {
    assert.strictEqual(m.typeOf('bgm_visual.mp4'), 'video');
    assert.strictEqual(m.typeOf('music_cover.png'), 'image');
  });

  test('目录优先于文件名（新规则，取代旧的「文件名优先」）', () => {
    // 文件名像 BGM，但目录是「音效」→ 按目录判为音效
    assert.strictEqual(m.typeOf('bgm_intro.mp3', '音效'), 'audio');
    // 文件名无特征，目录是「音乐」→ 按目录判为 BGM
    assert.strictEqual(m.typeOf('plain.mp3', '音乐'), 'bgm');
  });

  console.log('\n== 统计 ==');

  test('countByType 统计四类', () => {
    const items = [
      { type: 'audio' }, { type: 'audio' },
      { type: 'bgm' },
      { type: 'image' }, { type: 'image' }, { type: 'image' },
      { type: 'video' },
    ];
    const c = m.countByType(items);
    assert.strictEqual(c.audio, 2);
    assert.strictEqual(c.bgm, 1);
    assert.strictEqual(c.image, 3);
    assert.strictEqual(c.video, 1);
  });

  test('TYPE_ORDER 顺序固定', () => {
    assert.deepStrictEqual(m.TYPE_ORDER, ['audio', 'bgm', 'image', 'video']);
  });

  test('TYPE_LABELS 中文名', () => {
    assert.strictEqual(m.TYPE_LABELS.audio, '音效');
    assert.strictEqual(m.TYPE_LABELS.bgm, 'BGM');
    assert.strictEqual(m.TYPE_LABELS.image, '图片');
    assert.strictEqual(m.TYPE_LABELS.video, '视频');
  });

  console.log('\n== 实际扫描集成 ==');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-type-'));

  // 造一个混合素材目录
  const layout = {
    '音效/转场/whoosh.mp3': 1000,
    '音效/环境/rain.wav': 2000,
    '音乐/轻快/bgm_happy.mp3': 3000,
    '音乐/纯音乐/theme01.mp3': 4000,
    '绿幕/explosion.mp4': 5000,
    '图片/logo.png': 6000,
    '图片/bg.jpg': 7000,
    '说明.txt': 100, // 应被过滤
  };
  for (const [rel, size] of Object.entries(layout)) {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, Buffer.alloc(size));
  }

  await testAsync('扫描后类型分布正确', async () => {
    const ls = require('../plugin/com.dsh.mediaimport/localsource');
    const res = await ls.scan(tmp);

    assert.strictEqual(res.files.length, 7, `应扫到 7 个素材，实际 ${res.files.length}`);

    const counts = m.countByType(res.files);
    assert.strictEqual(counts.audio, 2, `音频应为 2，实际 ${counts.audio}`);
    assert.strictEqual(counts.bgm, 2, `BGM 应为 2，实际 ${counts.bgm}`);
    assert.strictEqual(counts.image, 2, `图片应为 2，实际 ${counts.image}`);
    assert.strictEqual(counts.video, 1, `视频应为 1，实际 ${counts.video}`);
  });

  await testAsync('每个文件都带 type 和 typeLabel', async () => {
    const ls = require('../plugin/com.dsh.mediaimport/localsource');
    const res = await ls.scan(tmp);

    for (const f of res.files) {
      assert.ok(f.type, `${f.name} 缺少 type`);
      assert.ok(f.typeLabel, `${f.name} 缺少 typeLabel`);
      assert.ok(['audio', 'bgm', 'image', 'video'].includes(f.type), `${f.name} 类型非法: ${f.type}`);
    }
  });

  await testAsync('scan 返回 counts 汇总', async () => {
    const ls = require('../plugin/com.dsh.mediaimport/localsource');
    const res = await ls.scan(tmp);
    assert.ok(res.counts, '应返回 counts');
    assert.strictEqual(res.counts.video, 1);
    assert.strictEqual(res.counts.image, 2);
  });

  fs.rmSync(tmp, { recursive: true, force: true });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
