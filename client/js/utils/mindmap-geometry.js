// Чистая геометрия Mind Map: без DOM и без обращений к состоянию карты.
// Используется горячими путями (drag, привязка, рамки групп) и тестами.

export function intervalGap(a1, a2, b1, b2) {
  if (a1 > b2) return a1 - b2;
  if (b1 > a2) return b1 - a2;
  return 0;
}

// Короткий отрезок-направляющая между двумя выровненными блоками.
// a1..a2 и b1..b2 — интервалы по перпендикулярной оси.
export function snapGuideSegment(a1, a2, b1, b2, scale) {
  var lo, hi;
  if (a2 <= b1) { lo = a2; hi = b1; }
  else if (b2 <= a1) { lo = b2; hi = a1; }
  else {
    lo = hi = (Math.max(a1, b1) + Math.min(a2, b2)) / 2;
  }
  var pad = 4 / scale;
  var minLen = 14 / scale;
  var maxLen = 32 / scale;
  var start = lo - pad;
  var end = hi + pad;
  if (end - start > maxLen) {
    var mid = (start + end) / 2;
    start = mid - maxLen / 2;
    end = mid + maxLen / 2;
  }
  if (end - start < minLen) {
    var mid2 = (start + end) / 2;
    start = mid2 - minLen / 2;
    end = mid2 + minLen / 2;
  }
  return { start: start, end: end };
}

export function nodeBox(n, nodeSizes) {
  if (!n) return null;
  var size = nodeSizes && nodeSizes[n.id];
  var w = size && size.w ? size.w : 128;
  var h = size && size.h ? size.h : 44;
  return {
    l: n.x - w / 2,
    r: n.x + w / 2,
    t: n.y - h / 2,
    b: n.y + h / 2,
    cx: n.x,
    cy: n.y
  };
}

// Огибающая заголовка и его видимых детей (одним проходом, без промежуточных массивов).
export function measureGroupBox(headingNode, childNodes, nodeSizes, pads) {
  if (!headingNode) return null;
  var padX = pads && pads.padX != null ? pads.padX : 22;
  var padTop = pads && pads.padTop != null ? pads.padTop : 14;
  var padBottom = pads && pads.padBottom != null ? pads.padBottom : 18;
  var minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;

  function include(n) {
    if (!n) return;
    var size = nodeSizes && nodeSizes[n.id];
    var w = size && size.w ? size.w : 128;
    var h = size && size.h ? size.h : 44;
    var l = n.x - w / 2;
    var r = n.x + w / 2;
    var t = n.y - h / 2;
    var b = n.y + h / 2;
    if (l < minL) minL = l;
    if (r > maxR) maxR = r;
    if (t < minT) minT = t;
    if (b > maxB) maxB = b;
  }

  include(headingNode);
  if (childNodes) {
    for (var i = 0; i < childNodes.length; i++) {
      var cn = childNodes[i];
      if (cn && !cn.hidden) include(cn);
    }
  }
  if (!isFinite(minL)) return null;
  return {
    l: minL,
    t: minT,
    r: maxR,
    b: maxB,
    left: minL - padX,
    top: minT - padTop,
    width: maxR - minL + padX * 2,
    height: maxB - minT + padTop + padBottom
  };
}

// Лучшая привязка по X: л/c/r перетаскиваемого блока к л/ц/р соседа.
// moved: {l, r, t, b, cx}; boxes: [{id, l, r, t, b, cx, ...}]
export function bestSnapX(moved, boxes, attract, near) {
  var best = null;
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    var gap = intervalGap(moved.t, moved.b, b.t, b.b);
    if (gap > near) continue;

    var d = b.l - moved.l;
    var ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 'l', line: b.l, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
    d = b.cx - moved.cx;
    ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 'c', line: b.cx, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
    d = b.r - moved.r;
    ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 'r', line: b.r, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
  }
  return best;
}

// Лучшая привязка по Y: т/ц/н перетаскиваемого блока к т/ц/н соседа.
export function bestSnapY(moved, boxes, attract, near) {
  var best = null;
  for (var i = 0; i < boxes.length; i++) {
    var b = boxes[i];
    var gap = intervalGap(moved.l, moved.r, b.l, b.r);
    if (gap > near) continue;

    var d = b.t - moved.t;
    var ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 't', line: b.t, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
    d = b.cy - moved.cy;
    ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 'c', line: b.cy, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
    d = b.b - moved.b;
    ad = Math.abs(d);
    if (ad <= attract && (!best || ad < best.abs || (ad === best.abs && gap < best.gap))) {
      best = { side: 'b', line: b.b, delta: d, gap: gap, targetId: b.id, abs: ad };
    }
  }
  return best;
}
