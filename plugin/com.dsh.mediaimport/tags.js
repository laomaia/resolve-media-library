'use strict';

/**
 * 标签体系：情绪 + 风格 双维度
 *
 * 设计要点：
 *  - 两个维度分开存、分开筛，一首曲子可以同时是「温暖」(情绪) 和「钢琴」(风格)
 *  - 自动识别靠关键词匹配文件名/目录名，命中即打标
 *  - 关键词覆盖中英文，英文用词边界匹配避免误伤
 *  - 手动标签永远优先，自动结果只作为初始值
 */

const DIMENSIONS = {
  mood: {
    key: 'mood',
    label: '情绪',
    tags: ['热血', '温暖', '紧张', '忧伤', '欢快', '悬疑', '恢弘', '轻松', '浪漫', '励志'],
  },
  style: {
    key: 'style',
    label: '风格',
    tags: ['电影感', '搞笑', '电子', '钢琴', '弦乐', '民谣', '预告片', '日常vlog', '爵士', '中国风'],
  },
};

/**
 * 关键词 → 标签 映射
 *
 * 英文关键词用小写，匹配时按词边界找，避免 "sun" 命中 "sunrise" 之外的误判；
 * 中文直接子串匹配。
 */
const KEYWORD_MAP = [
  // ── 情绪 ──
  { tag: '热血', dim: 'mood', words: ['热血', '激昂', '燃', '战斗', 'epic', 'powerful', 'heroic', 'energetic', 'anthem', 'battle music'] },
  { tag: '温暖', dim: 'mood', words: ['温暖', '温馨', '治愈', '暖心', 'warm', 'heartwarming', 'tender', 'cozy', 'gentle'] },
  { tag: '紧张', dim: 'mood', words: ['紧张', '悬疑', '压迫', '危机', 'tension', 'suspense', 'tense', 'thriller', 'dramatic tension'] },
  { tag: '忧伤', dim: 'mood', words: ['忧伤', '悲伤', '抒情', '遗憾', 'sad', 'sorrow', 'melancholy', 'emotional', 'tearful', 'lonely'] },
  { tag: '欢快', dim: 'mood', words: ['欢快', '活泼', '愉悦', '开心', 'happy', 'upbeat', 'cheerful', 'joyful', 'playful', 'bouncy'] },
  { tag: '悬疑', dim: 'mood', words: ['悬疑', '神秘', '诡异', 'mystery', 'mysterious', 'eerie', 'creepy', 'dark'] },
  { tag: '恢弘', dim: 'mood', words: ['恢弘', '宏大', '史诗', '壮阔', 'grand', 'majestic', 'orchestral', 'sweeping', 'soaring'] },
  { tag: '轻松', dim: 'mood', words: ['轻松', '休闲', '惬意', 'relaxed', 'chill', 'easy', 'laid back', 'mellow'] },
  { tag: '浪漫', dim: 'mood', words: ['浪漫', '甜蜜', '爱情', 'romantic', 'love', 'sweet', 'dreamy'] },
  { tag: '励志', dim: 'mood', words: ['励志', '奋进', '向上', 'inspiring', 'uplifting', 'motivational', 'hopeful'] },

  // ── 风格 ──
  { tag: '电影感', dim: 'style', words: ['电影感', '电影', '影视', 'cinematic', 'film score', 'soundtrack', 'movie'] },
  { tag: '搞笑', dim: 'style', words: ['搞笑', '滑稽', '幽默', '诙谐', '幽默感', 'funny', 'comedy', 'comedic', 'quirky', 'silly', 'cartoon', 'comic'] },
  { tag: '电子', dim: 'style', words: ['电子', '电音', '合成器', 'electronic', 'edm', 'synth', 'techno', 'house music', 'dubstep'] },
  { tag: '钢琴', dim: 'style', words: ['钢琴', 'piano'] },
  { tag: '弦乐', dim: 'style', words: ['弦乐', '小提琴', '大提琴', 'strings', 'violin', 'cello', 'orchestra'] },
  { tag: '民谣', dim: 'style', words: ['民谣', '吉他', 'folk', 'acoustic', 'guitar'] },
  { tag: '预告片', dim: 'style', words: ['预告片', '片头', 'trailer', 'teaser', 'intro music'] },
  { tag: '日常vlog', dim: 'style', words: ['vlog', '日常', '生活', 'daily', 'lifestyle'] },
  { tag: '爵士', dim: 'style', words: ['爵士', 'jazz', 'blues', 'swing'] },
  { tag: '中国风', dim: 'style', words: ['中国风', '古风', '国风', '民族', 'chinese', 'oriental', 'guzheng', 'erhu'] },
];

/** 把关键词编译成匹配函数（中文子串 / 英文词边界） */
function buildMatcher(word) {
  const w = String(word || '').toLowerCase();
  if (!w) return () => false;

  // 含中文 → 子串匹配
  if (/[\u4e00-\u9fa5]/.test(w)) {
    return (text) => text.includes(w);
  }

  // 纯英文/数字 → 词边界，避免 "love" 命中 "glove"
  const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
  return (text) => re.test(text);
}

const COMPILED = KEYWORD_MAP.map((entry) => ({
  tag: entry.tag,
  dim: entry.dim,
  matchers: entry.words.map(buildMatcher),
}));

/**
 * 从文本里自动识别标签
 * @param {string} text 通常是「文件名 + 目录」拼起来
 * @returns {{ mood: string[], style: string[] }}
 */
function detectTags(text) {
  const hay = String(text || '').toLowerCase();
  const result = { mood: [], style: [] };
  if (!hay) return result;

  for (const entry of COMPILED) {
    if (result[entry.dim].includes(entry.tag)) continue;
    if (entry.matchers.some((fn) => fn(hay))) {
      result[entry.dim].push(entry.tag);
    }
  }
  return result;
}

/** 所有合法标签（扁平） */
function allTags() {
  const out = [];
  for (const dim of Object.values(DIMENSIONS)) {
    out.push(...dim.tags);
  }
  return out;
}

/** 标签 → 所属维度 */
function dimensionOf(tag) {
  for (const dim of Object.values(DIMENSIONS)) {
    if (dim.tags.includes(tag)) return dim.key;
  }
  return 'other';
}

/** 把任意标签数组按维度分组，并过滤掉不认识的标签 */
function groupTags(tags) {
  const out = { mood: [], style: [] };
  for (const raw of tags || []) {
    const t = String(raw || '').trim();
    if (!t) continue;
    const dim = dimensionOf(t);
    if (dim !== 'other' && !out[dim].includes(t)) out[dim].push(t);
  }
  return out;
}

/** 规范化标签数组（去重、去空、按维度顺序排） */
function normalizeTags(tags) {
  const grouped = groupTags(tags);
  return [...grouped.mood, ...grouped.style];
}

/**
 * 合并自动识别与手动标签
 * @param {object} auto   detectTags 的结果
 * @param {string[]} manual 用户手动设置的标签（非空时以此为准）
 * @param {boolean} useAuto 是否采用自动结果
 */
function resolveTags(auto, manual, useAuto) {
  const manualArr = normalizeTags(manual || []);
  if (manualArr.length > 0) return manualArr;
  if (!useAuto) return [];

  const a = auto || { mood: [], style: [] };
  return [...(a.mood || []), ...(a.style || [])];
}

module.exports = {
  DIMENSIONS,
  KEYWORD_MAP,
  detectTags,
  allTags,
  dimensionOf,
  groupTags,
  normalizeTags,
  resolveTags,
};
