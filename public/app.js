import {
  addAlignment,
  addNotchAtDistance,
  clone,
  createSampleState,
  deleteAlignment,
  deleteNotchPair,
  formatMm,
  getAllNotchDistances,
  getBoundaries,
  compiledEdges,
  nearestDistance,
  parsePolylineText,
  pointAtDistance,
  polylineToText,
  lockNotchPair,
  updateAlignment,
  validateDoc,
} from './core.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
let state = createSampleState();
let mode = 'notch';
let dragState = null;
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
    }, 3500);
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

  // Fallback for lightweight test DOMs / unusual embeddings.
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

function handleEdgeClick(side, event) {
  if (mode !== 'notch') return;
  const point = clientToSvgMm(event);
  if (!point) {
    showAlert('无法把点击位置换算成毫米坐标。');
    return;
  }
  const edges = compiledEdges(state);
  const distance = nearestDistance(edges[side], point.x, point.y);
  const result = addNotchAtDistance(state, side, distance);
  if (!result.ok) {
    showAlert(result.error.message);
    return;
  }
  commit(result.state, `已在 ${side} 边 ${formatMm(distance)} mm 处点下剪口，对边距离已按弧段比例算出。`);
}

function startAlignmentDrag(event, alignment, side) {
  if (mode !== 'align') return;
  event.preventDefault();
  event.stopPropagation();

  if (alignment.locked) {
    showAlert(`${alignment.label} 已由锁定剪口固定，不能移动。`);
    return;
  }

  dragState = { id: alignment.id, side: side.toLowerCase(), pointerId: event.pointerId };
  refs.svg.classList.add('dragging');

  const onMove = (moveEvent) => {
    if (!dragState || dragState.id !== alignment.id) return;
    const point = clientToSvgMm(moveEvent);
    if (!point) return;
    const edges = compiledEdges(state);
    const distance = nearestDistance(edges[side], point.x, point.y);
    dragState.distance = distance;

    const handle = refs.svg.querySelector(`[data-drag-id="${alignment.id}"][data-drag-side="${side}"]`);
    const located = pointAtDistance(edges[side], distance);
    handle?.setAttribute('transform', `translate(${located.x} ${located.y})`);
    handle?.classList.add('dragging');
  };

  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    refs.svg.classList.remove('dragging');
    if (!dragState || dragState.distance === undefined) {
      renderSvg();
      dragState = null;
      return;
    }
    const distance = dragState.distance;
    dragState = null;
    const result = updateAlignment(state, alignment.id, { [side.toLowerCase()]: distance });
    if (!result.ok) {
      renderSvg();
      showAlert(result.error.message);
      return;
    }
    commit(result.state, `对位点 ${alignment.label} 的 ${side} 距离已调整为 ${formatMm(distance)} mm；手工剪口原位保留，未锁定对边已重算。`);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

function renderSvg() {
  const svg = refs.svg;
  svg.replaceChildren();
  svg.classList.toggle('mode-notch', mode === 'notch');
  svg.classList.toggle('mode-align', mode === 'align');

  const edges = compiledEdges(state);
  const boundaries = getBoundaries(state, edges);
  const allPoints = [...state.polylines.A, ...state.polylines.B];
  const minX = Math.min(...allPoints.map((p) => p.x));
  const maxX = Math.max(...allPoints.map((p) => p.x));
  const minY = Math.min(...allPoints.map((p) => p.y));
  const maxY = Math.max(...allPoints.map((p) => p.y));
  const padX = Math.max(14, (maxX - minX) * 0.08);
  const padY = Math.max(16, (maxY - minY) * 0.16);
  svg.setAttribute(
    'viewBox',
    `${minX - padX} ${minY - padY} ${maxX - minX + padX * 2} ${maxY - minY + padY * 2}`,
  );
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

  // Pair connector lines.
  const connectorLayer = svgElement('g', { class: 'connectors' }, svg);
  for (const alignment of state.alignments) {
    const pa = pointAtDistance(edges.A, alignment.a);
    const pb = pointAtDistance(edges.B, alignment.b);
    svgElement('line', {
      class: 'pair-connector',
      x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y,
      'data-alignment-connector': alignment.id,
    }, connectorLayer);
  }

  for (const located of getAllNotchDistances(state)) {
    const pa = pointAtDistance(edges.A, located.distances.a);
    const pb = pointAtDistance(edges.B, located.distances.b);
    svgElement('line', {
      class: 'notch-connector',
      x1: pa.x, y1: pa.y, x2: pb.x, y2: pb.y,
      'data-notch-connector': located.notch.id,
    }, connectorLayer);
  }

  // Edges and vertices.
  for (const side of ['A', 'B']) {
    const poly = edges[side];
    const group = svgElement('g', { class: `edge-${side.toLowerCase()}` }, svg);
    const d = poly.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(3)} ${p.y.toFixed(3)}`).join(' ');
    svgElement('path', { class: 'edge-line', d }, group);
    const hit = svgElement('path', {
      class: 'edge-hit',
      d,
      'data-side': side,
      'aria-label': `${side} 边点击添加剪口`,
    }, group);
    hit.addEventListener('click', (event) => handleEdgeClick(side, event));

    poly.points.forEach((p, index) => {
      svgElement('circle', { class: 'vertex', cx: p.x, cy: p.y, r: 1.15, 'data-vertex-index': index }, group);
    });

    const start = poly.points[0];
    svgElement('circle', { class: 'start-marker', cx: start.x, cy: start.y, r: 2.1 }, group);
    svgElement('text', {
      class: `edge-label edge-label-${side.toLowerCase()}`, x: start.x + 3, y: start.y - 4,
      text: `${side} 起针`,
    }, group);
    const end = poly.points[poly.points.length - 1];
    svgElement('text', {
      class: `edge-label edge-label-${side.toLowerCase()}`, x: end.x + 3, y: end.y + 4,
      text: `${side} 尾端`,
    }, group);
  }

  // Start/end fixed markers.
  for (const boundary of [boundaries[0], boundaries[boundaries.length - 1]]) {
    for (const side of ['A', 'B']) {
      const p = pointAtDistance(edges[side], boundary[side.toLowerCase()]);
      const g = svgElement('g', {
        class: `alignment-handle fixed ${boundary.id}`,
        transform: `translate(${p.x} ${p.y})`,
        'data-fixed-id': boundary.id,
        'data-drag-side': side,
      }, svg);
      svgElement('circle', { r: 2.5 }, g);
      svgElement('text', { y: 0.1, text: boundary.id === 'start' ? '起' : '尾' }, g);
      const title = svgElement('title', {}, g);
      title.textContent = `${boundary.label}（固定）`;
    }
  }

  // Interior alignment handles.
  for (const alignment of state.alignments) {
    for (const side of ['A', 'B']) {
      const distance = side === 'A' ? alignment.a : alignment.b;
      const p = pointAtDistance(edges[side], distance);
      const g = svgElement('g', {
        class: `alignment-handle ${alignment.locked ? 'locked' : ''}`,
        transform: `translate(${p.x} ${p.y})`,
        'data-alignment-id': alignment.id,
        'data-drag-id': alignment.id,
        'data-drag-side': side,
        tabindex: alignment.locked ? '-1' : '0',
        role: 'button',
        'aria-label': `${alignment.label} ${side} 距离 ${formatMm(distance)} 毫米${alignment.locked ? '，已锁定' : '，可拖动'}`,
      }, svg);

      if (alignment.locked) {
        svgElement('rect', { x: -3.2, y: -3.2, width: 6.4, height: 6.4, rx: 1.1 }, g);
        svgElement('text', { y: 0.15, text: '固' }, g);
        g.addEventListener('pointerdown', (event) => startAlignmentDrag(event, alignment, side));
      } else {
        svgElement('circle', { r: 3.45 }, g);
        const label = alignment.label?.replace(/^P/, '') || alignment.id;
        svgElement('text', { y: 0.1, text: label }, g);
        g.addEventListener('pointerdown', (event) => startAlignmentDrag(event, alignment, side));
      }
      const title = svgElement('title', {}, g);
      title.textContent = `${alignment.label} · ${side}=${formatMm(distance)} mm${alignment.locked ? ' · 锁定不可移动' : ''}`;
    }
  }

  // Notch marks.
  for (const { notch, distances } of getAllNotchDistances(state)) {
    for (const side of ['A', 'B']) {
      const distance = side === 'A' ? distances.a : distances.b;
      const p = pointAtDistance(edges[side], distance);
      const isManual = notch.manualSide === side;
      let markClass = notch.status === 'locked' ? 'locked' : isManual ? 'manual' : 'proposed';
      const g = svgElement('g', {
        class: `notch-mark ${markClass}`,
        transform: `translate(${p.x} ${p.y}) rotate(${(p.angle * 180) / Math.PI + 90})`,
        'data-notch-id': notch.id,
        'data-notch-side': side,
      }, svg);
      svgElement('line', { class: 'tick', x1: 0, y1: -3.2, x2: 0, y2: 3.2 }, g);
      // Counter-rotate label/circle? Circle unaffected; text would rotate. Put text in unrotated overlay group instead.
      const labelNumber = notch.label?.replace(/^N/, '') || notch.id;
      svgElement('circle', { cx: 4.2, cy: 0, r: 2.55 }, g);
      const text = svgElement('text', { x: 4.2, y: 0.1 }, g);
      text.textContent = labelNumber;
      text.setAttribute('transform', `rotate(${-((p.angle * 180) / Math.PI + 90)} 4.2 0)`);
      const title = svgElement('title', {}, g);
      title.textContent = `${notch.label} · ${side} · ${formatMm(distance)} mm · ${notch.status === 'locked' ? '已锁定' : isManual ? '手工点下' : '按比例重算'}`;

      if (notch.status === 'proposed' && !isManual) {
        const hit = svgElement('circle', {
          class: 'lock-hit',
          cx: 4.2, cy: 0, r: 5.2, fill: 'transparent',
          'data-lock-notch': notch.id,
        }, g);
        hit.addEventListener('click', (event) => {
          event.preventDefault();
          event.stopPropagation();
          const result = lockNotchPair(state, notch.id);
          if (!result.ok) {
            showAlert(result.error.message);
            return;
          }
          commit(result.state, `${notch.label} 对边剪口已剪下并锁定；两点已成为不可移动对位点。`);
        });
      }
    }
  }
}

function renderAlignmentTable() {
  const tbody = refs.alignmentTable.querySelector('tbody');
  tbody.replaceChildren();
  const edges = compiledEdges(state);
  const rows = [
    { id: 'start', label: '起针端', a: 0, b: 0, fixed: true, locked: true },
    ...state.alignments,
    { id: 'end', label: '尾端', a: edges.A.total, b: edges.B.total, fixed: true, locked: true },
  ];

  for (const row of rows) {
    const tr = document.createElement('tr');
    tr.dataset.alignmentRow = row.id;

    const nameTd = document.createElement('td');
    nameTd.innerHTML = `<strong>${row.label || row.id}</strong>`;
    if (row.kind === 'locked-notch') {
      const small = document.createElement('div');
      small.className = 'hint';
      small.style.margin = '2px 0 0';
      small.textContent = '锁定剪口生成';
      nameTd.appendChild(small);
    }
    tr.appendChild(nameTd);

    for (const side of ['a', 'b']) {
      const td = document.createElement('td');
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '0.1';
      input.min = '0';
      input.value = formatMm(row[side]);
      input.dataset.alignmentId = row.id;
      input.dataset.side = side;
      input.setAttribute('aria-label', `${row.label || row.id} ${side.toUpperCase()} 距离`);
      if (row.fixed || row.locked) input.disabled = true;
      td.appendChild(input);
      tr.appendChild(td);
    }

    const statusTd = document.createElement('td');
    if (row.fixed) {
      statusTd.innerHTML = '<span class="badge fixed">首尾固定</span>';
    } else if (row.locked) {
      statusTd.innerHTML = '<span class="badge locked">锁定不可移动</span>';
    } else {
      statusTd.innerHTML = '<span class="badge adjustable">可调</span>';
    }
    tr.appendChild(statusTd);

    const actionTd = document.createElement('td');
    actionTd.className = 'row-actions';
    if (!row.fixed && !row.locked) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'btn btn-small btn-danger-ghost';
      del.dataset.deleteAlignment = row.id;
      del.textContent = '删除';
      actionTd.appendChild(del);
    } else if (row.locked && !row.fixed) {
      actionTd.innerHTML = '<span class="hint" style="margin:0">由剪口锁定</span>';
    } else {
      actionTd.textContent = '—';
    }
    tr.appendChild(actionTd);
    tbody.appendChild(tr);
  }
}

function renderNotchList() {
  const container = refs.notchList;
  container.replaceChildren();
  const located = getAllNotchDistances(state);
  if (!located.length) {
    const empty = document.createElement('div');
    empty.className = 'notch-empty';
    empty.textContent = '还没有剪口。保持“点剪口”模式，在上方图形的 A 或 B 折线上点击。';
    container.appendChild(empty);
    return;
  }

  for (const { notch, distances } of located) {
    const card = document.createElement('article');
    card.className = `notch-card ${notch.status === 'locked' ? 'locked' : ''}`;
    card.dataset.notchCard = notch.id;

    const title = document.createElement('div');
    title.className = 'notch-title-row';
    title.innerHTML = `
      <strong>${notch.label}</strong>
      <span class="badge ${notch.status === 'locked' ? 'locked' : 'proposed'}">
        ${notch.status === 'locked' ? '已两边剪好并锁定' : '等待剪下对边'}
      </span>`;
    card.appendChild(title);

    const grid = document.createElement('div');
    grid.className = 'notch-distances';
    for (const side of ['A', 'B']) {
      const pill = document.createElement('div');
      pill.className = `distance-pill ${side.toLowerCase()}`;
      const value = side === 'A' ? distances.a : distances.b;
      const role = notch.status === 'locked'
        ? '锁定原值'
        : notch.manualSide === side
          ? '手工点下，不随对位点移动'
          : '按弧段比例重算';
      pill.innerHTML = `<strong>${side}</strong>：${formatMm(value)} mm<br><span class="hint" style="margin:0">${role}</span>`;
      grid.appendChild(pill);
    }
    card.appendChild(grid);

    const actions = document.createElement('div');
    actions.className = 'row-actions';
    if (notch.status === 'proposed') {
      const lock = document.createElement('button');
      lock.type = 'button';
      lock.className = 'btn btn-small btn-lock';
      lock.dataset.lockNotch = notch.id;
      lock.textContent = '剪下对边并锁定';
      actions.appendChild(lock);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-small btn-danger-ghost';
    del.dataset.deleteNotch = notch.id;
    del.textContent = '删除剪口对';
    actions.appendChild(del);
    card.appendChild(actions);
    container.appendChild(card);
  }
}

function renderDimensionTable() {
  const tbody = refs.dimensionTable.querySelector('tbody');
  tbody.replaceChildren();
  const located = getAllNotchDistances(state);

  for (const { notch, distances } of located) {
    for (const side of ['A', 'B']) {
      const tr = document.createElement('tr');
      tr.dataset.dimensionRow = `${notch.id}-${side}`;
      const value = side === 'A' ? distances.a : distances.b;
      const isManual = notch.manualSide === side;

      const nameTd = document.createElement('td');
      nameTd.textContent = `${notch.label}-${side}`;
      nameTd.dataset.cell = 'name';
      tr.appendChild(nameTd);

      const sideTd = document.createElement('td');
      sideTd.innerHTML = `<span class="badge ${side === 'A' ? 'adjustable' : 'manual'}">${side}</span>`;
      tr.appendChild(sideTd);

      const distTd = document.createElement('td');
      distTd.className = 'distance-value';
      distTd.dataset.distance = value.toFixed(6);
      distTd.textContent = formatMm(value);
      tr.appendChild(distTd);

      const statusTd = document.createElement('td');
      if (notch.status === 'locked') {
        statusTd.innerHTML = '<span class="badge locked">已锁定 / 固定对位点</span>';
      } else if (isManual) {
        statusTd.innerHTML = '<span class="badge manual">手工位置不变</span>';
      } else {
        statusTd.innerHTML = '<span class="badge proposed">对边比例建议</span>';
      }
      tr.appendChild(statusTd);
      tbody.appendChild(tr);
    }
  }

  if (!located.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 4;
    td.className = 'notch-empty';
    td.textContent = '暂无剪口尺寸';
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

function renderAll() {
  renderSvg();
  renderAlignmentTable();
  renderNotchList();
  renderDimensionTable();
}

function initialize() {
  refs.alert = $('#alert');
  refs.svg = $('#pattern-svg');
  refs.polyA = $('#poly-a');
  refs.polyB = $('#poly-b');
  refs.alignmentTable = $('#alignment-table');
  refs.notchList = $('#notch-list');
  refs.dimensionTable = $('#dimension-table');

  syncPolylineInputs();

  document.querySelectorAll('input[name="mode"]').forEach((radio) => {
    radio.addEventListener('change', (event) => {
      mode = event.target.value;
      renderSvg();
      showAlert(mode === 'align' ? '已切换到拖动对位点模式；圆形可调位点可拖动，带锁位点不可移动。' : '已切换到点剪口模式。', 'success');
    });
  });

  $('#reset-sample').addEventListener('click', () => {
    state = createSampleState();
    mode = 'notch';
    const notchRadio = document.querySelector('input[name="mode"][value="notch"]');
    if (notchRadio) notchRadio.checked = true;
    syncPolylineInputs();
    renderAll();
    clearAlert();
  });

  $('#apply-polylines').addEventListener('click', () => {
    const parsedA = parsePolylineText(refs.polyA.value);
    const parsedB = parsePolylineText(refs.polyB.value);
    if (!parsedA.ok || !parsedB.ok) {
      showAlert([parsedA.error, parsedB.error].filter(Boolean).join(' '));
      return;
    }
    const candidate = clone(state);
    candidate.polylines.A = parsedA.points;
    candidate.polylines.B = parsedB.points;
    const validation = validateDoc(candidate);
    if (!validation.ok) {
      showAlert(validation.error.message);
      return;
    }
    state = candidate;
    syncPolylineInputs();
    renderAll();
    showAlert('两条毫米折线已应用，剪口与尺寸按新折线弧长重算。', 'success');
  });

  $('#add-align').addEventListener('click', () => {
    const aInput = $('#new-align-a');
    const bInput = $('#new-align-b');
    const result = addAlignment(state, aInput.value, bInput.value);
    if (!result.ok) {
      showAlert(result.error.message);
      return;
    }
    aInput.value = '';
    bInput.value = '';
    commit(result.state, '已成对新增对位点并完成交叉/重合检查。');
  });

  refs.alignmentTable.addEventListener('change', (event) => {
    const input = event.target.closest?.('input[data-alignment-id]');
    if (!input) return;
    input.removeAttribute('aria-invalid');
    const { alignmentId, side } = input.dataset;
    const result = updateAlignment(state, alignmentId, { [side]: input.value });
    if (!result.ok) {
      input.setAttribute('aria-invalid', 'true');
      showAlert(result.error.message);
      return;
    }
    commit(result.state, `对位点 ${alignmentId} 的 ${side.toUpperCase()} 距离已更新；手工剪口原位保留，未锁定对边已重算。`);
  });

  refs.alignmentTable.addEventListener('click', (event) => {
    const button = event.target.closest?.('[data-delete-alignment]');
    if (!button) return;
    const result = deleteAlignment(state, button.dataset.deleteAlignment);
    if (!result.ok) {
      showAlert(result.error.message);
      return;
    }
    commit(result.state, '可调对位点已删除。');
  });

  refs.notchList.addEventListener('click', (event) => {
    const lockButton = event.target.closest?.('[data-lock-notch]');
    if (lockButton) {
      const result = lockNotchPair(state, lockButton.dataset.lockNotch);
      if (!result.ok) {
        showAlert(result.error.message);
        return;
      }
      commit(result.state, '剪口对已锁定，原 A/B 位置已成为不可移动对位点。');
      return;
    }
    const deleteButton = event.target.closest?.('[data-delete-notch]');
    if (deleteButton) {
      const result = deleteNotchPair(state, deleteButton.dataset.deleteNotch);
      if (!result.ok) {
        showAlert(result.error.message);
        return;
      }
      commit(result.state, '剪口对及其锁定对位点已删除。');
    }
  });

  renderAll();

  // Small test/debug hook. Read-only state plus semantic actions allow DOM
  // integration tests to exercise the same commit functions as controls.
  if (typeof window !== 'undefined') {
    window.__patternApp = {
      getState: () => state,
      setMode: (nextMode) => {
        mode = nextMode;
        renderSvg();
      },
      renderAll,
      clickEdgeAtMm: (side, x, y) => {
        const edges = compiledEdges(state);
        const distance = nearestDistance(edges[side], x, y);
        const result = addNotchAtDistance(state, side, distance);
        if (result.ok) {
          state = result.state;
          renderAll();
        }
        return result;
      },
      lockNotch: (id) => {
        const result = lockNotchPair(state, id);
        if (result.ok) {
          state = result.state;
          renderAll();
        }
        return result;
      },
      updateAlignment: (id, patch) => {
        const result = updateAlignment(state, id, patch);
        if (result.ok) {
          state = result.state;
          renderAll();
        }
        return result;
      },
    };
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
}

export { initialize };
