'use strict';

function fitWindowBounds(requested, area) {
  const width = Math.min(requested.width, area.width);
  const height = Math.min(requested.height, area.height);
  return {
    x: Math.round(Math.min(Math.max(requested.x, area.x), area.x + area.width - width)),
    y: Math.round(Math.min(Math.max(requested.y, area.y), area.y + area.height - height)),
    width: Math.round(width), height: Math.round(height),
  };
}

module.exports = { fitWindowBounds };
