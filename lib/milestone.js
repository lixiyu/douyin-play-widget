'use strict';

// 播放里程碑：跨越阈值时提醒，同一作品同一里程碑只提醒一次
const MILESTONES = [
  100, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000, 5000000,
  10000000,
];

// prev -> next 之间新跨过的里程碑（已记录过的跳过）；prev 为空表示首次拿到数据，只做基线不提醒
function crossedMilestones(prev, next, hitMap) {
  if (prev == null || next == null || String(prev).trim() === "" || String(next).trim() === "") return [];
  const p = Number(prev);
  const n = Number(next);
  if (!Number.isFinite(p) || !Number.isFinite(n) || n <= p) return [];
  const hit = hitMap && typeof hitMap === 'object' ? hitMap : {};
  return MILESTONES.filter((m) => p < m && m <= n && !hit[String(m)]);
}

// 记录已提醒的里程碑，返回新对象
function markCrossed(hitMap, list, at, play) {
  const next = { ...(hitMap && typeof hitMap === 'object' ? hitMap : {}) };
  for (const m of Array.isArray(list) ? list : []) {
    next[String(m)] = { at: Number.isFinite(at) ? at : Date.now(), play: Number.isFinite(Number(play)) ? Number(play) : null };
  }
  return next;
}

module.exports = { MILESTONES, crossedMilestones, markCrossed };
