import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// package.json у проекта commonjs, поэтому ESM-исходник клиента
// подгружаем как data-URL — без сборки и без дублирования кода.
const source = await readFile(
  new URL('../../client/js/utils/mindmap-geometry.js', import.meta.url),
  'utf8'
);
const geo = await import('data:text/javascript;charset=utf-8,' + encodeURIComponent(source));

test('intervalGap считает зазор и 0 при пересечении/касании', () => {
  assert.equal(geo.intervalGap(0, 10, 20, 30), 10);
  assert.equal(geo.intervalGap(20, 30, 0, 10), 10);
  assert.equal(geo.intervalGap(0, 20, 10, 30), 0);
  assert.equal(geo.intervalGap(10, 20, 0, 10), 0);
});

test('snapGuideSegment ограничивает длину и масштабируется', () => {
  const seg = geo.snapGuideSegment(0, 10, 10, 20, 1);
  assert.ok(seg.end - seg.start >= 14);
  assert.ok(seg.end - seg.start <= 32);
  assert.ok(seg.start < 10 && seg.end > 10);

  const longSeg = geo.snapGuideSegment(0, 10, 1000, 1010, 1);
  assert.ok(Math.abs((longSeg.end - longSeg.start) - 32) < 1e-9);

  // Мировая длина направляющей обратно пропорциональна масштабу:
  // на экране она остаётся не короче 14px.
  const zoomed = geo.snapGuideSegment(0, 10, 10, 20, 2);
  assert.ok(Math.abs((zoomed.end - zoomed.start) - 7) < 1e-6);
});

test('nodeBox использует кэш размеров и размеры по умолчанию', () => {
  const n = { id: 'a', x: 100, y: 50 };
  const box = geo.nodeBox(n, { a: { w: 200, h: 80 } });
  assert.deepEqual(box, { l: 0, r: 200, t: 10, b: 90, cx: 100, cy: 50 });

  const def = geo.nodeBox(n, {});
  assert.equal(def.r - def.l, 128);
  assert.equal(def.b - def.t, 44);
});

test('measureGroupBox одним проходом охватывает заголовок и видимых детей', () => {
  const nodeSizes = {
    h: { w: 100, h: 40 },
    a: { w: 120, h: 50 },
    b: { w: 200, h: 60 }
  };
  const heading = { id: 'h', x: 0, y: 0 };
  const children = [
    { id: 'a', x: 100, y: 60 },
    { id: 'hidden', x: 9999, y: 9999, hidden: true },
    { id: 'b', x: -150, y: -80 }
  ];
  const box = geo.measureGroupBox(heading, children, nodeSizes, { padX: 22, padTop: 14, padBottom: 18 });
  // Самые левые/верхние — b (-250..-50, -110..-50), самые правые/нижние — a (40..160, 35..85)
  assert.equal(box.left, -250 - 22);
  assert.equal(box.top, -110 - 14);
  assert.equal(box.width, (160 - -250) + 44);
  assert.equal(box.height, (85 - -110) + 14 + 18);
  assert.equal(box.r, 160);
  assert.equal(box.b, 85);
});

test('measureGroupBox без детей и без заголовка возвращает null', () => {
  assert.equal(geo.measureGroupBox(null, [], {}, null), null);
  const box = geo.measureGroupBox({ id: 'h', x: 0, y: 0 }, [], {}, null);
  assert.equal(box.width, 128 + 44);
});

test('bestSnapX ловит края и центр, выбирает минимальное смещение', () => {
  const moved = { l: 98, r: 198, t: 0, b: 40, cx: 148, cy: 20 };
  const neighbor = { id: 'n1', l: 100, r: 200, t: 50, b: 90, cx: 150, cy: 70 };
  const best = geo.bestSnapX(moved, [neighbor], 4, 48);
  assert.equal(best.side, 'l');
  assert.equal(best.delta, 2);
  assert.equal(best.line, 100);
  assert.equal(best.targetId, 'n1');
});

test('bestSnapX учитывает перпендикулярный зазор near и порог attract', () => {
  const moved = { l: 0, r: 100, t: 0, b: 40, cx: 50, cy: 20 };
  const farX = { id: 'farX', l: 0, r: 10, t: 100, b: 140, cx: 5, cy: 120 };
  assert.equal(geo.bestSnapX(moved, [farX], 4, 48), null);

  const nearEdge = { id: 'near', l: 4.5, r: 20, t: 0, b: 40, cx: 12, cy: 20 };
  assert.equal(geo.bestSnapX(moved, [nearEdge], 4, 48), null);

  const nearCenter = { id: 'nearC', l: 10, r: 40, t: 0, b: 40, cx: 53, cy: 20 };
  const best = geo.bestSnapX(moved, [nearCenter], 4, 48);
  assert.equal(best.side, 'c');
  assert.equal(best.delta, 3);
});

test('bestSnapY работает по вертикали и выбирает ближайшую линию', () => {
  const moved = { l: 0, r: 100, t: 98, b: 138, cx: 50, cy: 118 };
  const n = { id: 'n1', l: 120, r: 220, t: 100, b: 200, cx: 170, cy: 150 };
  const best = geo.bestSnapY(moved, [n], 4, 48);
  assert.equal(best.side, 't');
  assert.equal(best.delta, 2);
});

test('bestSnapY при равном смещении предпочитает меньший зазор по X', () => {
  const moved = { l: 0, r: 100, t: 100, b: 140, cx: 50, cy: 120 };
  const tight = { id: 'tight', l: 102, r: 150, t: 102, b: 142, cx: 126, cy: 122 };
  const loose = { id: 'loose', l: 140, r: 180, t: 102, b: 142, cx: 160, cy: 122 };
  const best = geo.bestSnapY(moved, [loose, tight], 4, 48);
  assert.equal(best.side, 't');
  assert.equal(best.targetId, 'tight');
  assert.equal(best.delta, 2);
});
