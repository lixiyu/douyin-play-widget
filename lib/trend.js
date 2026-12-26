'use strict';

// 趋势历史：每个点带真实时间戳与视频 ID，按账号(config 文件)、作品(vid)、指标(key)三层隔离
const HISTORY_LIMIT = 1000;
const METRIC_KEYS = ['play', 'digg', 'comment', 'follower', 'collect', 'share'];

function cleanNumber(v) {
  if (v == null || typeof v === "boolean" || (typeof v === "string" && !v.trim())) return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

// 读取旧配置时整理历史：补上 vid（旧数据都是当前视频的，换视频时会清空历史）
function normalizeHistory(history, videoId) {
  const src = Array.isArray(history) ? history : [];
  const vid = String(videoId || '');
  const out = [];
  for (const h of src) {
    if (!h || typeof h !== 'object') continue;
    const t = cleanNumber(h.t);
    if (t == null || t <= 0) continue;
    const e = { t: Math.round(t), vid: String(h.vid || vid) };
    for (const k of METRIC_KEYS) {
      const v = cleanNumber(h[k]);
      if (v != null && v >= 0) e[k] = v;
    }
    out.push(e);
  }
  return out;
}

// 用当前配置里的数据生成一个历史点（真实刷新时间）
function buildPoint(cfg, now) {
  const t = Number.isFinite(now) ? Math.round(now) : Date.now();
  const e = { t, vid: String((cfg && cfg.videoId) || '') };
  if (cfg && cfg.playVisible !== false && cfg.ownerType !== 'other') {
    const p = cleanNumber(cfg.playCount);
    if (p != null && p >= 0) e.play = p;
  }
  const map = { digg: 'diggCount', comment: 'commentCount', follower: 'followerCount', collect: 'collectCount', share: 'shareCount' };
  for (const [k, field] of Object.entries(map)) {
    const v = cleanNumber(cfg && cfg[field]);
    if (v != null && v >= 0) e[k] = v;
  }
  return e;
}

function appendPoint(history, point, limit) {
  const arr = Array.isArray(history) ? history.slice() : [];
  if (point && Number.isFinite(point.t)) arr.push(point);
  // 图表显示上限只用于查询，不截断存储。
  return Number.isFinite(limit) ? arr.slice(-limit) : arr;
}

// 取某账号当前作品某一指标的最近采样点（严格按 vid 与指标过滤，不混入其它作品/指标）
function seriesForMetric(history, videoId, metric, limit) {
  const vid = String(videoId || '');
  if (!vid || !METRIC_KEYS.includes(metric)) return [];
  const points = [];
  for (const h of Array.isArray(history) ? history : []) {
    if (!h || h.vid !== vid) continue;
    const t = cleanNumber(h.t);
    const v = cleanNumber(h[metric]);
    if (t == null || v == null) continue;
    points.push({ t, v });
  }
  points.sort((a, b) => a.t - b.t);
  const max = Number.isFinite(limit) ? limit : HISTORY_LIMIT;
  return points.slice(-max);
}

function metricKeys() {
  return METRIC_KEYS.slice();
}

module.exports = { HISTORY_LIMIT, METRIC_KEYS, normalizeHistory, buildPoint, appendPoint, seriesForMetric, metricKeys };
