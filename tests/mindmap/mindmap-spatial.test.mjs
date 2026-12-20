import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(
  new URL('../../client/js/utils/mindmap-spatial.js', import.meta.url),
  'utf8'
);
const spatial = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));

test('screenToWorld и worldToScreen взаимно обратны', () => {
  const camera = { scale: 1.5, offsetX: -320, offsetY: 140 };
  const world = spatial.screenToWorld(camera, 640, 360);
  const screen = spatial.worldToScreen(camera, world.x, world.y);
  assert.ok(Math.abs(screen.x - 640) < 1e-9);
  assert.ok(Math.abs(screen.y - 360) < 1e-9);
});

test('zoomCameraAt сохраняет мировую точку под курсором', () => {
  const camera = { scale: 1, offsetX: 20, offsetY: -10 };
  const before = spatial.screenToWorld(camera, 300, 200);
  const next = spatial.zoomCameraAt(camera, 300, 200, 2, 0.3, 2);
  const after = spatial.screenToWorld(next, 300, 200);
  assert.equal(next.scale, 2);
  assert.ok(Math.abs(before.x - after.x) < 1e-9);
  assert.ok(Math.abs(before.y - after.y) < 1e-9);
});

test('zoomCameraAt ограничивает масштаб и не двигает камеру на границе', () => {
  const camera = { scale: 2, offsetX: 10, offsetY: 20 };
  const next = spatial.zoomCameraAt(camera, 100, 100, 5, 0.3, 2);
  assert.deepEqual(next, camera);
});

test('createSpatialGrid: вставка, обновление, удаление и запрос совпадают с перебором', () => {
  let seed = 123456789;
  function rnd() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const grid = spatial.createSpatialGrid(128);
  const items = new Map();
  for (let i = 0; i < 400; i++) {
    const l = rnd() * 4000 - 2000;
    const t = rnd() * 4000 - 2000;
    const w = 40 + rnd() * 300;
    const h = 30 + rnd() * 160;
    const box = { l, t, r: l + w, b: t + h };
    items.set('n' + i, box);
    grid.insert('n' + i, box);
  }

  // Часть блоков сдвигаем и часть удаляем.
  for (let i = 0; i < 400; i += 5) {
    const id = 'n' + i;
    const old = items.get(id);
    const next = { l: old.l + 900, t: old.t - 500, r: old.r + 900, b: old.b - 500 };
    items.set(id, next);
    grid.update(id, next);
  }
  for (let i = 3; i < 400; i += 17) {
    items.delete('n' + i);
    grid.remove('n' + i);
  }
  assert.equal(grid.size(), items.size);

  for (let q = 0; q < 80; q++) {
    const l = rnd() * 5000 - 2500;
    const t = rnd() * 5000 - 2500;
    const r = l + 100 + rnd() * 900;
    const b = t + 100 + rnd() * 900;
    const query = { l, t, r, b };
    const expected = [];
    items.forEach((box, id) => {
      if (spatial.boxesIntersect(box, query)) expected.push(id);
    });
    const actual = grid.queryRect(l, t, r, b);
    assert.deepEqual(actual.sort(), expected.sort());
  }
});

test('createSpatialGrid корректно обрабатывает большой прямоугольник через несколько ячеек', () => {
  const grid = spatial.createSpatialGrid(100);
  grid.insert('wide', { l: -350, t: -20, r: 420, b: 30 });
  assert.deepEqual(grid.queryRect(0, 0, 1, 1), ['wide']);
  assert.deepEqual(grid.queryRect(500, 0, 600, 50), []);
  grid.update('wide', { l: 0, t: 0, r: 10, b: 10 });
  assert.deepEqual(grid.queryRect(300, 0, 400, 50), []);
  assert.deepEqual(grid.queryRect(0, 0, 1, 1), ['wide']);
});
