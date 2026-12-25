'use strict';

// pure helpers shared by main process (kept dependency-free so they can be unit tested)

const PLAY_KEY = /^(play_count|play_num|play_cnt|playCount|playNum|play_times|total_play|vv|play)$/i;

function extractVideoId(input) {
  if (!input) return null;
  const s = String(input).trim();
  let m = s.match(/\/video\/(\d{8,})/);
  if (m) return m[1];
  m = s.match(/[?&](?:modal_id|vid|aweme_id)=(\d{8,})/);
  if (m) return m[1];
  m = s.match(/\/(?:note|slides)\/(\d{8,})/);
  if (m) return m[1];
  if (/^\d{15,25}$/.test(s)) return s;
  return null;
}

function toNum(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v);
  return null;
}

function idMatches(node, awemeId) {
  const idKeys = ['aweme_id', 'item_id', 'awemeId', 'itemId', 'group_id', 'id', 'vid'];
  for (const k of idKeys) {
    const v = node[k];
    if (v == null) continue;
    if (typeof v === 'number') {
      if (String(v) === awemeId) return true;
      // 19-digit ids lose precision when encoded as JSON numbers: allow small rounding
      const target = Number(awemeId);
      if (Number.isFinite(target) && target > 1e14 && Math.abs(v - target) <= 4096) return true;
    } else if (String(v) === awemeId) {
      return true;
    }
  }
  return false;
}

function deepPlay(node, depth, budget) {
  if (depth > 3 || !node || typeof node !== 'object' || budget.n > 400) return null;
  for (const [k, v] of Object.entries(node)) {
    budget.n++;
    if (PLAY_KEY.test(k)) {
      const n = toNum(v);
      if (n != null) return n;
    }
    if (v && typeof v === 'object') {
      const r = deepPlay(v, depth + 1, budget);
      if (r != null) return r;
    }
  }
  return null;
}

function deepCreateTime(node, depth) {
  if (depth > 2 || !node || typeof node !== 'object') return null;
  for (const [k, v] of Object.entries(node)) {
    if (/^(create_time|createTime|publish_time|publishTime|gmt_create)$/i.test(k)) {
      const n = toNum(v);
      if (n != null && n > 1e9) return n > 1e12 ? Math.floor(n / 1000) : n;
    }
    if (v && typeof v === 'object') {
      const r = deepCreateTime(v, depth + 1);
      if (r != null) return r;
    }
  }
  return null;
}

function deepTitle(node, depth) {
  if (depth > 2 || !node || typeof node !== 'object') return null;
  for (const [k, v] of Object.entries(node)) {
    if (/^(desc|title|item_title|aweme_desc|caption)$/i.test(k) && typeof v === 'string') {
      const t = v.trim();
      if (t && t !== 'null') return t;
    }
    if (v && typeof v === 'object') {
      const r = deepTitle(v, depth + 1);
      if (r != null) return r;
    }
  }
  return null;
}

// find play count / publish time / title for a given video inside one JSON response
function scanForVideo(root, awemeId) {
  const seen = new Set();
  let best = null;

  function visit(node, depth) {
    if (!node || typeof node !== 'object' || seen.has(node) || depth > 9) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const it of node) visit(it, depth + 1);
      return;
    }
    if (idMatches(node, awemeId)) {
      const play = deepPlay(node, 0, { n: 0 });
      const ct = deepCreateTime(node, 0);
      const title = deepTitle(node, 0);
      if (!best) best = { play: null, createTime: null, title: null };
      if (best.play == null && play != null) best.play = play;
      if (best.createTime == null && ct != null) best.createTime = ct;
      if (!best.title && title) best.title = title;
    }
    for (const v of Object.values(node)) visit(v, depth + 1);
  }

  visit(root, 0);
  return best;
}

module.exports = { extractVideoId, scanForVideo };
