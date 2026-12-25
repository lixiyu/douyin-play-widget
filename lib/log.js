'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 追加一行日志；文件超过 maxBytes 时按行裁剪，只保留后半段，避免无限增长
function appendCapped(file, line, maxBytes) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = line.endsWith('\n') ? line : line + '\n';
    fs.appendFileSync(file, text);
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {}
    if (maxBytes > 0 && size > maxBytes) {
      const buf = fs.readFileSync(file, 'utf8');
      let tail = buf.slice(Math.floor(buf.length / 2));
      const nl = tail.indexOf('\n');
      if (nl >= 0) tail = tail.slice(nl + 1);
      fs.writeFileSync(file, tail);
    }
  } catch {}
}

module.exports = { appendCapped };
