// 定位口剪深计算领域逻辑（无 DOM 依赖）。
// 所有坐标与长度均为同一坐标系下的毫米值。

export const EPS = 1e-7;
export const GRID_MM = 0.1; // 合规剪深必须是 0.1 mm 的正整数倍
const GEOM_EPS = 1e-7;
const BAND_EPS = 1e-6;
const R_EPS = 1e-7;
const VERIFY_STEPS = 32;

export function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// ---------------------------------------------------------------------------
// 折线录入与弧长表
// ---------------------------------------------------------------------------

/**
 * 把文本解析为 `x,y` 点，支持换行、分号以及一行多组坐标。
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
  return Math.abs(value - Math.round(value)) < 1e-9
    ? String(Math.round(value))
    : Number(value).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

/** 折线累计弧长表。 */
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
    [doc.stitchSide]: compilePolyline(doc.polylines[doc.stitchSide]),
    [otherSide(doc.stitchSide)]: compilePolyline(doc.polylines[otherSide(doc.stitchSide)]),
  };
}

export function otherSide(side) {
  return String(side).toUpperCase() === 'A' ? 'B' : 'A';
}

/** 弧长位置上的坐标、切线与段索引。 */
export function pointAtDistance(poly, distance) {
  const d = Math.max(0, Math.min(poly.total, distance));
  if (d <= EPS) {
    const p0 = poly.points[0];
    const p1 = poly.points[1];
    return {
      x: p0.x, y: p0.y,
      angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
      segmentIndex: 0, ratio: 0, distance: 0,
    };
  }
  if (d >= poly.total - EPS) {
    const n = poly.points.length;
    const p0 = poly.points[n - 2];
    const p1 = poly.points[n - 1];
    return {
      x: p1.x, y: p1.y,
      angle: Math.atan2(p1.y - p0.y, p1.x - p0.x),
      segmentIndex: poly.segmentLengths.length - 1, ratio: 1, distance: poly.total,
    };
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

/** 点到折线的最近投影弧长。 */
export function nearestDistance(poly, x, y) {
  let best = { distance: 0, metric: Infinity };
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
      best = { metric, distance: poly.cumulative[i] + t * poly.segmentLengths[i] };
    }
  }
  return best.distance;
}

export function formatMm(value) {
  if (!Number.isFinite(value)) return '—';
  return (Math.round(value * 100) / 100).toFixed(2);
}

export function formatDepth(value) {
  if (!Number.isFinite(value)) return '—';
  return (Math.round(value * 10) / 10).toFixed(1);
}

// ---------------------------------------------------------------------------
// 基础几何
// ---------------------------------------------------------------------------

function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
function cross(ax, ay, bx, by) { return ax * by - ay * bx; }

export function pointSegmentDistance(p, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared;
  t = Math.max(0, Math.min(1, t));
  const px = a.x + dx * t;
  const py = a.y + dy * t;
  return Math.hypot(p.x - px, p.y - py);
}

export function minDistanceToPolyline(p, points) {
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i += 1) {
    best = Math.min(best, pointSegmentDistance(p, points[i], points[i + 1]));
  }
  return best;
}

function onSegment(p, a, b, tolerance = BAND_EPS) {
  return pointSegmentDistance(p, a, b) <= tolerance;
}

/** 两线段是否相交（含端点接触与共线重叠）。 */
export function segmentsIntersect(a, b, c, d) {
  const o1 = cross(b.x - a.x, b.y - a.y, c.x - a.x, c.y - a.y);
  const o2 = cross(b.x - a.x, b.y - a.y, d.x - a.x, d.y - a.y);
  const o3 = cross(d.x - c.x, d.y - c.y, a.x - c.x, a.y - c.y);
  const o4 = cross(d.x - c.x, d.y - c.y, b.x - c.x, b.y - c.y);

  if (((o1 > EPS && o2 < -EPS) || (o1 < -EPS && o2 > EPS))
    && ((o3 > EPS && o4 < -EPS) || (o3 < -EPS && o4 > EPS))) {
    return true;
  }
  if (Math.abs(o1) <= EPS && onSegment(c, a, b)) return true;
  if (Math.abs(o2) <= EPS && onSegment(d, a, b)) return true;
  if (Math.abs(o3) <= EPS && onSegment(a, c, d)) return true;
  if (Math.abs(o4) <= EPS && onSegment(b, c, d)) return true;
  return false;
}

/**
 * 缝份带多边形：缝线自起针端向尾端，再接裁边自尾端折回起针端。
 * 首尾连接边在闭合多边形中隐式存在。
 */
export function buildBandPolygon(stitchPoints, cutPoints) {
  return [...stitchPoints, ...[...cutPoints].reverse()];
}

/** 简单多边形自交/自触检查（含首尾闭合边）。 */
export function polygonSelfIntersects(polygon) {
  const n = polygon.length;
  const edges = [];
  for (let i = 0; i < n; i += 1) {
    edges.push([polygon[i], polygon[(i + 1) % n]]);
  }
  for (let i = 0; i < edges.length; i += 1) {
    for (let j = i + 1; j < edges.length; j += 1) {
      const adjacent =
        j === i + 1
        || (i === 0 && j === edges.length - 1)
        || edges[i][1] === edges[j][0] && j === i + 1;
      // 相邻边共享端点是正常的；其余任何接触（含共线重叠）都算自交。
      if (adjacent) continue;
      if (segmentsIntersect(edges[i][0], edges[i][1], edges[j][0], edges[j][1])) {
        return true;
      }
    }
  }
  return false;
}

/** 点相对简单多边形的位置：inside / outside / boundary。 */
export function pointInPolygon(p, polygon) {
  const n = polygon.length;
  for (let i = 0; i < n; i += 1) {
    if (onSegment(p, polygon[i], polygon[(i + 1) % n])) return 'boundary';
  }
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    const intersects = (a.y > p.y) !== (b.y > p.y)
      && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x;
    if (intersects) inside = !inside;
  }
  return inside ? 'inside' : 'outside';
}

/** 线段（不含起点邻域）是否与多边形任何边真正交叉。 */
function segmentCrossesPolygon(origin, end, polygon) {
  const n = polygon.length;
  for (let i = 0; i < n; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % n];
    const hit = raySegmentHit(origin, sub(end, origin), a, b);
    if (hit && hit.t > GEOM_EPS && hit.t < 1 - GEOM_EPS) return true;
  }
  return false;
}

/** 射线 O+t·d 与线段 a→b 的交点参数（t 为射线参数，u 为线段参数）。 */
function raySegmentHit(origin, dir, a, b) {
  const v1 = sub(origin, a);
  const v2 = sub(b, a);
  const denom = cross(dir.x, dir.y, v2.x, v2.y);
  if (Math.abs(denom) < GEOM_EPS) return null;
  const t = cross(v2.x, v2.y, v1.x, v1.y) / denom;
  const u = cross(dir.x, dir.y, v1.x, v1.y) / denom;
  if (u < -GEOM_EPS || u > 1 + GEOM_EPS) return null;
  return { t: Math.max(0, t), u };
}

/** 射线第一次穿出闭合多边形的参数 t；起点在多边形边界上时忽略 t≈0 的交点。 */
export function rayBandExit(origin, dir, polygon) {
  let hit = Infinity;
  const n = polygon.length;
  for (let i = 0; i < n; i += 1) {
    const r = raySegmentHit(origin, dir, polygon[i], polygon[(i + 1) % n]);
    if (r && r.t > GEOM_EPS) hit = Math.min(hit, r.t);
  }
  return hit;
}

/** 射线与圆（圆心 c，半径 r）的全部非负参数交点（含 t≈0 的相切/起点在圆上）。 */
function rayCircleHits(origin, dir, c, radius) {
  const ox = origin.x - c.x;
  const oy = origin.y - c.y;
  const b = ox * dir.x + oy * dir.y;
  const cc = ox * ox + oy * oy - radius * radius;
  const discriminant = b * b - cc;
  if (discriminant < -GEOM_EPS) return [];
  const root = Math.sqrt(Math.max(0, discriminant));
  return [-b - root, -b + root]
    .filter((t) => t >= -GEOM_EPS)
    .map((t) => Math.max(0, t));
}

/**
 * 射线进入缝线 r-邻域（各段胶囊体并集）边界的最小正参数。
 * 胶囊体 = 线段两侧距离 r 的平行线 + 端点半径 r 的圆。
 */
export function rayCapsuleEntry(origin, dir, stitchPoints, radius) {
  // 原点已在缝线 r-邻域内：进入参数就是 0。
  if (minDistanceToPolyline(origin, stitchPoints) <= radius + R_EPS) {
    return 0;
  }

  let hit = Infinity;

  for (let i = 0; i < stitchPoints.length - 1; i += 1) {
    const a = stitchPoints[i];
    const b = stitchPoints[i + 1];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    const ex = (b.x - a.x) / length;
    const ey = (b.y - a.y) / length;
    const normals = [
      { x: -ey, y: ex },
      { x: ey, y: -ex },
    ];

    for (const n of normals) {
      // O + t·d = a + s·n + u·e，s = ±radius，u ∈ [0, length]
      const rhsX = a.x + n.x * radius - origin.x;
      const rhsY = a.y + n.y * radius - origin.y;
      const det = -dir.x * ey + ex * dir.y;
      if (Math.abs(det) < GEOM_EPS) continue;
      const t = (-rhsX * ey + ex * rhsY) / det;
      const u = (dir.x * rhsY - dir.y * rhsX) / det;
      if (u >= -GEOM_EPS && u <= length + GEOM_EPS && t >= -GEOM_EPS) {
        hit = Math.min(hit, Math.max(0, t));
      }
    }
  }

  for (const c of stitchPoints) {
    for (const t of rayCircleHits(origin, dir, c, radius)) {
      // t≈0 表示起点已在圆上（含相切），同样意味着已经进入邻域。
      hit = Math.min(hit, t);
    }
  }

  return hit;
}

/** 两线段间最短距离（相交返回 0）。 */
export function segmentSegmentDistance(a, b, c, d) {
  if (segmentsIntersect(a, b, c, d)) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
}

function knifeStitchDistance(origin, end, stitchPoints) {
  let best = Infinity;
  for (let i = 0; i < stitchPoints.length - 1; i += 1) {
    best = Math.min(best, segmentSegmentDistance(origin, end, stitchPoints[i], stitchPoints[i + 1]));
  }
  return best;
}

// ---------------------------------------------------------------------------
// 文档与示例
// ---------------------------------------------------------------------------

export function createSampleState() {
  // 裁边 B 在 x=60 处有一个深 18 mm 的凹折（V 形内凹），用于演示凹折裁边。
  const polylines = {
    A: [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 120, y: 0 },
      { x: 180, y: 0 },
    ],
    B: [
      { x: 0, y: 30 },
      { x: 40, y: 30 },
      { x: 60, y: 12 },
      { x: 80, y: 30 },
      { x: 140, y: 30 },
      { x: 180, y: 30 },
    ],
  };
  return {
    version: 2,
    counters: { notch: 2 },
    polylines,
    stitchSide: 'A',
    notches: [
      { id: 'V1', label: 'V1', distance: 60 },
      { id: 'V2', label: 'V2', distance: 100 },
    ],
    cut: {
      notchId: 'V1',
      entryDistance: 62.53, // 沿裁边的弧长；凹折 V 尖 (60,12) 正好位于约 62.53 mm
      allowance: 3,
      result: null,
    },
  };
}

/** 自交缝份带示例：裁边反复跨过缝线，围成的多边形自交。 */
export function createInvalidBandState() {
  const polylines = {
    A: [
      { x: 0, y: 0 },
      { x: 120, y: 0 },
    ],
    B: [
      { x: 0, y: 14 },
      { x: 30, y: -12 },
      { x: 60, y: 14 },
      { x: 90, y: -12 },
      { x: 120, y: 14 },
    ],
  };
  const state = {
    version: 2,
    counters: { notch: 1 },
    polylines,    stitchSide: 'A',
    notches: [{ id: 'V1', label: 'V1', distance: 45 }],
    cut: {
      notchId: 'V1',
      entryDistance: 40,
      allowance: 2,
      result: null,
    },
  };
  return evaluateAndAttach(state);
}

function nextId(state, prefix) {
  state.counters = state.counters || {};
  state.counters.notch = (state.counters.notch || 0) + 1;
  return `${prefix}${state.counters.notch}`;
}

function failure(code, message) {
  return { ok: false, code, message };
}

// ---------------------------------------------------------------------------
// 剪深计算
// ---------------------------------------------------------------------------

/**
 * 按当前文档计算刀线。返回 { ok: true, ... } 或 { ok: false, code, message }。
 * 失败即表示旧刀线必须撤下，并附带原因说明。
 */
export function evaluateCut(doc) {
  const stitchSide = String(doc.stitchSide || 'A').toUpperCase();
  const cutSide = otherSide(stitchSide);
  const stitchPoints = doc.polylines?.[stitchSide];
  const cutPoints = doc.polylines?.[cutSide];

  let stitch;
  let cut;
  try {
    stitch = compilePolyline(stitchPoints);
    cut = compilePolyline(cutPoints);
  } catch {
    return failure('BAD_POLYLINE', '折线点数不足或存在零长度线段，无法构造缝份带。');
  }

  // 1. 缝份带有效性。
  const s0 = stitchPoints[0];
  const sN = stitchPoints[stitchPoints.length - 1];
  const c0 = cutPoints[0];
  const cN = cutPoints[cutPoints.length - 1];
  if (Math.hypot(s0.x - c0.x, s0.y - c0.y) <= EPS
    || Math.hypot(sN.x - cN.x, sN.y - cN.y) <= EPS) {
    return failure('BAND_INVALID', '缝份带无效：缝线与裁边的对应端点重合，围不出缝份带，已撤下旧刀线。');
  }
  const polygon = buildBandPolygon(stitchPoints, cutPoints);
  if (polygonSelfIntersects(polygon)) {
    return failure('BAND_INVALID', '缝份带无效：缝线与裁边对应端点围成的多边形存在自交/自触，已撤下旧刀线。');
  }

  // 2. 所选剪口有效性。
  const notch = (doc.notches || []).find((n) => n.id === doc.cut?.notchId);
  if (!notch || !finiteNumber(notch.distance) || notch.distance < -EPS || notch.distance > stitch.total + EPS) {
    return failure('NOTCH_MISSING', '所选剪口已失效（不存在或超出缝线首尾范围），已撤下旧刀线。');
  }
  const notchPoint = pointAtDistance(stitch, Math.max(0, Math.min(stitch.total, notch.distance)));

  // 3. 入剪点有效性。
  const entryDistance = doc.cut?.entryDistance;
  if (!finiteNumber(entryDistance) || entryDistance < -EPS || entryDistance > cut.total + EPS) {
    return failure('ENTRY_MISSING', '尚未在裁边上选取入剪点：请切换到“入剪点”模式后点击裁边，或直接填写裁边弧长。');
  }
  const entry = pointAtDistance(cut, Math.max(0, Math.min(cut.total, entryDistance)));
  const entryPoint = { x: entry.x, y: entry.y };
  if (pointInPolygon(entryPoint, polygon) === 'outside') {
    return failure('ENTRY_OUTSIDE', '入剪点落在缝份带之外，已撤下旧刀线；请重新在裁边上选取入剪点。');
  }

  // 4. 留量有效性。
  const allowance = Number(doc.cut?.allowance);
  if (!finiteNumber(allowance) || allowance <= 0) {
    return failure('BAD_ALLOWANCE', '最小留量必须是大于 0 的毫米数。');
  }

  // 5. 下剪方向：从入剪点朝所选剪口。
  const dirVector = sub(notchPoint, entryPoint);
  const dirLength = Math.hypot(dirVector.x, dirVector.y);
  if (dirLength <= EPS) {
    return failure('RAY_DEGENERATE', '入剪点与所选剪口位置重合，无法确定下剪方向，已撤下旧刀线。');
  }
  const dir = { x: dirVector.x / dirLength, y: dirVector.y / dirLength };

  // 6. 入剪点本身就侵入留量区。
  const entryStitchDistance = minDistanceToPolyline(entryPoint, stitchPoints);
  if (entryStitchDistance < allowance - R_EPS) {
    return failure(
      'ENTRY_TOO_CLOSE',
      `无合规剪深：入剪点距缝线仅 ${formatMm(entryStitchDistance)} mm，小于最小留量 ${formatMm(allowance)} mm。`,
    );
  }

  // 7. 两个连续上界：穿出缝份带 / 进入缝线 r-邻域。
  const bandExit = rayBandExit(entryPoint, dir, polygon);
  const capsuleEntry = rayCapsuleEntry(entryPoint, dir, stitchPoints, allowance);
  if (!Number.isFinite(bandExit) && !Number.isFinite(capsuleEntry)) {
    return failure('NO_COMPLIANT_DEPTH', '刀线在该方向上找不到缝份带或留量边界，无合规剪深，已撤下旧刀线。');
  }
  const rawDepth = Math.min(bandExit, capsuleEntry);
  // 两个上界数值接近时视为留量约束（取整复核会兜底），避免标签抖动。
  const limit = capsuleEntry < bandExit - GEOM_EPS ? 'allowance' : 'band';

  // 8. 取 0.1 mm 的正整数倍，并对取整后的整段刀线做严格复核。
  let steps = Math.floor(rawDepth / GRID_MM + 1e-9);
  const endAt = (depth) => ({ x: entryPoint.x + dir.x * depth, y: entryPoint.y + dir.y * depth });

  const compliant = (depth) => {
    if (depth <= 0) return false;
    const end = endAt(depth);
    if (pointInPolygon(end, polygon) !== 'inside') return false;
    for (let k = 1; k <= VERIFY_STEPS; k += 1) {
      const t = (k / VERIFY_STEPS) * depth;
      const p = { x: entryPoint.x + dir.x * t, y: entryPoint.y + dir.y * t };
      if (pointInPolygon(p, polygon) === 'outside') return false;
    }
    if (segmentCrossesPolygon(entryPoint, end, polygon)) return false;
    const minStitch = knifeStitchDistance(entryPoint, end, stitchPoints);
    if (minStitch < allowance - R_EPS) return false;
    return true;
  };

  while (steps > 0 && !compliant(steps * GRID_MM)) {
    steps -= 1;
  }
  if (steps <= 0) {
    return failure(
      'NO_COMPLIANT_DEPTH',
      `无合规剪深：连续上界仅 ${formatDepth(rawDepth)} mm，0.1 mm 步长下刀线即穿出缝份带或侵入留量区，已撤下旧刀线。`,
    );
  }

  const depth = steps * GRID_MM;
  const endPoint = endAt(depth);
  const minStitchDistance = knifeStitchDistance(entryPoint, endPoint, stitchPoints);

  return {
    ok: true,
    depth,
    rawDepth,
    limit,
    entryPoint,
    endPoint,
    direction: dir,
    notchPoint: { x: notchPoint.x, y: notchPoint.y },
    entryDistance: entry.distance,
    notchDistance: notch.distance,
    minStitchDistance,
    allowance,
    bandExit,
    capsuleEntry,
  };
}

/** 计算并把结果挂到 state.cut.result 上，返回新文档。 */
export function evaluateAndAttach(state) {
  const next = clone(state);
  next.cut = next.cut || { notchId: null, entryDistance: null, allowance: 3, result: null };
  next.cut.result = evaluateCut(next);
  return next;
}

// ---------------------------------------------------------------------------
// 状态变更（每个事务后都用当前入剪点重算）
// ---------------------------------------------------------------------------

function withRecompute(candidate) {
  const result = evaluateCut(candidate);
  candidate.cut = candidate.cut || { notchId: null, entryDistance: null, allowance: 3, result: null };
  candidate.cut.result = result;
  return { ok: true, state: candidate, result, error: null };
}

/** 替换两条折线（解析在调用处完成）。缝线/裁边身份不变，入剪点沿用原弧长重算。 */
export function applyPolylines(previousState, pointsA, pointsB) {
  const state = clone(previousState);
  state.polylines = { A: pointsA, B: pointsB };
  return withRecompute(state);
}

/** 选择哪一边作缝线；换边即换裁边。保留原弧长，但新裁边上需重新确认入剪点。 */
export function setStitchSide(previousState, side) {
  const upper = String(side).toUpperCase();
  if (upper !== 'A' && upper !== 'B') {
    return { ok: false, state: previousState, error: { code: 'BAD_SIDE', message: '缝线只能选 A 边或 B 边。' } };
  }
  if (upper === previousState.stitchSide) {
    return { ok: true, state: previousState, result: previousState.cut?.result ?? null };
  }
  const state = clone(previousState);
  state.stitchSide = upper;
  // 入剪点属于裁边：每个缝线身份各自记住自己的入剪弧长，
  // 换裁边后该身份下没有入剪点，必须重选；切回原缝线时恢复原值。
  state.cut.entryBySide = state.cut.entryBySide || {};
  state.cut.entryBySide[previousState.stitchSide] = state.cut.entryDistance ?? null;
  state.cut.entryDistance = state.cut.entryBySide[upper] ?? null;
  state.cut.result = evaluateCut(state);
  return { ok: true, state, result: state.cut.result };
}

export function addNotch(previousState, rawDistance) {
  const state = clone(previousState);
  const stitch = compilePolyline(state.polylines[state.stitchSide]);
  const distance = Number(rawDistance);
  if (!finiteNumber(distance)) {
    return { ok: false, state: previousState, error: { code: 'BAD_DISTANCE', message: '剪口位置必须是数字。' } };
  }
  const clamped = Math.max(0, Math.min(stitch.total, distance));
  const id = nextId(state, 'V');
  state.notches.push({ id, label: id, distance: clamped });
  return withRecompute(state);
}

export function updateNotch(previousState, notchId, rawDistance) {
  const state = clone(previousState);
  const notch = state.notches.find((n) => n.id === notchId);
  if (!notch) {
    return { ok: false, state: previousState, error: { code: 'NO_NOTCH', message: '找不到该剪口。' } };
  }
  const distance = Number(rawDistance);
  if (!finiteNumber(distance)) {
    return { ok: false, state: previousState, error: { code: 'BAD_DISTANCE', message: '剪口位置必须是数字。' } };
  }
  const stitch = compilePolyline(state.polylines[state.stitchSide]);
  notch.distance = Math.max(0, Math.min(stitch.total, distance));
  return withRecompute(state);
}

export function deleteNotch(previousState, notchId) {
  const state = clone(previousState);
  if (!state.notches.some((n) => n.id === notchId)) {
    return { ok: false, state: previousState, error: { code: 'NO_NOTCH', message: '找不到该剪口。' } };
  }
  state.notches = state.notches.filter((n) => n.id !== notchId);
  if (state.cut.notchId === notchId) {
    // 所选剪口失效：不静默改选其他剪口，明确报 NOTCH_MISSING 并撤下旧刀线。
    state.cut.notchId = null;
  }
  return withRecompute(state);
}

export function selectNotch(previousState, notchId) {
  const state = clone(previousState);
  if (!state.notches.some((n) => n.id === notchId)) {
    return { ok: false, state: previousState, error: { code: 'NO_NOTCH', message: '找不到该剪口。' } };
  }
  state.cut.notchId = notchId;
  return withRecompute(state);
}

/** 指定入剪点（裁边弧长，毫米）。 */
export function setEntryDistance(previousState, rawDistance) {
  const state = clone(previousState);
  const cutSide = otherSide(state.stitchSide);
  const cut = compilePolyline(state.polylines[cutSide]);
  const distance = Number(rawDistance);
  if (!finiteNumber(distance)) {
    return { ok: false, state: previousState, error: { code: 'BAD_DISTANCE', message: '入剪位置必须是数字。' } };
  }
  state.cut.entryDistance = Math.max(0, Math.min(cut.total, distance));
  state.cut.entryBySide = state.cut.entryBySide || {};
  state.cut.entryBySide[state.stitchSide] = state.cut.entryDistance;
  return withRecompute(state);
}

export function setAllowance(previousState, rawValue) {
  const value = Number(rawValue);
  if (!finiteNumber(value) || value <= 0) {
    // 留量非法：保留输入值用于标红，同时撤下刀线并说明原因。
    const state = clone(previousState);
    state.cut.allowance = rawValue === '' || rawValue === null ? rawValue : value;
    state.cut.result = evaluateCut(state);
    return { ok: false, state, error: { code: 'BAD_ALLOWANCE', message: '最小留量必须是大于 0 的毫米数。' } };
  }
  const state = clone(previousState);
  state.cut.allowance = value;
  return withRecompute(state);
}
