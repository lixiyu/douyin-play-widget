'use strict';
// 在仓库根目录运行 node_modules/.bin/electron scripts/test-trend.js。只用内存里的模拟记录。
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { HISTORY_LIMIT, normalizeHistory, appendPoint, seriesForMetric } = require('../lib/trend');
app.whenReady().then(async () => {
  assert.equal(HISTORY_LIMIT, 1000);
  let history = Array.from({ length: 1200 }, (_, i) => ({
    vid: 'A', t: 1700000000000 + i * 300000, play: i,
  }));
  history = appendPoint(history, { vid: 'B', t: 1800000000000, play: 99999 });
  history = appendPoint(history, { vid: 'A', t: 1800000000001, digg: 42 });
  history = normalizeHistory(JSON.parse(JSON.stringify(history)), 'A');
  const points = seriesForMetric(history, 'A', 'play');
  assert.equal(history.length, 1202);
  assert.equal(points.length, 1000);
  assert.equal(points[0].v, 200);
  assert.equal(points.at(-1).v, 1199);
  assert.equal(points.at(-1).t - points[0].t, 999 * 300000);
  assert.deepEqual(seriesForMetric(history, 'B', 'play').map(p => p.v), [99999]);
  assert.deepEqual(seriesForMetric(history, 'A', 'digg').map(p => p.v), [42]);
  const w = new BrowserWindow({ show: false, webPreferences: { partition: 'trend-test', sandbox: true } });
  await w.loadURL('about:blank');
  const src = fs.readFileSync(require.resolve('../renderer/renderer.js'), 'utf8');
  const functions = src.slice(src.indexOf('const pad ='), src.indexOf('function renderSecurity('))
    + src.slice(src.indexOf('function buildTrendSvg('), src.indexOf('function renderTrend('));
  const results = await w.webContents.executeJavaScript(`(() => {
    const el = {trendChart: document.body};
    ${functions}
    const data = ${JSON.stringify(points)};
    function run(pts) {
      const times = [];
      let svg;
      for (let i = 0; i < 35; i++) {
        const start = performance.now();
        svg = buildTrendSvg(pts);
        document.body.replaceChildren(svg);
        svg.getBoundingClientRect();
        if (i >= 5) times.push(performance.now() - start);
      }
      const line = svg.querySelector('path[fill="none"]').getAttribute('d');
      const dots = svg.querySelectorAll('circle');
      return {count:(line.match(/[ML]/g)||[]).length, markers:dots.length,
        valid:!/(NaN|Infinity)/.test(line) && svg.getBBox().width > 0,
        end:dots[dots.length-1].getAttribute('cx'), medianMs:times.sort((a,b)=>a-b)[15]};
    }
    return [run(data.slice(-80)),run(data),run(data.map(p=>({...p,v:0})))];
  })()`);
  console.table(results);
  assert.deepEqual(results.map(r => r.count), [80, 1000, 1000]);
  assert.ok(results.every(r => r.valid && r.markers <= 81 && Number(r.end) === 278));
  console.log('通过：全量保存、指标与作品隔离、最近 1000 点、时间跨度、折线与水平线');
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
