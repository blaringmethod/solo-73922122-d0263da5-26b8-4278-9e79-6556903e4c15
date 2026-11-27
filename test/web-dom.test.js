import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { getAllNotchDistances, pointAtDistance, compiledEdges } from '../public/core.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.join(__dirname, '..', 'public', 'index.html');

let dom;
let window;
let document;
let app;

test.before(async () => {
  dom = await JSDOM.fromFile(htmlPath, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  window = dom.window;
  document = window.document;

  globalThis.window = window;
  globalThis.document = document;
  globalThis.HTMLElement = window.HTMLElement;
  globalThis.SVGElement = window.SVGElement;
  globalThis.Node = window.Node;
  globalThis.Event = window.Event;
  globalThis.MouseEvent = window.MouseEvent;

  await import('../public/app.js');
  app = window.__patternApp;
  assert.ok(app, 'app should expose integration hook after initialization');

  const svg = document.querySelector('#pattern-svg');
  svg.createSVGPoint = () => ({
    x: 0,
    y: 0,
    matrixTransform() {
      return { x: this.x, y: this.y };
    },
  });
  svg.getScreenCTM = () => ({ inverse: () => ({}) });
});

test.after(() => {
  delete globalThis.window;
  delete globalThis.document;
  dom?.window.close();
});

function clickEdgeAtDistance(side, distance) {
  const state = app.getState();
  const edges = compiledEdges(state);
  const p = pointAtDistance(edges[side], distance);
  const path = document.querySelector(`path.edge-hit[data-side="${side}"]`);
  const event = new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    clientX: p.x,
    clientY: p.y,
  });
  path.dispatchEvent(event);
  return p;
}

function setAlignmentValue(id, side, value) {
  const input = document.querySelector(`input[data-alignment-id="${id}"][data-side="${side}"]`);
  input.value = String(value);
  input.dispatchEvent(new window.Event('change', { bubbles: true }));
  return input;
}

test('web workflow: click, lock, then adjust alignment and preserve/roll back table', () => {
  // 1. A real SVG click creates N1 and its proportional B mate.
  clickEdgeAtDistance('A', 20);
  let state = app.getState();
  assert.equal(state.notches.length, 1);
  const n1 = state.notches[0];
  assert.equal(n1.manualSide, 'A');
  assert.equal(n1.status, 'proposed');

  const dimensionTable = document.querySelector('#dimension-table tbody');
  assert.match(dimensionTable.textContent, /N1-A/);
  assert.match(dimensionTable.textContent, /N1-B/);

  // 2. Click the actual lock button in the rendered notch card.
  const lockButton = document.querySelector(`button[data-lock-notch="${n1.id}"]`);
  assert.ok(lockButton);
  lockButton.click();

  state = app.getState();
  const lockedNotch = state.notches.find((n) => n.id === n1.id);
  assert.equal(lockedNotch.status, 'locked');
  const lockedAlignment = state.alignments.find((p) => p.notchId === n1.id);
  assert.ok(lockedAlignment, 'locking should create an alignment point');
  assert.equal(lockedAlignment.locked, true);

  const lockedInput = document.querySelector(
    `input[data-alignment-id="${lockedAlignment.id}"][data-side="a"]`,
  );
  assert.ok(lockedInput.disabled, 'locked A distance input should be disabled');
  assert.equal(app.updateAlignment(lockedAlignment.id, { a: 99 }).ok, false);
  assert.equal(app.updateAlignment(lockedAlignment.id, { a: 99 }).error.code, 'ALIGNMENT_LOCKED');

  // 3. Create a second manual notch after locking.
  clickEdgeAtDistance('A', 35);
  state = app.getState();
  assert.equal(state.notches.length, 2);
  const n2 = state.notches.find((n) => n.id !== n1.id);
  assert.equal(n2.status, 'proposed');
  const beforeAdjustRows = dimensionTable.textContent;
  const n2BBefore = getAllNotchDistances(state).find((x) => x.notch.id === n2.id).distances.b;

  // 4. Adjust unlocked P1 through its table input after the lock.
  setAlignmentValue('P1', 'a', 60);
  state = app.getState();
  assert.equal(state.alignments.find((p) => p.id === 'P1').a, 60);
  const afterAdjust = getAllNotchDistances(state);
  const n2After = afterAdjust.find((x) => x.notch.id === n2.id).distances;
  const n1After = afterAdjust.find((x) => x.notch.id === n1.id).distances;

  assert.equal(n2After.a, 35, 'manually clicked A coordinate stays at original arc distance');
  assert.notEqual(n2After.b, n2BBefore, 'proposed B mate is recalculated');
  assert.ok(Math.abs(n2After.b - n2BBefore) > 0.01);
  assert.ok(Math.abs(n1After.a - lockedNotch.a) < 1e-6);
  assert.ok(Math.abs(n1After.b - lockedNotch.b) < 1e-6);
  assert.match(dimensionTable.textContent, /35\.00/);

  // 5. Invalid crossing edit: alert explains conflict and table/graph data stay old.
  const validTableBeforeConflict = dimensionTable.textContent;
  const invalidInput = setAlignmentValue('P2', 'a', 50);
  const alertBox = document.querySelector('#alert');
  assert.equal(alertBox.hidden, false);
  assert.match(alertBox.textContent, /交叉|次序/);
  assert.equal(invalidInput.getAttribute('aria-invalid'), 'true');

  state = app.getState();
  assert.ok(Math.abs(state.alignments.find((p) => p.id === 'P2').a - 136.5) < 1e-6);
  assert.equal(dimensionTable.textContent, validTableBeforeConflict, 'dimension table must not change after conflict');

  // 6. A new click less than 3 mm from locked N1 is rejected and table stays.
  clickEdgeAtDistance('A', 21);
  state = app.getState();
  assert.equal(state.notches.length, 2, 'conflicting notch must not be committed');
  assert.match(document.querySelector('#alert').textContent, /不足 3 mm/);
  assert.equal(dimensionTable.textContent, validTableBeforeConflict);

  // SVG still contains exactly two committed notch groups/pairs.
  assert.equal(document.querySelectorAll('g.notch-mark[data-notch-side="A"]').length, 2);
  assert.equal(document.querySelectorAll('[data-alignment-id]').length >= 4, true);
});
