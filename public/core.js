// Pattern notch matching domain logic.
// All distances are arc lengths in millimetres from the stitch-start end.

export const EPS = 1e-7;
export const NOTCH_MIN_GAP_MM = 3;
export const SNAP_MM = 0.25;

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Parse textarea content as `x,y` points separated by newlines, semicolons
 * or whitespace-separated coordinate pairs.
 */
export function parsePolylineText(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: '折线内容为空。' };
  }

  const records = text
    .trim()
    .split(/[\n;]+/)
    .map((line) => line.trim())
    .filter(Boolean);

  const points = [];
  const lineErrors = [];
  const numberPattern = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?/gi;

  records.forEach((record, index) => {
    const cleaned = record.replace(/[()[\]]/g, ' ');
    const numbers = cleaned.match(numberPattern)?.map(Number) || [];
    if (!numbers.length || numbers.some((n) => !Number.isFinite(n))) {
      lineErrors.push(`第 ${index + 1} 段“${record}”含非数字坐标。`);
      return;
    }
    if (numbers.length % 2 !== 0) {
      lineErrors.push(`第 ${index + 1} 段“${record}”的坐标必须成对出现。`);
      return;
    }
    for (let i = 0; i < numbers.length; i += 2) {
      points.push({ x: numbers[i], y: numbers[i + 1] });
    }
  });

  if (lineErrors.length) {
    return { ok: false, error: lineErrors.join(' ') };
  }
  if (points.length < 2) {
    return { ok: false, error: '每条折线至少需要两个点。' };
  }
  for (let i = 1; i < points.length; i += 1) {
    if (Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y) < EPS) {
      return { ok: false, error: `第 ${i} 点与第 ${i + 1} 点重合，线段长度为 0。` };
    }
  }
  return { ok: true, points };
}

export function polylineToText(points) {
  return points.map((p) => `${roundInput(p.x)}, ${roundInput(p.y)}`).join('\n');
}

function roundInput(value) {
  return Math.abs(value - Math.round(value)) < 1e-9 ? String(Math.round(value)) : Number(value).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

/** Build cumulative arc-length table for a polyline. */
export function compilePolyline(points) {
  if (!Array.isArray(points) || points.length < 2) {
    throw new Error('折线至少需要两个点');
  }
  const segmentLengths = [];
  const cumulative = [0];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const length = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    segmentLengths.push(length);
    total += length;
    cumulative.push(total);
  }
  return { points, segmentLengths, cumulative, total };
}

export function compiledEdges(doc) {
  return {
    A: compilePolyline(doc.polylines.A),
    B: compilePolyline(doc.polylines.B),
  };
}

/** Return position, tangent and segment index at an arc distance. */
export function pointAtDistance(poly, distance) {
  const d = Math.max(0, Math.min(poly.total, distance));
  if (d <= EPS) {
    const p0 = poly.points[0];
    const p1 = poly.points[1];
    const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    return { x: p0.x, y: p0.y, angle, segmentIndex: 0, ratio: 0, distance: 0 };
  }
  if (d >= poly.total - EPS) {
    const n = poly.points.length;
    const p0 = poly.points[n - 2];
    const p1 = poly.points[n - 1];
    const angle = Math.atan2(p1.y - p0.y, p1.x - p0.x);
    return { x: p1.x, y: p1.y, angle, segmentIndex: poly.segmentLengths.length - 1, ratio: 1, distance: poly.total };
  }

  let segmentIndex = 0;
  for (let i = 0; i < poly.segmentLengths.length; i += 1) {
    if (d >= poly.cumulative[i] - EPS && d <= poly.cumulative[i + 1] + EPS) {
      segmentIndex = i;
      break;
    }
  }

  const p0 = poly.points[segmentIndex];
  const p1 = poly.points[segmentIndex + 1];
  const segmentLength = poly.segmentLengths[segmentIndex];
  const start = poly.cumulative[segmentIndex];
  const ratio = Math.max(0, Math.min(1, (d - start) / segmentLength));
  return {
    x: p0.x + (p1.x - p0.x) * ratio,
    y: p0.y + (p1.y - p0.y) * ratio,
    angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
    segmentIndex,
    ratio,
    distance: d,
  };
}

/** Find arc coordinate of the closest projection of (x,y) onto a polyline. */
export function nearestDistance(poly, x, y) {
  let best = { distance: 0, metric: Infinity, x: 0, y: 0 };
  for (let i = 0; i < poly.segmentLengths.length; i += 1) {
    const p0 = poly.points[i];
    const p1 = poly.points[i + 1];
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const lengthSquared = dx * dx + dy * dy;
    let t = ((x - p0.x) * dx + (y - p0.y) * dy) / lengthSquared;
    t = Math.max(0, Math.min(1, t));
    const px = p0.x + dx * t;
    const py = p0.y + dy * t;
    const metric = (px - x) ** 2 + (py - y) ** 2;
    if (metric < best.metric) {
      best = {
        metric,
        x: px,
        y: py,
        distance: poly.cumulative[i] + t * poly.segmentLengths[i],
      };
    }
  }
  return best.distance;
}

/** Start/end plus paired interior alignment points in pair order. */
export function getBoundaries(doc, edges = compiledEdges(doc)) {
  return [
    { id: 'start', label: '起针端', a: 0, b: 0, fixed: true },
    ...doc.alignments.map((p) => ({ ...p })),
    { id: 'end', label: '尾端', a: edges.A.total, b: edges.B.total, fixed: true },
  ];
}

export function segmentForDistance(boundaries, side, distance) {
  const key = String(side).toLowerCase();
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const lo = boundaries[i][key];
    const hi = boundaries[i + 1][key];
    if (distance >= lo - EPS && distance <= hi + EPS) {
      const span = hi - lo;
      const ratio = span <= EPS ? 0 : Math.max(0, Math.min(1, (distance - lo) / span));
      return { index: i, ratio, from: boundaries[i], to: boundaries[i + 1] };
    }
  }
  // Numerical safety: clamp to first/last segment.
  if (distance < boundaries[0][key]) return { index: 0, ratio: 0, from: boundaries[0], to: boundaries[1] };
  const last = boundaries.length - 2;
  return { index: last, ratio: 1, from: boundaries[last], to: boundaries[last + 1] };
}

/** Map an arc distance on one edge to the paired point on the other edge. */
export function mapAcross(doc, manualSide, distance, edges = compiledEdges(doc)) {
  const side = manualSide.toUpperCase();
  const other = side === 'A' ? 'B' : 'A';
  const boundaries = getBoundaries(doc, edges);
  const segment = segmentForDistance(boundaries, side, distance);
  const loOther = segment.from[other.toLowerCase()];
  const hiOther = segment.to[other.toLowerCase()];
  return {
    distance: loOther + segment.ratio * (hiOther - loOther),
    ratio: segment.ratio,
    segmentIndex: segment.index,
  };
}

/**
 * Effective A/B distances for every notch pair.
 * Proposed pairs have one fixed manual coordinate and a recomputed mate.
 * Locked pairs keep both original coordinates.
 */
export function getNotchDistances(doc, notch, edges = compiledEdges(doc), boundaries = getBoundaries(doc, edges)) {
  if (notch.status === 'locked' && finiteNumber(notch.a) && finiteNumber(notch.b)) {
    return { a: notch.a, b: notch.b };
  }
  const manualSide = notch.manualSide;
  const manualDistance = notch.manualDistance;
  const mapped = mapAcross(doc, manualSide, manualDistance, edges);
  return manualSide === 'A'
    ? { a: manualDistance, b: mapped.distance }
    : { a: mapped.distance, b: manualDistance };
}

export function getAllNotchDistances(doc) {
  const edges = compiledEdges(doc);
  const boundaries = getBoundaries(doc, edges);
  return doc.notches.map((n) => ({ notch: n, distances: getNotchDistances(doc, n, edges, boundaries) }));
}

function error(code, message) {
  return { ok: false, error: { code, message } };
}

/** Validate geometry, alignment order/crossing/coincidence and notch gaps. */
export function validateDoc(doc) {
  let edges;
  try {
    edges = compiledEdges(doc);
  } catch (err) {
    return error('BAD_POLYLINE', err.message);
  }

  for (const side of ['A', 'B']) {
    if (!(edges[side].total > EPS)) {
      return error('BAD_POLYLINE', `${side} 边折线长度必须大于 0。`);
    }
  }

  for (const p of doc.alignments) {
    if (!finiteNumber(p.a) || !finiteNumber(p.b)) {
      return error('BAD_ALIGNMENT', '对位点距离必须是数字。');
    }
    if (p.a < -EPS || p.a > edges.A.total + EPS || p.b < -EPS || p.b > edges.B.total + EPS) {
      return error('ALIGNMENT_OUT_OF_RANGE', `对位点 ${p.label || p.id} 超出折线首尾范围。`);
    }
  }

  const boundaries = getBoundaries(doc, edges);

  // Pairwise checks make crossing/coincidence explicit even if pair order is
  // represented unusually by a future caller.
  for (let i = 0; i < boundaries.length; i += 1) {
    for (let j = i + 1; j < boundaries.length; j += 1) {
      const p = boundaries[i];
      const q = boundaries[j];
      const da = q.a - p.a;
      const db = q.b - p.b;
      const label = `${p.label || p.id} 与 ${q.label || q.id}`;

      if (Math.abs(da) <= EPS || Math.abs(db) <= EPS) {
        return error('ALIGNMENT_COINCIDENT', `对位点重合：${label} 在同一边位于同一沿线位置。`);
      }
      if (da * db < -EPS) {
        return error('ALIGNMENT_CROSSING', `对位点交叉：${label} 在两条边上的先后次序相反。`);
      }
    }
  }

  // Consecutive monotonic order is equivalent to no crossings for valid pairs.
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    if (boundaries[i + 1].a <= boundaries[i].a + EPS || boundaries[i + 1].b <= boundaries[i].b + EPS) {
      return error('ALIGNMENT_CROSSING', `对位点 ${boundaries[i].label || boundaries[i].id} → ${boundaries[i + 1].label || boundaries[i + 1].id} 的次序无效。`);
    }
  }

  const located = doc.notches.map((notch) => {
    const d = getNotchDistances(doc, notch, edges, boundaries);
    if (!finiteNumber(d.a) || !finiteNumber(d.b)) {
      throw new Error('剪口距离计算失败');
    }
    return { notch, ...d };
  });

  for (const side of ['a', 'b']) {
    for (let i = 0; i < located.length; i += 1) {
      for (let j = i + 1; j < located.length; j += 1) {
        const gap = Math.abs(located[i][side] - located[j][side]);
        if (gap < NOTCH_MIN_GAP_MM - 1e-9) {
          const sideName = side.toUpperCase();
          return error(
            'NOTCH_TOO_CLOSE',
            `${sideName} 边剪口冲突：${located[i].notch.label || located[i].notch.id} 与 ${located[j].notch.label || located[j].notch.id} 沿线仅相距 ${gap.toFixed(2)} mm，不足 ${NOTCH_MIN_GAP_MM} mm。`,
          );
        }
      }
    }
  }

  return { ok: true, edges, boundaries, located };
}

export function createSampleState() {
  const polylines = {
    A: [
      { x: 0, y: 0 },
      { x: 45, y: -6 },
      { x: 90, y: 0 },
      { x: 135, y: 8 },
      { x: 180, y: 2 },
    ],
    B: [
      { x: 0, y: 72 },
      { x: 38, y: 78 },
      { x: 75, y: 72 },
      { x: 112, y: 64 },
      { x: 150, y: 70 },
    ],
  };
  return {
    version: 1,
    counters: { N: 0, P: 2, L: 0 },
    polylines,
    alignments: [
      { id: 'P1', label: 'P1', a: 45.4, b: 38.5, locked: false, kind: 'manual' },
      { id: 'P2', label: 'P2', a: 136.5, b: 113.8, locked: false, kind: 'manual' },
    ],
    notches: [],
  };
}

function nextId(state, prefix) {
  state.counters = state.counters || {};
  state.counters[prefix] = (state.counters[prefix] || 0) + 1;
  return `${prefix}${state.counters[prefix]}`;
}

function commitCandidate(candidate) {
  const validation = validateDoc(candidate);
  if (!validation.ok) {
    return { ok: false, state: null, error: validation.error };
  }
  return { ok: true, state: candidate, error: null, validation };
}

/** Add a manually clicked notch at an arc distance on one edge. */
export function addNotchAtDistance(previousState, manualSide, rawDistance) {
  const side = String(manualSide).toUpperCase();
  if (side !== 'A' && side !== 'B') {
    return { ok: false, state: previousState, error: { code: 'BAD_SIDE', message: '只能在 A 边或 B 边点剪口。' } };
  }
  const edges = compiledEdges(previousState);
  const distance = Math.max(0, Math.min(edges[side].total, Number(rawDistance)));
  if (!Number.isFinite(distance)) {
    return { ok: false, state: previousState, error: { code: 'BAD_DISTANCE', message: '剪口位置无效。' } };
  }

  const state = clone(previousState);
  const id = nextId(state, 'N');
  const mapped = mapAcross(state, side, distance, edges);
  state.notches.push({
    id,
    label: id,
    status: 'proposed',
    manualSide: side,
    manualDistance: distance,
    a: side === 'A' ? distance : mapped.distance,
    b: side === 'B' ? distance : mapped.distance,
    createdAt: new Date(0).toISOString(),
  });

  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, notchId: id, error: null };
}

/**
 * Cut the computed mate and lock the pair. The current A/B coordinates become
 * an immovable paired alignment point.
 */
export function lockNotchPair(previousState, notchId) {
  const notch = previousState.notches.find((n) => n.id === notchId);
  if (!notch) {
    return { ok: false, state: previousState, error: { code: 'NO_NOTCH', message: '找不到该剪口对。' } };
  }
  if (notch.status === 'locked') {
    return { ok: true, state: previousState, notchId, error: null };
  }

  const state = clone(previousState);
  const target = state.notches.find((n) => n.id === notchId);
  const distances = getNotchDistances(state, target);
  target.status = 'locked';
  target.a = distances.a;
  target.b = distances.b;
  target.lockedAt = new Date(0).toISOString();

  // Reuse an existing alignment pair if the notch was placed on that boundary.
  const coincident = state.alignments.find(
    (p) => Math.abs(p.a - distances.a) <= SNAP_MM && Math.abs(p.b - distances.b) <= SNAP_MM,
  );
  if (coincident) {
    // The manually cut coordinates are authoritative when the notch was
    // dropped near an existing pair; locking freezes those exact coordinates.
    coincident.a = distances.a;
    coincident.b = distances.b;
    coincident.preexisting = true;
    coincident.kindBeforeLock = coincident.kind;
    coincident.locked = true;
    coincident.kind = 'locked-notch';
    coincident.notchId = target.id;
    target.alignmentId = coincident.id;
  } else {
    const id = nextId(state, 'L');
    const alignment = {
      id,
      label: id,
      a: distances.a,
      b: distances.b,
      locked: true,
      kind: 'locked-notch',
      preexisting: false,
      notchId: target.id,
    };
    state.alignments.push(alignment);
    state.alignments.sort((p, q) => p.a - q.a);
    target.alignmentId = id;
  }

  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, notchId, error: null };
}

export function deleteNotchPair(previousState, notchId) {
  const state = clone(previousState);
  const notch = state.notches.find((n) => n.id === notchId);
  if (!notch) {
    return { ok: false, state: previousState, error: { code: 'NO_NOTCH', message: '找不到该剪口对。' } };
  }
  state.notches = state.notches.filter((n) => n.id !== notchId);
  const linkedAlignment = state.alignments.find((p) => p.id === notch.alignmentId);
  if (linkedAlignment) {
    if (linkedAlignment.preexisting) {
      linkedAlignment.locked = false;
      linkedAlignment.kind = linkedAlignment.kindBeforeLock || 'manual';
      delete linkedAlignment.notchId;
      delete linkedAlignment.kindBeforeLock;
      // Keep preexisting=true as provenance; it is harmless and allows a
      // future lock/delete cycle to restore the pair again.
    } else {
      state.alignments = state.alignments.filter((p) => p.id !== linkedAlignment.id);
    }
  }
  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, error: null };
}

/**
 * Adjust one coordinate of a paired alignment point.
 * Locked alignment points are rejected before any recalculation.
 * Proposed manual notch coordinates remain fixed; mates are recomputed.
 */
export function updateAlignment(previousState, alignmentId, patch) {
  const existing = previousState.alignments.find((p) => p.id === alignmentId);
  if (!existing) {
    return { ok: false, state: previousState, error: { code: 'NO_ALIGNMENT', message: '找不到该对位点。' } };
  }
  if (existing.locked) {
    return {
      ok: false,
      state: previousState,
      error: { code: 'ALIGNMENT_LOCKED', message: `${existing.label || existing.id} 已由锁定剪口固定，不能移动。` },
    };
  }

  const state = clone(previousState);
  const target = state.alignments.find((p) => p.id === alignmentId);
  if (Object.prototype.hasOwnProperty.call(patch, 'a')) {
    target.a = Number(patch.a);
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'b')) {
    target.b = Number(patch.b);
  }

  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, error: null };
}

export function addAlignment(previousState, rawA, rawB) {
  const a = Number(rawA);
  const b = Number(rawB);
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return { ok: false, state: previousState, error: { code: 'BAD_ALIGNMENT', message: '请输入有效的 A/B 沿线毫米数。' } };
  }
  const state = clone(previousState);
  const id = nextId(state, 'P');
  state.alignments.push({ id, label: id, a, b, locked: false, kind: 'manual' });
  state.alignments.sort((p, q) => p.a - q.a);
  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, alignmentId: id, error: null };
}

export function deleteAlignment(previousState, alignmentId) {
  const existing = previousState.alignments.find((p) => p.id === alignmentId);
  if (!existing) {
    return { ok: false, state: previousState, error: { code: 'NO_ALIGNMENT', message: '找不到该对位点。' } };
  }
  if (existing.locked) {
    return { ok: false, state: previousState, error: { code: 'ALIGNMENT_LOCKED', message: '锁定剪口生成的对位点不可删除；请先删除对应剪口对。' } };
  }
  const state = clone(previousState);
  state.alignments = state.alignments.filter((p) => p.id !== alignmentId);
  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, error: null };
}

/** Replace one polyline after parsing. Arc-distance annotations are retained. */
export function replacePolyline(previousState, side, points) {
  const upper = String(side).toUpperCase();
  if (upper !== 'A' && upper !== 'B') {
    return { ok: false, state: previousState, error: { code: 'BAD_SIDE', message: '边编号必须是 A 或 B。' } };
  }
  const state = clone(previousState);
  state.polylines[upper] = points;
  const result = commitCandidate(state);
  if (!result.ok) return { ok: false, state: previousState, error: result.error };
  return { ok: true, state: result.state, error: null };
}

export function formatMm(value) {
  if (!Number.isFinite(value)) return '—';
  return (Math.round(value * 100) / 100).toFixed(2);
}
