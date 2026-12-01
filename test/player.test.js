'use strict';

/**
 * 播放控制测试
 *
 * 用假的 Audio 类模拟浏览器行为，验证：
 *  - 快速连点不会产生多个同时播放的实例
 *  - 同一张卡片播放 ↔ 停止正确切换
 *  - 切换素材时旧实例被彻底停掉
 *
 * 运行： node test/player.test.js
 */

const assert = require('assert');

let passed = 0;
let failed = 0;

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

// ── 模拟浏览器环境 ─────────────────────────────────────────────

/** 记录所有创建过的 Audio 实例，用来检测泄漏 */
const createdAudios = [];
let globallyPlaying = 0;

function makeFakeAudioEnv() {
  createdAudios.length = 0;
  globallyPlaying = 0;

  class FakeAudio {
    constructor(src) {
      this.src = src;
      this.paused = true;
      this.ended = false;
      this.onended = null;
      this.onerror = null;
      this._playing = false;
      this._destroyed = false;
      createdAudios.push(this);
    }

    play() {
      if (this._destroyed) {
        return Promise.reject(new DOMException_('play() on destroyed audio', 'AbortError'));
      }
      this._playing = true;
      this.paused = false;
      globallyPlaying += 1;
      return Promise.resolve();
    }

    pause() {
      if (this._playing) {
        this._playing = false;
        globallyPlaying -= 1;
      }
      this.paused = true;
    }

    removeAttribute() {
      this.src = '';
    }

    load() {
      // 模拟释放资源：把实例标记为已销毁并停止
      this.pause();
      this._destroyed = true;
    }

    /** 测试辅助：模拟播完 */
    _finish() {
      this.pause();
      this.ended = true;
      // 同时兼容 onended 和 addEventListener 两种绑定方式
      if (typeof this.onended === 'function') this.onended();
      for (const fn of this._listeners?.ended || []) fn();
    }

    /** 记录监听器，兼容 addEventListener */
    addEventListener(ev, fn) {
      if (!this._listeners) this._listeners = {};
      if (!this._listeners[ev]) this._listeners[ev] = [];
      this._listeners[ev].push(fn);
      if (ev === 'ended') this.onended = fn;
      if (ev === 'error') this.onerror = fn;
    }
  }

  function DOMException_(msg, name) {
    const e = new Error(msg);
    e.name = name;
    return e;
  }

  return FakeAudio;
}

// ── 从 renderer.js 里抽出的播放逻辑（保持与实际代码一致）───

function createPlayer(fakeAudio, deps = {}) {
  const { setCardPlaying = () => {}, setStatus = () => {}, toast = () => {} } = deps;

  const player = {
    audio: null,
    path: '',
    card: null,
    token: 0,

    stopAll() {
      this.token += 1;

      if (this.audio) {
        try {
          this.audio.pause();
          this.audio.onended = null;
          this.audio.onerror = null;
          this.audio.removeAttribute('src');
          this.audio.load();
        } catch {
          // 忽略
        }
      }

      if (this.card) setCardPlaying(this.card, false);

      this.audio = null;
      this.path = '';
      this.card = null;
    },
  };

  function playItem(it, card) {
    if (player.path === it.path && player.audio) {
      player.stopAll();
      setStatus('就绪');
      return;
    }

    player.stopAll();
    const myToken = player.token;

    const audio = new fakeAudio(`file://${it.localPath}`);

    audio.addEventListener('ended', () => {
      if (player.token !== myToken) return;
      player.stopAll();
      setStatus('就绪');
    });

    audio.addEventListener('error', () => {
      if (player.token !== myToken) return;
      player.stopAll();
      toast('无法播放这个文件', 'err');
    });

    player.audio = audio;
    player.path = it.path;
    player.card = card;

    audio.play().then(() => {
      if (player.token !== myToken) {
        try {
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
        } catch {
          // 忽略
        }
        return;
      }
      setCardPlaying(card, true);
      setStatus(`正在播放：${it.name}`, 'playing');
    }).catch((err) => {
      if (player.token !== myToken) return;
      player.stopAll();
      const msg = (err && err.name) || '';
      if (msg !== 'AbortError') toast('播放失败', 'err');
    });
  }

  return { player, playItem };
}

(async function main() {
  console.log('\n== 快速连点不叠加 ==');

  await testAsync('同一张卡片连点 10 次，最多 1 个在播', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    for (let i = 0; i < 10; i += 1) {
      playItem(item, card);
      await Promise.resolve(); // 让 play() 的 then 执行
    }

    // 偶数次点击后应该是停止状态
    assert.ok(globallyPlaying <= 1, `同时播放的实例应 ≤1，实际 ${globallyPlaying}`);
  });

  await testAsync('连点后不会残留播放中的实例', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    // 点 5 次（奇数，最后应为播放状态）
    for (let i = 0; i < 5; i += 1) {
      playItem(item, card);
      await Promise.resolve();
    }

    // 再点一次 → 停止
    playItem(item, card);
    await Promise.resolve();

    assert.strictEqual(globallyPlaying, 0, `应全部停止，实际还有 ${globallyPlaying} 个在播`);
  });

  await testAsync('切换素材时旧实例被停掉', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const a = { path: 'a.mp3', name: 'A', localPath: 'C:/a.mp3' };
    const b = { path: 'b.mp3', name: 'B', localPath: 'C:/b.mp3' };
    const cardA = { isConnected: true };
    const cardB = { isConnected: true };

    playItem(a, cardA);
    await Promise.resolve();
    assert.strictEqual(globallyPlaying, 1, 'A 应在播放');

    playItem(b, cardB);
    await Promise.resolve();

    assert.strictEqual(globallyPlaying, 1, `切换后应只有 1 个在播，实际 ${globallyPlaying}`);
    assert.strictEqual(player.path, 'b.mp3', '当前应是 B');
  });

  await testAsync('全部 Audio 实例最终都被销毁', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    for (let i = 0; i < 20; i += 1) {
      playItem(item, card);
      await Promise.resolve();
    }

    // 最后停掉
    if (player.audio) player.stopAll();

    const alive = createdAudios.filter((a) => !a._destroyed);
    assert.strictEqual(alive.length, 0, `应有 0 个存活实例，实际 ${alive.length}`);
    assert.strictEqual(globallyPlaying, 0);
  });

  console.log('\n== 正常播放行为 ==');

  await testAsync('播放 → 再点停止', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    playItem(item, card);
    await Promise.resolve();
    assert.strictEqual(globallyPlaying, 1, '应在播放');

    playItem(item, card);
    await Promise.resolve();
    assert.strictEqual(globallyPlaying, 0, '应已停止');
    assert.strictEqual(player.path, '', 'player.path 应清空');
  });

  await testAsync('播完自动复位', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    playItem(item, card);
    await Promise.resolve();

    const audio = player.audio;
    assert.ok(audio, '应有当前实例');
    audio._finish(); // 模拟播完

    assert.strictEqual(globallyPlaying, 0, '播完应停止');
    assert.strictEqual(player.audio, null, '播完应清空实例');
  });

  console.log('\n== 界面状态同步 ==');

  await testAsync('卡片 class 正确切换', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const calls = [];

    const setCardPlaying = (card, playing) => {
      calls.push({ card: card.id, playing });
    };

    const { player, playItem } = createPlayer(FakeAudio, { setCardPlaying });

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true, id: 'cardA' };

    playItem(item, card);
    await Promise.resolve();
    assert.ok(calls.some((c) => c.card === 'cardA' && c.playing === true), '应设为播放中');

    playItem(item, card);
    await Promise.resolve();
    assert.ok(calls.some((c) => c.card === 'cardA' && c.playing === false), '应设为停止');
  });

  await testAsync('切分类调用 stopPlayback 停止播放', async () => {
    const FakeAudio = makeFakeAudioEnv();
    const { player, playItem } = createPlayer(FakeAudio);

    const item = { path: 'a.mp3', name: 'a.mp3', localPath: 'C:/a.mp3' };
    const card = { isConnected: true };

    playItem(item, card);
    await Promise.resolve();
    assert.strictEqual(globallyPlaying, 1);

    // 模拟切换分类
    player.stopAll();
    assert.strictEqual(globallyPlaying, 0, '切分类应停止播放');
  });

  console.log(`\n${'─'.repeat(46)}`);
  console.log(`通过 ${passed} 项，失败 ${failed} 项`);
  process.exit(failed === 0 ? 0 : 1);
})();
