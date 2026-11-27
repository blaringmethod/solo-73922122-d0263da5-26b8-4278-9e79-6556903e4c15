import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addNotchAtDistance,
  compilePolyline,
  createSampleState,
  formatMm,
  getAllNotchDistances,
  lockNotchPair,
  mapAcross,
  nearestDistance,
  parsePolylineText,
  updateAlignment,
  validateDoc,
} from '../public/core.js';

function simpleState() {
  return {
    version: 1,
    seq: 1,
    polylines: {
      A: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      B: [{ x: 0, y: 10 }, { x: 80, y: 10 }],
    },
    alignments: [
      { id: 'P1', label: 'P1', a: 40, b: 32, locked: false, kind: 'manual' },
    ],
    notches: [],
  };
}

test('sample document is internally valid', () => {
  const result = validateDoc(createSampleState());
  assert.equal(result.ok, true, result.error?.message);
});

test('parse polyline text accepts comma and newline coordinates', () => {
  const parsed = parsePolylineText('0, 0\n40,-5\n80 ,0');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.points[1], { x: 40, y: -5 });
  assert.equal(parsePolylineText('0,0\n1').ok, false);
});

test('arc table and nearest projection return millimetres from start', () => {
  const poly = compilePolyline([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 60, y: 40 }]);
  assert.equal(poly.total, 80);
  assert.equal(nearestDistance(poly, 35, 55), 55);
  assert.equal(nearestDistance(poly, 60, 40), 80);
});

test('notch on A maps by arc ratio inside alignment segment', () => {
  const state = simpleState();
  const result = addNotchAtDistance(state, 'A', 20);
  assert.equal(result.ok, true, result.error?.message);
  const distances = getAllNotchDistances(result.state)[0].distances;
  assert.equal(distances.a, 20);
  assert.equal(formatMm(distances.b), '16.00');
});

test('notch on B maps back to A by the same segment ratio', () => {
  const result = addNotchAtDistance(simpleState(), 'B', 16);
  assert.equal(result.ok, true);
  const distances = getAllNotchDistances(result.state)[0].distances;
  assert.equal(distances.b, 16);
  assert.equal(distances.a, 20);
});

test('alignment adjustment keeps manual click fixed and recomputes only mate', () => {
  let result = addNotchAtDistance(simpleState(), 'A', 20);
  assert.equal(result.ok, true);
  const before = result.state;
  assert.equal(formatMm(getAllNotchDistances(before)[0].distances.b), '16.00');

  const adjusted = updateAlignment(before, 'P1', { a: 50 });
  assert.equal(adjusted.ok, true, adjusted.error?.message);
  const distances = getAllNotchDistances(adjusted.state)[0].distances;
  assert.equal(distances.a, 20, 'manual arc position must not move');
  assert.equal(distances.b, 12.8, 'mate uses 20/50 of first paired segment');
});

test('locked pair becomes immovable alignment point and survives later adjustment', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  assert.equal(added.ok, true);
  const notchId = added.notchId;

  let locked = lockNotchPair(added.state, notchId);
  assert.equal(locked.ok, true, locked.error?.message);
  const lockedAlignment = locked.state.alignments.find((p) => p.notchId === notchId);
  assert.ok(lockedAlignment);
  assert.equal(lockedAlignment.locked, true);
  assert.equal(lockedAlignment.a, 70);
  assert.equal(lockedAlignment.b, 56);

  const moveLocked = updateAlignment(locked.state, lockedAlignment.id, { a: 71 });
  assert.equal(moveLocked.ok, false);
  assert.equal(moveLocked.error.code, 'ALIGNMENT_LOCKED');
  assert.equal(moveLocked.state, locked.state, 'failed update must return prior state reference');

  const moveP1 = updateAlignment(locked.state, 'P1', { a: 45, b: 32 });
  assert.equal(moveP1.ok, true, moveP1.error?.message);
  const stillLocked = moveP1.state.alignments.find((p) => p.id === lockedAlignment.id);
  assert.equal(stillLocked.a, 70);
  assert.equal(stillLocked.b, 56);
});

test('crossing alignment edit is rejected and previous state is preserved', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  let locked = lockNotchPair(added.state, added.notchId);
  const lockedId = locked.state.alignments.find((p) => p.kind === 'locked-notch').id;

  // Move P1 beyond the locked A coordinate while B remains before locked B.
  const bad = updateAlignment(locked.state, 'P1', { a: 80 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'ALIGNMENT_CROSSING');
  assert.equal(bad.state, locked.state);
  assert.equal(bad.state.alignments.find((p) => p.id === 'P1').a, 40);
  assert.ok(bad.state.alignments.find((p) => p.id === lockedId).locked);
});

test('coincident alignment edit is rejected', () => {
  let added = addNotchAtDistance(simpleState(), 'A', 70);
  let locked = lockNotchPair(added.state, added.notchId);
  const bad = updateAlignment(locked.state, 'P1', { b: 56 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'ALIGNMENT_COINCIDENT');
  assert.equal(bad.state, locked.state);
});

test('same-side notches under 3 mm are rejected without changing document', () => {
  const state = simpleState();
  const first = addNotchAtDistance(state, 'A', 20);
  assert.equal(first.ok, true);
  const tooClose = addNotchAtDistance(first.state, 'A', 22.5);
  assert.equal(tooClose.ok, false);
  assert.equal(tooClose.error.code, 'NOTCH_TOO_CLOSE');
  assert.equal(tooClose.state, first.state);
  assert.equal(tooClose.state.notches.length, 1);
});

test('exactly 3 mm gap is allowed when both sides satisfy spacing', () => {
  const state = {
    ...simpleState(),
    polylines: {
      A: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      B: [{ x: 0, y: 20 }, { x: 100, y: 20 }],
    },
    alignments: [],
  };
  const first = addNotchAtDistance(state, 'A', 20);
  const exact = addNotchAtDistance(first.state, 'A', 23);
  assert.equal(exact.ok, true, exact.error?.message);
  assert.equal(exact.state.notches.length, 2);
});

test('mapAcross clamps endpoint positions to paired endpoints', () => {
  const state = simpleState();
  assert.equal(mapAcross(state, 'A', 0).distance, 0);
  assert.equal(mapAcross(state, 'A', 100).distance, 80);
});
