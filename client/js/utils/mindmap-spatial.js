// Пространственный индекс и камера Mind Map.
// Чистые функции без DOM: используются горячими путями (отсечение,
// выделение рамкой, поиск соседей) и проверяются тестами.

export function boxesIntersect(a, b) {
  return !(a.r < b.l || a.l > b.r || a.b < b.t || a.t > b.b);
}

export function pointInBox(x, y, box) {
  return x >= box.l && x <= box.r && y >= box.t && y <= box.b;
}

export function screenToWorld(camera, sx, sy) {
  return {
    x: (sx - camera.offsetX) / camera.scale,
    y: (sy - camera.offsetY) / camera.scale
  };
}

export function worldToScreen(camera, wx, wy) {
  return {
    x: wx * camera.scale + camera.offsetX,
    y: wy * camera.scale + camera.offsetY
  };
}

// Масштабирование относительно точки экрана (курсора или центра).
export function zoomCameraAt(camera, sx, sy, nextScale, minScale, maxScale) {
  var scale = Math.max(minScale, Math.min(maxScale, nextScale));
  if (scale === camera.scale) {
    return { scale: camera.scale, offsetX: camera.offsetX, offsetY: camera.offsetY };
  }
  var k = scale / camera.scale;
  return {
    scale: scale,
    offsetX: sx - (sx - camera.offsetX) * k,
    offsetY: sy - (sy - camera.offsetY) * k
  };
}

// Равномерная сетка по мировым координатам. Ячейки создаются лениво,
// поэтому разреженная карта с большим разбросом блоков не тратит память.
export function createSpatialGrid(cellSize) {
  var size = cellSize > 0 ? cellSize : 256;
  var cells = new Map();
  var boxes = new Map();

  function cellRange(box) {
    return {
      x0: Math.floor(box.l / size),
      x1: Math.floor(box.r / size),
      y0: Math.floor(box.t / size),
      y1: Math.floor(box.b / size)
    };
  }

  function key(cx, cy) { return cx + ':' + cy; }

  function insert(id, box) {
    var range = cellRange(box);
    for (var cx = range.x0; cx <= range.x1; cx++) {
      for (var cy = range.y0; cy <= range.y1; cy++) {
        var k = key(cx, cy);
        var cell = cells.get(k);
        if (!cell) { cell = new Set(); cells.set(k, cell); }
        cell.add(id);
      }
    }
    boxes.set(id, { l: box.l, t: box.t, r: box.r, b: box.b });
  }

  function remove(id) {
    var box = boxes.get(id);
    if (!box) return;
    var range = cellRange(box);
    for (var cx = range.x0; cx <= range.x1; cx++) {
      for (var cy = range.y0; cy <= range.y1; cy++) {
        var k = key(cx, cy);
        var cell = cells.get(k);
        if (!cell) continue;
        cell.delete(id);
        if (!cell.size) cells.delete(k);
      }
    }
    boxes.delete(id);
  }

  function update(id, box) { remove(id); insert(id, box); }

  // Штамп вместо Set на каждый запрос: во время рамки и перерисовки
  // сцены queryRect вызывается каждый кадр, лишние аллокации не нужны.
  var queryStamp = 0;
  var seen = new Map();

  function queryRect(l, t, r, b, out) {
    var result = out || [];
    if (out) out.length = 0;
    queryStamp++;
    if (queryStamp > 2147483000) { queryStamp = 1; seen.clear(); }
    var stamp = queryStamp;
    var x0 = Math.floor(l / size);
    var x1 = Math.floor(r / size);
    var y0 = Math.floor(t / size);
    var y1 = Math.floor(b / size);
    for (var cx = x0; cx <= x1; cx++) {
      for (var cy = y0; cy <= y1; cy++) {
        var cell = cells.get(cx + ':' + cy);
        if (!cell) continue;
        for (var id of cell) {
          if (seen.get(id) === stamp) continue;
          seen.set(id, stamp);
          var box = boxes.get(id);
          if (box && !(box.r < l || box.l > r || box.b < t || box.t > b)) result.push(id);
        }
      }
    }
    return result;
  }

  return {
    cellSize: size,
    insert: insert,
    remove: remove,
    update: update,
    queryRect: queryRect,
    has: function(id) { return boxes.has(id); },
    boxOf: function(id) { return boxes.get(id) || null; },
    size: function() { return boxes.size; },
    clear: function() { cells.clear(); boxes.clear(); }
  };
}
