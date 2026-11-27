import {
  addNotch,
  applyPolylines,
  compilePolyline,
  createInvalidBandState,
  createSampleState,
  deleteNotch,
  evaluateCut,
  formatDepth,
  formatMm,
  nearestDistance,
  otherSide,
  parsePolylineText,
  pointAtDistance,
  polylineToText,
  selectNotch,
  setAllowance,
  setEntryDistance,
  setStitchSide,
  updateNotch,
} from './core.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let state = createSampleState();
let mode = 'notch';
let alertTimer = null;

const refs = {};

function $(selector) {
  return document.querySelector(selector);
}

function showAlert(message, variant = 'error') {
  const alert = refs.alert;
  alert.hidden = false;
  alert.textContent = message;
  alert.className = variant === 'success' ? 'alert success' : 'alert';
  clearTimeout(alertTimer);
  if (variant === 'success') {
    alertTimer = setTimeout(() => {
      alert.hidden = true;
      alert.textContent = '';
    }, 4000);
  }
}

function clearAlert() {
  clearTimeout(alertTimer);
  refs.alert.hidden = true;
  refs.alert.textContent = '';
  refs.alert.className = 'alert';
}

function svgElement(tag, attrs = {}, parent = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined) continue;
    if (key === 'text') {
      node.textContent = value;
    } else {
      node.setAttribute(key, String(value));
    }
  }
  if (parent) parent.appendChild(node);
  return node;
}

function syncPolylineInputs() {
  refs.polyA.value = polylineToText(state.polylines.A);
  refs.polyB.value = polylineToText(state.polylines.B);
}

function clientToSvgMm(event) {
  const svg = refs.svg;
  if (svg.createSVGPoint && svg.getScreenCTM) {
    const ctm = svg.getScreenCTM();
    if (!ctm) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const transformed = point.matrixTransform(ctm.inverse());
    return { x: transformed.x, y: transformed.y };
  }

  const rect = svg.getBoundingClientRect();
  const viewBox = svg.viewBox?.baseVal;
  if (!viewBox || rect.width === 0 || rect.height === 0) return null;
  return {
    x: viewBox.x + ((event.clientX - rect.left) / rect.width) * viewBox.width,
    y: viewBox.y + ((event.clientY - rect.top) / rect.height) * viewBox.height,
  };
}

function commit(nextState, successMessage) {
  state = nextState;
  renderAll();
  if (successMessage) showAlert(successMessage, 'success');
}

function handleOutcome(outcome, successMessage) {
  if (!outcome.ok) {
    if (outcome.state) state = outcome.state; // 留量非法等场景仍需刷新撤下的刀线
    renderAll();
    showAlert(outcome.error?.message || outcome.result?.message || '操作未生效。');
    return;
  }
  commit(outcome.state, successMessage);
}

function edgePolys() {
  return {
    A: compilePolyline(state.polylines.A),
    B: compilePolyline(state.polylines.B),
  };
}

// ---------------------------------------------------------------------------
// SVG 渲染
// ---------------------------------------------------------------------------

function polylinePath(points) {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join(' ');
}

function renderSvg() {
  const svg = refs.svg;
  svg.replaceChildren();
  svg.classList.toggle('mode-notch', mode === 'notch');
  svg.classList.toggle('mode-entry', mode === 'entry');

  const polys = edgePolys();
  const stitchSide = state.stitchSide;
  const cutSide = otherSide(stitchSide);
  const stitchPoly = polys[stitchSide];
  const cutPoly = polys[cutSide];
  const result = state.cut?.result;
  const bandInvalid = result && !result.ok && result.code === 'BAND_INVALID';

  const allPoints = [...state.polylines.A, ...state.polylines.B];
  const minX = Math.min(...allPoints.map((p) => p.x));
  const maxX = Math.max(...allPoints.map((p) => p.x));
  const minY = Math.min(...allPoints.map((p) => p.y));
  const maxY = Math.max(...allPoints.map((p) => p.y));
  const padX = Math.max(16, (maxX - minX) * 0.08);
  const padY = Math.max(18, (maxY - minY) * 0.22);
  svg.setAttribute(
    'viewBox',
    `${minX - padX} ${minY - padY} ${maxX - minX + padX * 2} ${maxY - minY + padY * 2}`,
  );
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  // 缝份带（缝线正向 + 裁边反向闭合）。
  const bandPoints = [...stitchPoly.points, ...[...cutPoly.points].reverse()];
  const bandGroup = svgElement('g', { class: 'band-layer' }, svg);
  svgElement('path', {
    class: `band-polygon ${bandInvalid ? 'invalid' : 'valid'}`,
    d: polylinePath(bandPoints) + ' Z',
  }, bandGroup);

  // 起针端/尾端对应连接边。
  const connectorLayer = svgElement('g', { class: 'connectors' }, svg);
  const s0 = stitchPoly.points[0];
  const sN = stitchPoly.points[stitchPoly.points.length - 1];
  const c0 = cutPoly.points[0];
  const cN = cutPoly.points[cutPoly.points.length - 1];
  for (const [pa, pb] of [[s0, c0], [sN, cN]]) {
    svgElement('line', { class: 'end-connector', x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y }, connectorLayer);
  }

  // 留量边界：缝线两侧偏移 allowance 的虚线（逐段绘制）。
  const allowance = Number(state.cut?.allowance);
  if (Number.isFinite(allowance) && allowance > 0) {
    const clearanceLayer = svgElement('g', { class: 'clearance-layer' }, svg);
    for (let i = 0; i < stitchPoly.points.length - 1; i += 1) {
      const a = stitchPoly.points[i];
      const b = stitchPoly.points[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const ex = (b.x - a.x) / len;
      const ey = (b.y - a.y) / len;
      for (const n of [{ x: -ey, y: ex }, { x: ey, y: -ex }]) {
        svgElement('line', {
          class: 'clearance-line',
          x1: a.x + n.x * allowance,
          y1: a.y + n.y * allowance,
          x2: b.x + n.x * allowance,
          y2: b.y + n.y * allowance,
        }, clearanceLayer);
      }
    }
  }

  // 两条折线。
  for (const side of ['A', 'B']) {
    const poly = polys[side];
    const isStitch = side === stitchSide;
    const group = svgElement('g', { class: `edge-${side.toLowerCase()}` }, svg);
    const d = polylinePath(poly.points);
    svgElement('path', { class: `edge-line ${isStitch ? 'stitch' : 'cut'}` }, group).setAttribute('d', d);

    const hit = svgElement('path', {
      class: 'edge-hit',
      d,
      'data-side': side,
      'data-role': isStitch ? 'stitch' : 'cut',
      'aria-label': isStitch ? '缝线' : '裁边',
    }, group);
    hit.addEventListener('click', (event) => handleEdgeClick(side, event));

    poly.points.forEach((p, index) => {
      svgElement('circle', { class: 'vertex', cx: p.x, cy: p.y, r: 1.1, 'data-vertex-index': index }, group);
    });

    const start = poly.points[0];
    svgElement('text', {
      class: `edge-label edge-label-${side.toLowerCase()}`,
      x: start.x + 2, y: start.y - 3.5, text: `${side} 起针`,
    }, group);
    const end = poly.points[poly.points.length - 1];
    svgElement('text', {
      class: `edge-label edge-label-${side.toLowerCase()}`,
      x: end.x + 2, y: end.y + 5.5, text: `${side} 尾端`,
    }, group);
  }

  // 缝线上的已有剪口（V 形标记）。
  const notchLayer = svgElement('g', { class: 'notch-layer' }, svg);
  for (const notch of state.notches) {
    const p = pointAtDistance(stitchPoly, notch.distance);
    const selected = state.cut?.notchId === notch.id;
    const g = svgElement('g', {
      class: `notch-mark ${selected ? 'selected' : ''}`,
      transform: `translate(${p.x} ${p.y}) rotate(${(p.angle * 180) / Math.PI + 90})`,
      'data-notch-id': notch.id,
      tabindex: '0',
      role: 'button',
      'aria-label': `剪口 ${notch.label}，距起针端 ${formatMm(notch.distance)} 毫米${selected ? '，当前选中' : ''}`,
    }, notchLayer);
    svgElement('path', { class: 'v-tick', d: 'M -3.2 -3.6 L 0 0 L 3.2 -3.6' }, g);
    const label = svgElement('text', { class: 'notch-label', x: 4.6, y: -1.4 }, g);
    label.textContent = notch.label;
    label.setAttribute('transform', `rotate(${-((p.angle * 180) / Math.PI + 90)} 4.6 -1.4)`);
    const title = svgElement('title', {}, g);
    title.textContent = `剪口 ${notch.label} · 距起针端 ${formatMm(notch.distance)} mm`;
    g.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const outcome = selectNotch(state, notch.id);
      handleOutcome(outcome, `已选中剪口 ${notch.label}，刀线按当前入剪点重算。`);
    });
  }

  // 刀线相关（失败时不画刀线）。
  const cutLayer = svgElement('g', { class: 'cut-layer' }, svg);
  if (result?.ok) {
    const { entryPoint, endPoint, notchPoint, direction } = result;

    // 下剪方向参考线（入剪点 → 剪口，细虚线）。
    svgElement('line', {
      class: 'aim-line',
      x1: entryPoint.x, y1: entryPoint.y, x2: notchPoint.x, y2: notchPoint.y,
    }, cutLayer);

    // 最大合规刀线。
    svgElement('line', {
      class: 'knife-line',
      x1: entryPoint.x, y1: entryPoint.y, x2: endPoint.x, y2: endPoint.y,
      'data-knife-line': 'true',
    }, cutLayer);

    // 终点。
    const endGroup = svgElement('g', {
      class: 'knife-endpoint',
      transform: `translate(${endPoint.x} ${endPoint.y})`,
      'data-knife-endpoint': 'true',
    }, cutLayer);
    svgElement('circle', { r: 2.4 }, endGroup);
    svgElement('text', { class: 'endpoint-label', x: 3.4, y: 1.6, text: '终' }, endGroup);

    // 入剪点。
    const entryGroup = svgElement('g', {
      class: 'entry-marker',
      transform: `translate(${entryPoint.x} ${entryPoint.y})`,
      'data-entry-marker': 'true',
    }, cutLayer);
    svgElement('rect', { x: -2.3, y: -2.3, width: 4.6, height: 4.6, rx: 0.8, transform: 'rotate(45)' }, entryGroup);
    svgElement('text', { class: 'entry-label', x: -7.5, y: 4.2, text: '入' }, entryGroup);

    // 深度标注。
    const midX = (entryPoint.x + endPoint.x) / 2;
    const midY = (entryPoint.y + endPoint.y) / 2;
    const nx = -direction.y;
    const ny = direction.x;
    svgElement('text', {
      class: 'depth-label',
      x: midX + nx * 5.5,
      y: midY + ny * 5.5 + 1.6,
      text: `剪深 ${formatDepth(result.depth)} mm`,
      'data-depth-label': 'true',
    }, cutLayer);
  } else if (Number.isFinite(state.cut?.entryDistance)) {
    // 无合规刀线时仍标出入剪点，方便定位问题。
    const cutSidePoly = polys[cutSide];
    const ep = pointAtDistance(cutSidePoly, state.cut.entryDistance);
    const entryGroup = svgElement('g', {
      class: 'entry-marker stale',
      transform: `translate(${ep.x} ${ep.y})`,
      'data-entry-marker': 'true',
    }, cutLayer);
    svgElement('rect', { x: -2.3, y: -2.3, width: 4.6, height: 4.6, rx: 0.8, transform: 'rotate(45)' }, entryGroup);
    svgElement('text', { class: 'entry-label', x: -7.5, y: 4.2, text: '入' }, entryGroup);
  }
}

function handleEdgeClick(side, event) {
  const point = clientToSvgMm(event);
  if (!point) {
    showAlert('无法把点击位置换算成毫米坐标。');
    return;
  }
  const polys = edgePolys();
  const stitchSide = state.stitchSide;
  const cutSide = otherSide(stitchSide);

  if (mode === 'entry') {
    if (side !== cutSide) {
      showAlert('入剪点只能点在裁边上（当前裁边为 ${cut} 边）。'.replace('${cut}', cutSide));
      return;
    }
    const distance = nearestDistance(polys[cutSide], point.x, point.y);
    const outcome = setEntryDistance(state, distance);
    handleOutcome(outcome, `已在裁边 ${formatMm(distance)} mm 处选取入剪点，刀线已重算。`);
    return;
  }

  // 选剪口模式：只在缝线附近选择已有剪口。
  if (side !== stitchSide) {
    showAlert('请先切换到“入剪点”模式再点裁边；当前模式用于选择缝线上的已有剪口。');
    return;
  }
  const distance = nearestDistance(polys[stitchSide], point.x, point.y);
  let nearest = null;
  let gap = Infinity;
  for (const notch of state.notches) {
    const d = Math.abs(notch.distance - distance);
    if (d < gap) {
      gap = d;
      nearest = notch;
    }
  }
  if (!nearest || gap > 6) {
    showAlert('点击位置附近没有已有剪口；可先在下方表格新增剪口，或直接点击 V 形剪口标记。');
    return;
  }
  const outcome = selectNotch(state, nearest.id);
  handleOutcome(outcome, `已选中剪口 ${nearest.label}，刀线按当前入剪点重算。`);
}

// ---------------------------------------------------------------------------
// 表格与结果面板
// ---------------------------------------------------------------------------

function renderNotchTable() {
  const tbody = refs.notchTable.querySelector('tbody');
  tbody.replaceChildren();
  const stitchPoly = edgePolys()[state.stitchSide];

  for (const notch of state.notches) {
    const tr = document.createElement('tr');
    tr.dataset.notchRow = notch.id;

    const nameTd = document.createElement('td');
    nameTd.innerHTML = `<strong>${notch.label}</strong>`;
    tr.appendChild(nameTd);

    const distTd = document.createElement('td');
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '0.1';
    input.min = '0';
    input.max = String(stitchPoly.total);
    input.value = formatMm(notch.distance);
    input.dataset.notchId = notch.id;
    input.setAttribute('aria-label', `${notch.label} 距缝线起针端距离`);
    distTd.appendChild(input);
    tr.appendChild(distTd);

    const currentTd = document.createElement('td');
    if (state.cut?.notchId === notch.id) {
      currentTd.innerHTML = '<span class="badge adjustable">当前剪口</span>';
    } else {
      currentTd.innerHTML = '<span class="hint" style="margin:0">—</span>';
    }
    tr.appendChild(currentTd);

    const actionTd = document.createElement('td');
    actionTd.className = 'row-actions';
    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'btn btn-small btn-primary';
    selectBtn.dataset.selectNotch = notch.id;
    selectBtn.textContent = '选用';
    actionTd.appendChild(selectBtn);
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-small btn-danger-ghost';
    delBtn.dataset.deleteNotch = notch.id;
    delBtn.textContent = '删除';
    actionTd.appendChild(delBtn);
    tr.appendChild(actionTd);

    tbody.appendChild(tr);
  }

  if (!state.notches.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'notch-empty';
    td.textContent = '还没有剪口；在下方新增一个距缝线起针端的弧长位置。';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function renderCutControls() {
  const select = refs.cutNotchSelect;
  select.replaceChildren();
  for (const notch of state.notches) {
    const option = document.createElement('option');
    option.value = notch.id;
    option.textContent = `${notch.label}（距起针端 ${formatMm(notch.distance)} mm）`;
    if (state.cut?.notchId === notch.id) option.selected = true;
    select.appendChild(option);
  }
  if (!state.notches.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = '（无可用剪口）';
    select.appendChild(option);
  }

  const cutSide = otherSide(state.stitchSide);
  refs.entryDistance.value = Number.isFinite(state.cut?.entryDistance)
    ? formatMm(state.cut.entryDistance)
    : '';
  refs.entryDistance.setAttribute('aria-label', `入剪点在 ${cutSide} 裁边上的弧长`);
  refs.allowance.value = state.cut?.allowance ?? '';
}

function renderCutResult() {
  const box = refs.cutResult;
  box.replaceChildren();
  const result = state.cut?.result;

  if (!result) {
    box.className = 'cut-result empty';
    box.textContent = '尚未计算：请选择剪口并在裁边上指定入剪点。';
    return;
  }

  if (!result.ok) {
    box.className = 'cut-result invalid';
    const title = document.createElement('div');
    title.className = 'cut-result-title';
    title.textContent = '刀线已撤下';
    box.appendChild(title);
    const reason = document.createElement('div');
    reason.className = 'cut-result-reason';
    reason.textContent = result.message;
    reason.dataset.failureReason = result.code;
    box.appendChild(reason);
    return;
  }

  box.className = 'cut-result valid';
  const title = document.createElement('div');
  title.className = 'cut-result-title';
  title.innerHTML = `最大可剪深度 <strong data-depth-value="${result.depth.toFixed(4)}">${formatDepth(result.depth)} mm</strong>`;
  box.appendChild(title);

  const limitText = result.limit === 'allowance'
    ? `受最小留量 ${formatMm(result.allowance)} mm 限制（刀线即将进入缝线留量区）`
    : '受缝份带边界限制（刀线即将穿出裁边围成的缝份带）';
  const rows = [
    ['限制因素', limitText],
    ['连续上界（取整前）', `${formatDepth(result.rawDepth)} mm`],
    ['实测刀线—缝线最短距离', `${formatMm(result.minStitchDistance)} mm（要求 ≥ ${formatMm(result.allowance)} mm）`],
    ['入剪点（裁边弧长）', `${formatMm(result.entryDistance)} mm`],
    ['终点坐标', `(${formatMm(result.endPoint.x)}, ${formatMm(result.endPoint.y)}) mm`],
  ];
  const dl = document.createElement('dl');
  dl.className = 'cut-facts';
  for (const [key, value] of rows) {
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.appendChild(dt);
    dl.appendChild(dd);
  }
  box.appendChild(dl);
}

function renderAll() {
  renderSvg();
  renderNotchTable();
  renderCutControls();
  renderCutResult();
}

// ---------------------------------------------------------------------------
// 事件与初始化
// ---------------------------------------------------------------------------

function initialize() {
  refs.alert = $('#alert');
  refs.svg = $('#pattern-svg');
  refs.polyA = $('#poly-a');
  refs.polyB = $('#poly-b');
  refs.notchTable = $('#notch-table');
  refs.cutNotchSelect = $('#cut-notch-select');
  refs.entryDistance = $('#entry-distance');
  refs.allowance = $('#allowance');
  refs.cutResult = $('#cut-result');

  syncPolylineInputs();
  state = evaluateAttachedSample();
  renderAll();

  document.querySelectorAll('input[name="mode"]').forEach((radio) => {
    radio.addEventListener('change', (event) => {
      mode = event.target.value;
      renderSvg();
      showAlert(mode === 'entry' ? '入剪点模式：点击裁边即以该点为入剪点，用原入剪点规则重算刀线。' : '选剪口模式：点击缝线上的 V 形标记选择当前剪口。', 'success');
    });
  });

  document.querySelectorAll('input[name="stitch-side"]').forEach((radio) => {
    radio.addEventListener('change', (event) => {
      const outcome = setStitchSide(state, event.target.value);
      if (!outcome.ok) {
        showAlert(outcome.error.message);
        return;
      }
      commit(outcome.state, `已改用 ${event.target.value} 边作缝线；裁边已更换，请重新选择入剪点。`);
    });
  });

  $('#reset-sample').addEventListener('click', () => {
    state = evaluateAttachedSample(createSampleState());
    mode = 'notch';
    const notchRadio = document.querySelector('input[name="mode"][value="notch"]');
    if (notchRadio) notchRadio.checked = true;
    const sideRadio = document.querySelector('input[name="stitch-side"][value="A"]');
    if (sideRadio) sideRadio.checked = true;
    syncPolylineInputs();
    renderAll();
    clearAlert();
  });

  $('#load-invalid-sample').addEventListener('click', () => {
    state = createInvalidBandState();
    mode = 'notch';
    const notchRadio = document.querySelector('input[name="mode"][value="notch"]');
    if (notchRadio) notchRadio.checked = true;
    const sideRadio = document.querySelector('input[name="stitch-side"][value="A"]');
    if (sideRadio) sideRadio.checked = true;
    syncPolylineInputs();
    renderAll();
    showAlert('已载入自交缝份带示例：旧刀线撤下，原因显示在剪深面板中。');
  });

  $('#apply-polylines').addEventListener('click', () => {
    const parsedA = parsePolylineText(refs.polyA.value);
    const parsedB = parsePolylineText(refs.polyB.value);
    if (!parsedA.ok || !parsedB.ok) {
      showAlert([parsedA.error, parsedB.error].filter(Boolean).join(' '));
      return;
    }
    const outcome = applyPolylines(state, parsedA.points, parsedB.points);
    handleOutcome(outcome, '折线已应用；剪口位置与入剪点按原弧长重新投影，刀线已重算。');
  });

  $('#add-notch').addEventListener('click', () => {
    const input = $('#new-notch-distance');
    const outcome = addNotch(state, input.value);
    if (!outcome.ok) {
      input.setAttribute('aria-invalid', 'true');
      showAlert(outcome.error.message);
      return;
    }
    input.removeAttribute('aria-invalid');
    input.value = '';
    commit(outcome.state, '已新增剪口；可选用该剪口并在裁边上指定入剪点。');
  });

  refs.notchTable.addEventListener('change', (event) => {
    const input = event.target.closest?.('input[data-notch-id]');
    if (!input) return;
    const outcome = updateNotch(state, input.dataset.notchId, input.value);
    if (!outcome.ok) {
      input.setAttribute('aria-invalid', 'true');
      showAlert(outcome.error.message);
      return;
    }
    input.removeAttribute('aria-invalid');
    commit(outcome.state, `剪口 ${input.dataset.notchId} 位置已更新，刀线用原入剪点重算。`);
  });

  refs.notchTable.addEventListener('click', (event) => {
    const selectBtn = event.target.closest?.('[data-select-notch]');
    if (selectBtn) {
      const outcome = selectNotch(state, selectBtn.dataset.selectNotch);
      handleOutcome(outcome, `已选用剪口 ${selectBtn.dataset.selectNotch}。`);
      return;
    }
    const delBtn = event.target.closest?.('[data-delete-notch]');
    if (delBtn) {
      const outcome = deleteNotch(state, delBtn.dataset.deleteNotch);
      handleOutcome(outcome, '剪口已删除；若它是当前剪口，旧刀线已撤下。');
    }
  });

  refs.cutNotchSelect.addEventListener('change', (event) => {
    if (!event.target.value) return;
    const outcome = selectNotch(state, event.target.value);
    handleOutcome(outcome, '当前剪口已切换，刀线按原入剪点重算。');
  });

  refs.entryDistance.addEventListener('change', (event) => {
    const outcome = setEntryDistance(state, event.target.value);
    handleOutcome(outcome, '入剪点已更新，刀线已重算。');
  });

  refs.allowance.addEventListener('change', (event) => {
    const outcome = setAllowance(state, event.target.value);
    if (!outcome.ok) {
      event.target.setAttribute('aria-invalid', 'true');
      if (outcome.state) state = outcome.state;
      renderAll();
      refs.allowance.setAttribute('aria-invalid', 'true');
      showAlert(outcome.error.message);
      return;
    }
    event.target.removeAttribute('aria-invalid');
    commit(outcome.state, '最小留量已更新，最大合规剪深已重算。');
  });

  // 测试/调试钩子：暴露与界面控件等价的语义动作。
  if (typeof window !== 'undefined') {
    window.__patternApp = {
      getState: () => state,
      setMode: (nextMode) => {
        mode = nextMode;
        renderSvg();
      },
      renderAll,
      addNotch: (distance) => {
        const outcome = addNotch(state, distance);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      updateNotch: (id, distance) => {
        const outcome = updateNotch(state, id, distance);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      deleteNotch: (id) => {
        const outcome = deleteNotch(state, id);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      selectNotch: (id) => {
        const outcome = selectNotch(state, id);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      setEntryDistance: (distance) => {
        const outcome = setEntryDistance(state, distance);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      setAllowance: (value) => {
        const outcome = setAllowance(state, value);
        if (outcome.state) state = outcome.state;
        renderAll();
        return outcome;
      },
      setStitchSide: (side) => {
        const outcome = setStitchSide(state, side);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      applyPolylines: (pointsA, pointsB) => {
        const outcome = applyPolylines(state, pointsA, pointsB);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      clickCutAtMm: (x, y) => {
        const cutSide = otherSide(state.stitchSide);
        const poly = edgePolys()[cutSide];
        const distance = nearestDistance(poly, x, y);
        const outcome = setEntryDistance(state, distance);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      clickStitchAtMm: (x, y) => {
        const poly = edgePolys()[state.stitchSide];
        const distance = nearestDistance(poly, x, y);
        let nearest = null;
        let gap = Infinity;
        for (const notch of state.notches) {
          const d = Math.abs(notch.distance - distance);
          if (d < gap) {
            gap = d;
            nearest = notch;
          }
        }
        if (!nearest || gap > 6) return { ok: false, error: { code: 'NO_NEARBY_NOTCH', message: '附近没有剪口。' } };
        const outcome = selectNotch(state, nearest.id);
        if (outcome.ok) state = outcome.state;
        renderAll();
        return outcome;
      },
      loadInvalidSample: () => {
        state = createInvalidBandState();
        renderAll();
        return state;
      },
      resetSample: () => {
        state = evaluateAttachedSample(createSampleState());
        renderAll();
        return state;
      },
    };
  }
}

function evaluateAttachedSample(sample = createSampleState()) {
  return { ...sample, cut: { ...sample.cut, result: evaluateCut(sample) } };
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
}

export { initialize };
