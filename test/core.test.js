import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addNotch,
  applyPolylines,
  buildBandPolygon,
  compilePolyline,
  createInvalidBandState,
  createSampleState,
  deleteNotch,
  evaluateCut,
  formatDepth,
  minDistanceToPolyline,
  nearestDistance,
  otherSide,
  parsePolylineText,
  pointAtDistance,
  pointInPolygon,
  polygonSelfIntersects,
  rayCapsuleEntry,
  segmentSegmentDistance,
  selectNotch,
  setAllowance,
  setEntryDistance,
  setStitchSide,
  updateNotch,
} from '../public/core.js';

function sampleCut() {
  return evaluateCut(createSampleState());
}

function isGridDepth(value) {
  if (!(value > 0)) return false;
  const tenths = value * 10;
  return Math.abs(tenths - Math.round(tenths)) < 1e-9;
}

test('示例文档：凹折裁边上的定位口得到正的 0.1 mm 整数倍剪深', () => {
  const r = sampleCut();
  assert.equal(r.ok, true, r.message);
  assert.ok(r.depth > 0);
  assert.ok(isGridDepth(r.depth), `剪深 ${r.depth} 不是 0.1 mm 的正整数倍`);
  assert.equal(formatDepth(r.depth), r.depth.toFixed(1));
  assert.ok(r.depth <= r.rawDepth + 1e-9, '取整后剪深不得超过连续上界');
});

test('整段刀线除入剪点外都在缝份带内部，且距缝线不小于留量', () => {
  const doc = createSampleState();
  const r = evaluateCut(doc);
  assert.equal(r.ok, true);
  const polygon = buildBandPolygon(doc.polylines.A, doc.polylines.B);
  assert.equal(pointInPolygon(r.entryPoint, polygon), 'boundary', '入剪点应在裁边（带边界）上');

  for (let i = 1; i <= 200; i += 1) {
    const t = (i / 200) * r.depth;
    const p = { x: r.entryPoint.x + r.direction.x * t, y: r.entryPoint.y + r.direction.y * t };
    assert.equal(pointInPolygon(p, polygon), 'inside', `刀线参数 ${t.toFixed(3)} 处跑到缝份带外`);
    const d = minDistanceToPolyline(p, doc.polylines.A);
    assert.ok(d >= r.allowance - 1e-7, `刀线参数 ${t.toFixed(3)} 处距缝线 ${d} 小于留量 ${r.allowance}`);
  }
  assert.ok(r.minStitchDistance >= r.allowance - 1e-7);
});

test('刀线从入剪点指向所选剪口', () => {
  const doc = createSampleState();
  const r = evaluateCut(doc);
  const stitch = compilePolyline(doc.polylines.A);
  const notch = pointAtDistance(stitch, 60);
  const aimX = notch.x - r.entryPoint.x;
  const aimY = notch.y - r.entryPoint.y;
  const aimLength = Math.hypot(aimX, aimY);
  assert.ok(Math.abs(r.direction.x - aimX / aimLength) < 1e-9);
  assert.ok(Math.abs(r.direction.y - aimY / aimLength) < 1e-9);
});

test('留量收紧时由缝线留量区限制，放宽时由缝份带边界限制', () => {
  const doc = createSampleState();
  const tight = setAllowance(doc, 6).result;
  assert.equal(tight.ok, true, tight.message);
  assert.equal(tight.limit, 'allowance');
  assert.ok(tight.minStitchDistance >= 6 - 1e-7);

  // 凹折几何下 0.5 mm 留量仍可能先触留量区；极小留量才由缝份带边界收口。
  const loose = setAllowance(doc, 0.1).result;
  assert.equal(loose.ok, true, loose.message);
  const polygon = buildBandPolygon(doc.polylines.A, doc.polylines.B);
  assert.equal(pointInPolygon(loose.endPoint, polygon), 'inside', '终点须严格在带内');
  if (loose.limit === 'band') {
    assert.ok(loose.bandExit <= loose.capsuleEntry + 1e-9);
  } else {
    assert.ok(loose.capsuleEntry <= loose.bandExit + 1e-9);
  }
});

test('凹折裁边下射线先撞带边界时由缝份带限制', () => {
  // 入剪点在凹折右段、朝缝线左侧剪口下剪：先撞 V 形凹折的右坡（带边界），
  // 此时离缝线留量区还很远。
  const doc = {
    version: 2,
    counters: { notch: 0 },
    polylines: {
      A: [{ x: 0, y: 0 }, { x: 120, y: 0 }],
      B: [
        { x: 0, y: 30 }, { x: 40, y: 30 }, { x: 60, y: 12 },
        { x: 80, y: 30 }, { x: 120, y: 30 },
      ],
    },
    stitchSide: 'A',
    notches: [{ id: 'V1', label: 'V1', distance: 20 }],
    cut: { notchId: 'V1', entryDistance: 100, allowance: 2, result: null },
  };
  const r = evaluateCut(doc);
  assert.equal(r.ok, true, r.message);
  assert.equal(r.limit, 'band');
  assert.ok(r.bandExit < r.capsuleEntry - 1e-9, `${r.bandExit} 应小于 ${r.capsuleEntry}`);
  const polygon = buildBandPolygon(doc.polylines.A, doc.polylines.B);
  assert.equal(pointInPolygon(r.endPoint, polygon), 'inside');
  assert.ok(r.minStitchDistance >= r.allowance - 1e-7);
});

test('缝线或剪口位置变动时用原入剪点重算，剪深随之变化', () => {
  const doc = createSampleState();
  const before = evaluateCut(doc);
  const moved = updateNotch(doc, 'V1', 40);
  assert.equal(moved.ok, true);
  assert.equal(moved.result.ok, true, moved.result.message);
  assert.ok(Math.abs(moved.result.entryDistance - doc.cut.entryDistance) < 1e-9, '入剪点弧长保持不变');
  assert.notEqual(moved.result.depth, before.depth);
  assert.ok(isGridDepth(moved.result.depth));
});

test('入剪点改变触发重算；换裁边（缝线换边）后必须重选入剪点', () => {
  const doc = createSampleState();
  const moved = setEntryDistance(doc, 30);
  assert.equal(moved.result.ok, true, moved.result.message);
  assert.ok(Math.abs(moved.result.entryDistance - 30) < 1e-9);

  const switched = setStitchSide(doc, 'B');
  assert.equal(switched.ok, true);
  assert.equal(switched.state.cut.entryDistance, null);
  assert.equal(switched.result.ok, false);
  assert.equal(switched.result.code, 'ENTRY_MISSING');

  const back = setStitchSide(switched.state, 'A');
  assert.equal(back.state.cut.entryDistance, doc.cut.entryDistance, '切回原缝线后原入剪点恢复');
});

test('缝份带自交时撤下刀线并说明原因', () => {
  const r = evaluateCut(createInvalidBandState());
  assert.equal(r.ok, false);
  assert.equal(r.code, 'BAND_INVALID');
  assert.match(r.message, /自交/);
});

test('polygonSelfIntersects 识别交叉，放过正常简单多边形', () => {
  const simple = buildBandPolygon(
    [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    [{ x: 0, y: 5 }, { x: 10, y: 5 }],
  );
  assert.equal(polygonSelfIntersects(simple), false);
  const crossed = buildBandPolygon(
    [{ x: 0, y: 0 }, { x: 10, y: 0 }],
    [{ x: 0, y: 4 }, { x: 5, y: -4 }, { x: 10, y: 4 }],
  );
  assert.equal(polygonSelfIntersects(crossed), true);
});

test('所选剪口失效（删除/越界/缺失）时撤下刀线', () => {
  const doc = createSampleState();
  const deleted = deleteNotch(doc, 'V1');
  assert.equal(deleted.ok, true);
  assert.equal(deleted.result.ok, false);
  assert.equal(deleted.result.code, 'NOTCH_MISSING');

  const broken = JSON.parse(JSON.stringify(doc));
  broken.cut.notchId = 'GHOST';
  assert.equal(evaluateCut(broken).code, 'NOTCH_MISSING');

  const outOfRange = JSON.parse(JSON.stringify(doc));
  outOfRange.notches[0].distance = 9999;
  assert.equal(evaluateCut(outOfRange).code, 'NOTCH_MISSING');
});

test('留量必须大于零，非法时撤下旧刀线', () => {
  const doc = createSampleState();
  for (const value of [0, -1, NaN]) {
    const r = setAllowance(doc, value);
    assert.equal(r.ok, false);
    assert.equal(r.state.cut.result.code, 'BAD_ALLOWANCE');
  }
});

test('无合规剪深场景：留量大于入剪点到缝线距离时拒绝并撤线', () => {
  const doc = createSampleState();
  const entryToStitch = minDistanceToPolyline(
    pointAtDistance(compilePolyline(doc.polylines.B), doc.cut.entryDistance),
    doc.polylines.A,
  );
  const outcome = setAllowance(doc, entryToStitch + 1);
  // 事务已提交（输入值保留），但几何结果必须失败并撤下刀线。
  assert.equal(outcome.result.ok, false);
  assert.ok(['ENTRY_TOO_CLOSE', 'NO_COMPLIANT_DEPTH'].includes(outcome.result.code));
  assert.match(outcome.result.message, /留量|合规剪深/);
});

test('入剪点缺失或在带外时拒绝计算', () => {
  const doc = createSampleState();
  const noEntry = JSON.parse(JSON.stringify(doc));
  noEntry.cut.entryDistance = null;
  assert.equal(evaluateCut(noEntry).code, 'ENTRY_MISSING');

  const outside = JSON.parse(JSON.stringify(doc));
  outside.cut.entryDistance = -5;
  assert.equal(evaluateCut(outside).code, 'ENTRY_MISSING');
});

test('新增/选用剪口都会基于当前入剪点给出结果', () => {
  const doc = createSampleState();
  const added = addNotch(doc, 25);
  assert.equal(added.ok, true);
  assert.equal(added.state.notches.at(-1).distance, 25);
  const newId = added.state.notches.at(-1).id;
  // 新增剪口不会自动顶替当前剪口，显式选用后才参与刀线计算。
  const selectedOnNew = selectNotch(added.state, newId);
  assert.equal(selectedOnNew.ok, true);
  assert.equal(selectedOnNew.result.ok, true, selectedOnNew.result.message);
  assert.equal(selectedOnNew.result.notchDistance, 25);
  assert.equal(selectedOnNew.state.cut.notchId, newId);
});

test('应用新折线后按原入剪点弧长重新投影并重算', () => {
  const doc = createSampleState();
  const pointsA = [
    { x: 0, y: 0 }, { x: 60, y: 0 }, { x: 120, y: 0 }, { x: 180, y: 0 },
  ];
  const pointsB = [
    { x: 0, y: 26 }, { x: 40, y: 26 }, { x: 60, y: 10 },
    { x: 80, y: 26 }, { x: 140, y: 26 }, { x: 180, y: 26 },
  ];
  const outcome = applyPolylines(doc, pointsA, pointsB);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result.ok, true, outcome.result.message);
  assert.ok(Math.abs(outcome.result.entryDistance - doc.cut.entryDistance) < 1e-9);
});

test('胶囊体射线求交：给出进入缝线 r-邻域的正参数', () => {
  const stitch = [{ x: 0, y: 0 }, { x: 100, y: 0 }];
  const origin = { x: 20, y: 10 };
  const t = rayCapsuleEntry(origin, { x: 0, y: -1 }, stitch, 3);
  assert.ok(Math.abs(t - 7) < 1e-9, `应在 t=7 处进入，实际 ${t}`);
  // 原点距缝线 2 mm、已在 r=3 邻域内：进入参数为 0。
  assert.equal(rayCapsuleEntry({ x: 20, y: 2 }, { x: 0, y: -1 }, stitch, 3), 0);
  // 射线背离邻域时无交点（Infinity）。
  assert.equal(rayCapsuleEntry({ x: 20, y: 10 }, { x: 0, y: 1 }, stitch, 3), Infinity);
});

test('段间距与点投影工具', () => {
  assert.equal(segmentSegmentDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 3, y: 4 }, { x: 7, y: 4 }), 4);
  assert.equal(segmentSegmentDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: -2, y: 1 }, { x: 2, y: -1 }), 0);
  const poly = compilePolyline([{ x: 0, y: 0 }, { x: 30, y: 40 }, { x: 60, y: 40 }]);
  assert.equal(poly.total, 80);
  assert.equal(nearestDistance(poly, 35, 55), 55);
  assert.equal(otherSide('A'), 'B');
  assert.equal(otherSide('b'), 'A');
});

test('折线文本解析与基本校验', () => {
  const parsed = parsePolylineText('0, 0\n40,-5\n80 ,0');
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.points[1], { x: 40, y: -5 });
  assert.equal(parsePolylineText('0,0\n1').ok, false);
  assert.equal(parsePolylineText('0,0\n0,0').ok, false, '重合点应被拒绝');
});
