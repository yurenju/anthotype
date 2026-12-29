import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  detailScale,
  FITTED,
  fit,
  fullScale,
  keepInside,
  maxScale,
  MAX_SCALE,
  pinch,
  placeSection,
  sameSpot,
  spread,
  toPhoto,
  visibleSection,
  wheelScale,
  zoom,
} from './view.ts';

const stage = { width: 400, height: 600 };
const fitted = fit({ width: 4000, height: 3000 }, stage, 0);

test('the whole photo fits, with room around it', () => {
  assert.deepEqual(fitted, { width: 400, height: 300 });
  assert.deepEqual(fit({ width: 4000, height: 3000 }, stage, 20), { width: 360, height: 270 });
});

test('zooming keeps the place under the finger', () => {
  const at = { x: 100, y: -60 };
  const before = toPhoto(at, FITTED, fitted);
  assert.deepEqual(before, { x: 0.75, y: 0.3 });
  const zoomed = zoom(zoom(FITTED, 2, at), 5, at);
  const after = toPhoto(at, zoomed, fitted);
  assert.ok(before && after);
  assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
});

test('zooming ends at the whole photo and at the largest scale', () => {
  assert.equal(zoom(FITTED, 0.2, { x: 0, y: 0 }).scale, 1);
  assert.equal(zoom(FITTED, 99, { x: 0, y: 0 }).scale, MAX_SCALE);
});

test('the photo cannot be moved away', () => {
  // At scale 3 it is 1200 x 900: 400 and 150 pixels hang over on each side.
  const far = keepInside({ scale: 3, x: 5000, y: -5000 }, fitted, stage);
  assert.deepEqual(far, { scale: 3, x: 400, y: -150 });
  // At scale 1.5 the height is still smaller than the stage, so it is centered.
  assert.deepEqual(keepInside({ scale: 1.5, x: 10, y: 80 }, fitted, stage), {
    scale: 1.5,
    x: 10,
    y: 0,
  });
});

test('next to the photo there is no position', () => {
  assert.equal(toPhoto({ x: 0, y: 200 }, FITTED, fitted), null);
});

test('two fingers zoom around their middle and move the photo with it', () => {
  const start = spread({ x: -50, y: 0 }, { x: 50, y: 0 });
  // Twice as far apart, and 30 pixels lower.
  const now = spread({ x: -100, y: 30 }, { x: 100, y: 30 });
  assert.deepEqual(pinch(FITTED, start, now), { scale: 2, x: 0, y: 30 });
  // What was between the fingers is still there.
  const beside = spread({ x: 50, y: 0 }, { x: 150, y: 0 });
  const wider = spread({ x: 0, y: 0 }, { x: 200, y: 0 });
  const before = toPhoto(beside.middle, FITTED, fitted);
  assert.deepEqual(toPhoto(wider.middle, pinch(FITTED, beside, wider), fitted), before);
});

test('a wheel, lines and the fingers on a trackpad zoom at a useful speed', () => {
  const wheel = { deltaY: -100, deltaMode: 0, ctrlKey: false };
  assert.ok(Math.abs(wheelScale(wheel) - Math.exp(0.15)) < 1e-9);
  assert.ok(wheelScale({ ...wheel, deltaY: -3, deltaMode: 1 }) > 1.1);
  // Browsers report a pinch as a wheel with Ctrl and small steps.
  const step = wheelScale({ ...wheel, deltaY: -5, ctrlKey: true });
  assert.ok(step > 1.04 && step < 1.1);
  // But a real wheel with Ctrl is not ten times faster.
  assert.equal(wheelScale({ ...wheel, ctrlKey: true }), wheelScale(wheel));
  assert.ok(wheelScale({ ...wheel, deltaY: 100 }) < 1);
});

test('100% is one pixel of the photo on one of the screen', () => {
  const photo = { width: 8160, height: 6120 };
  const phone = fit(photo, { width: 412, height: 600 }, 0);
  // 412 CSS pixels are 1081.5 of the screen.
  assert.ok(Math.abs(fullScale(phone, photo, 2.625) - 8160 / 1081.5) < 1e-9);
  assert.ok(Math.abs(fullScale(phone, photo, 1) - 8160 / 412) < 1e-9);
  // More than the usual limit, which other photos keep.
  assert.ok(maxScale(8160 / 412) > 19);
  assert.equal(maxScale(2), MAX_SCALE);
});

test('a double tap goes to 100%, or a bit closer when the photo is there already', () => {
  assert.equal(detailScale(7.5), 7.5);
  // A small crop fills more pixels of the screen than it has.
  for (const scale of [1.1, 1, 0.2]) assert.equal(detailScale(scale), 1.5);
});

test('at 100% every pixel of the canvas is a whole one of the photo', () => {
  const full = { width: 8160, height: 6120 };
  for (const density of [1, 1.5, 2.625]) {
    const stage = { left: 0, top: 56, width: 412, height: 601 };
    const fitted = fit(full, stage, 0);
    const view = { scale: fullScale(fitted, full, density), x: 123.4, y: -77.7 };
    const seen = { view, fitted, full, stage, density };
    const section = visibleSection(seen);
    assert.ok(section.area.every(Number.isInteger), `${section.area.join()} at ${density}`);
    assert.deepEqual(section.area.slice(2), [section.width, section.height]);
    // The canvas covers the stage, and begins on a pixel of the screen.
    const place = placeSection(section, seen);
    const left = (stage.left + stage.width / 2 + place.x) * density;
    const top = (stage.top + stage.height / 2 + place.y) * density;
    for (const edge of [left, top]) assert.ok(Math.abs(edge - Math.round(edge)) < 1e-6);
    assert.ok(left <= stage.left * density && top <= stage.top * density);
    assert.ok(left + section.width >= (stage.left + stage.width) * density - 1e-6);
    assert.equal(place.scale, 1 / density);
    assert.equal(place.width, section.width);
  }
});

test('a photo that does not fill the stage has no canvas next to it', () => {
  const full = { width: 4000, height: 1000 };
  const stage = { left: 0, top: 0, width: 400, height: 600 };
  const fitted = fit(full, stage, 0);
  const section = visibleSection({
    view: zoom(FITTED, 4, { x: 0, y: 0 }),
    fitted,
    full,
    stage,
    density: 1,
  });
  assert.deepEqual(section, { area: [1500, 0, 1000, 1000], width: 400, height: 400 });
});

test('a part from before stays on its place while zooming', () => {
  const full = { width: 4000, height: 3000 };
  const box = { left: 0, top: 0, ...stage };
  const seen = { view: { scale: 10, x: 0, y: 0 }, fitted, full, stage: box, density: 1 };
  const section = visibleSection(seen);
  const closer = { ...seen, view: { scale: 20, x: 0, y: 0 } };
  const place = placeSection(section, closer);
  assert.equal(place.scale, 2);
  // Twice as large around the middle.
  assert.deepEqual([place.x, place.y], [-400, -600]);
});

test('another file of the photo stays at the same place, also with another shape', () => {
  const before = { width: 400, height: 300 };
  // Twice as large, with the middle of the right half in the middle of the stage.
  const view = { scale: 2, x: -200, y: 60 };
  assert.deepEqual(sameSpot(view, before, before), view);
  // The other one is a little higher, so it is smaller as a whole.
  const after = { width: 200, height: 160 };
  const next = sameSpot(view, before, after);
  assert.deepEqual(next, { scale: 4, x: -200, y: 64 });
  assert.equal(after.width * next.scale, before.width * view.scale);
  // The same fraction of the photo is in the middle.
  assert.equal(next.y / (after.height * next.scale), view.y / (before.height * view.scale));
  assert.deepEqual(sameSpot(FITTED, before, after), FITTED);
});
