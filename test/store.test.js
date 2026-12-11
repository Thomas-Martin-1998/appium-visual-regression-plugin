'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PNG } = require('pngjs');
const { VisualStore, safeName } = require('../lib/store');

/** Solid colour PNG, optionally with a filled rectangle. */
function makePng(width, height, color, rect) {
  const png = new PNG({ width, height });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inRect = rect && x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h;
      const [r, g, b] = inRect ? rect.color : color;
      const i = (y * width + x) * 4;
      png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

async function tmpStore(opts = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vr-test-'));
  return { dir, store: new VisualStore({ basePath: dir, ...opts }) };
}

const white = [255, 255, 255];
const base = { tolerance: 0, threshold: 0.1 };

test('first check creates the baseline', async () => {
  const { dir, store } = await tmpStore();
  const r = await store.check({ ...base, project: 'app', name: 'home', png: makePng(10, 10, white) });
  assert.equal(r.status, 'new');
  assert.equal(r.passed, true);
  await fs.access(path.join(dir, 'app', 'baseline', 'home.png'));
  await fs.access(path.join(dir, 'app', 'actual', r.actual));
  await fs.access(path.join(dir, 'app', 'diff'));
});

test('identical screenshot passes with 0% and no diff image', async () => {
  const { store } = await tmpStore();
  await store.check({ ...base, project: 'app', name: 'home', png: makePng(10, 10, white) });
  const r = await store.check({ ...base, project: 'app', name: 'home', png: makePng(10, 10, white) });
  assert.equal(r.status, 'passed');
  assert.equal(r.diffPercent, 0);
  assert.equal(r.diffPath, null);
});

test('changed pixels fail and produce a diff image; accept updates baseline', async () => {
  const { dir, store } = await tmpStore();
  await store.check({ ...base, project: 'app', name: 'home', png: makePng(10, 10, white) });
  const changed = makePng(10, 10, white, { x: 0, y: 0, w: 5, h: 2, color: [0, 0, 0] });
  const r = await store.check({ ...base, project: 'app', name: 'home', png: changed });
  assert.equal(r.status, 'failed');
  assert.equal(r.diffPixels, 10);
  assert.equal(r.diffPercent, 10);
  await fs.access(r.diffPath);

  // within tolerance passes
  const r2 = await store.check({ ...base, tolerance: 10, project: 'app', name: 'home', png: changed });
  assert.equal(r2.status, 'passed');

  await store.accept('app', r.id);
  const baseline = await fs.readFile(path.join(dir, 'app', 'baseline', 'home.png'));
  assert.deepEqual(baseline, changed);
  const r3 = await store.check({ ...base, project: 'app', name: 'home', png: changed });
  assert.equal(r3.status, 'passed');

  const history = await store.readHistory('app');
  assert.equal(history.checks.length, 4);
  assert.equal(history.baselines.home.fromCheck, r.id);
  assert.ok(history.checks.find((c) => c.id === r.id).acceptedAt);
});

test('different size fails', async () => {
  const { store } = await tmpStore();
  await store.check({ ...base, project: 'app', name: 'home', png: makePng(10, 10, white) });
  const r = await store.check({ ...base, tolerance: 100, project: 'app', name: 'home', png: makePng(10, 12, white) });
  assert.equal(r.status, 'failed');
  assert.equal(r.sizeMismatch, true);
  assert.equal(r.diffPixels, 20);
});

test('history is pruned with its images', async () => {
  const { dir, store } = await tmpStore({ historyLimit: 2 });
  for (let i = 0; i < 4; i++) {
    await store.check({ ...base, project: 'app', name: 'home', png: makePng(4, 4, [i * 50, 0, 0]) });
  }
  const history = await store.readHistory('app');
  assert.equal(history.checks.length, 2);
  const actual = await fs.readdir(path.join(dir, 'app', 'actual'));
  assert.equal(actual.length, 2);
});

test('concurrent checks do not lose history entries', async () => {
  const { store } = await tmpStore();
  await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      store.check({ ...base, project: 'app', name: `s${i % 3}`, png: makePng(4, 4, white) }),
    ),
  );
  assert.equal((await store.readHistory('app')).checks.length, 10);
});

test('projects are listed with review counts', async () => {
  const { store } = await tmpStore();
  await store.check({ ...base, project: 'a', name: 'x', png: makePng(4, 4, white) });
  await store.check({ ...base, project: 'b', name: 'x', png: makePng(4, 4, white) });
  await store.check({ ...base, project: 'b', name: 'x', png: makePng(4, 4, [0, 0, 0]) });
  const projects = await store.listProjects();
  assert.deepEqual(projects.map((p) => p.name).sort(), ['a', 'b']);
  assert.equal(projects.find((p) => p.name === 'b').needsReview, 1);
});

test('names are sanitised and image paths validated', async () => {
  const { store } = await tmpStore();
  assert.equal(safeName('login/screen 1'), 'login_screen_1');
  assert.equal(safeName('../etc'), '__etc');
  assert.equal(store.imagePath('app', 'secret', 'x.png'), null);
  assert.equal(store.imagePath('app', 'baseline', '../x.png'), null);
  assert.ok(store.imagePath('app', 'baseline', 'x.png'));
  assert.throws(() => safeName(''), /non-empty/);
});
