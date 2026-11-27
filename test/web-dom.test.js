import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pointAtDistance, compilePolyline, otherSide } from '../public/core.js';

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

test('初始化即渲染缝份带、凹折裁边与示例刀线', () => {
  const state = app.getState();
  assert.equal(state.stitchSide, 'A');
  assert.equal(state.notches.length, 2);

  const band = document.querySelector('path.band-polygon');
  assert.ok(band, '应画出缝份带多边形');
  assert.ok(band.getAttribute('d').includes('Z'));

  const knife = document.querySelector('[data-knife-line]');
  assert.ok(knife, '合规时应画出刀线');
  const endpoint = document.querySelector('[data-knife-endpoint]');
  assert.ok(endpoint, '应画出刀线终点');
  const depthLabel = document.querySelector('[data-depth-label]');
  assert.match(depthLabel.textContent, /剪深 \d+\.\d mm/);

  const resultBox = document.querySelector('#cut-result');
  assert.match(resultBox.textContent, /最大可剪深度/);
  assert.match(resultBox.textContent, /限制因素/);
});

test('真实 SVG 点击裁边选取入剪点并重算刀线', () => {
  const state = app.getState();
  const cutSide = otherSide(state.stitchSide);
  const cutPoly = compilePolyline(state.polylines[cutSide]);
  const target = pointAtDistance(cutPoly, 30);

  app.setMode('entry');
  const path = document.querySelector(`path.edge-hit[data-role="cut"]`);
  const event = new window.MouseEvent('click', {
    bubbles: true,
    cancelable: true,
    clientX: target.x,
    clientY: target.y,
  });
  path.dispatchEvent(event);

  const next = app.getState();
  assert.ok(Math.abs(next.cut.entryDistance - 30) < 1e-6, `入剪弧长应为 30，实际 ${next.cut.entryDistance}`);
  assert.equal(next.cut.result.ok, true, next.cut.result.message);
  assert.ok(document.querySelector('[data-entry-marker]'), '应画出入剪点标记');
  app.setMode('notch');
});

test('改对位（移动剪口）后用原入剪点重算，剪深变化', () => {
  app.resetSample();
  const before = app.getState().cut.result;
  assert.equal(before.ok, true);
  const entryBefore = app.getState().cut.entryDistance;

  const outcome = app.updateNotch('V1', 40);
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result.ok, true, outcome.result.message);
  assert.ok(Math.abs(app.getState().cut.entryDistance - entryBefore) < 1e-9, '入剪点必须保持不变');
  assert.notEqual(outcome.result.depth, before.depth, '剪深应随剪口位置变化');

  // 表格输入框同步为新弧长。
  const input = document.querySelector('input[data-notch-id="V1"]');
  assert.ok(input);
  assert.ok(Math.abs(Number(input.value) - 40) < 0.01);
});

test('切换当前剪口触发重算', () => {
  app.resetSample();
  const outcome = app.selectNotch('V2');
  assert.equal(outcome.ok, true);
  const state = app.getState();
  assert.equal(state.cut.notchId, 'V2');
  const select = document.querySelector('#cut-notch-select');
  assert.equal(select.value, 'V2');
});

test('留量非法时撤下刀线、标红输入并给出原因', () => {
  app.resetSample();
  const input = document.querySelector('#allowance');
  input.value = '0';
  input.dispatchEvent(new window.Event('change', { bubbles: true }));

  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(document.querySelector('[data-knife-line]'), null, '非法留量时不应有刀线');
  const resultBox = document.querySelector('#cut-result');
  assert.match(resultBox.textContent, /刀线已撤下/);
  assert.match(resultBox.textContent, /大于 0/);
  const alertBox = document.querySelector('#alert');
  assert.equal(alertBox.hidden, false);
  assert.match(alertBox.textContent, /大于 0/);

  // 恢复合法值后刀线重新出现。
  input.removeAttribute('aria-invalid');
  const restored = app.setAllowance(3);
  assert.equal(restored.result.ok, true);
  assert.ok(document.querySelector('[data-knife-line]'));
});

test('自交缝份带示例：撤线并在结果面板说明 BAND_INVALID 原因', () => {
  app.loadInvalidSample();
  const state = app.getState();
  assert.equal(state.cut.result.ok, false);
  assert.equal(state.cut.result.code, 'BAND_INVALID');
  assert.equal(document.querySelector('[data-knife-line]'), null);
  assert.equal(document.querySelector('path.band-polygon').classList.contains('invalid'), true);
  const reason = document.querySelector('.cut-result-reason');
  assert.ok(reason);
  assert.equal(reason.dataset.failureReason, 'BAND_INVALID');
  assert.match(reason.textContent, /自交/);
});

test('删除当前剪口后报剪口失效并撤线', () => {
  app.resetSample();
  const outcome = app.deleteNotch('V1');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.result.ok, false);
  assert.equal(outcome.result.code, 'NOTCH_MISSING');
  assert.equal(document.querySelector('[data-knife-line]'), null);
  assert.match(document.querySelector('#cut-result').textContent, /剪口已失效/);
});

test('换缝线（换裁边）后要求重选入剪点，切回时恢复原入剪点', () => {
  app.resetSample();
  const originalEntry = app.getState().cut.entryDistance;

  const toB = app.setStitchSide('B');
  assert.equal(toB.state.cut.entryDistance, null);
  assert.equal(toB.result.code, 'ENTRY_MISSING');
  assert.equal(document.querySelector('[data-knife-line]'), null);

  const backToA = app.setStitchSide('A');
  assert.ok(Math.abs(backToA.state.cut.entryDistance - originalEntry) < 1e-9);
  assert.equal(backToA.result.ok, true);
  assert.ok(document.querySelector('[data-knife-line]'));
});

test('新增剪口获得不冲突的新 ID，并可选用参与计算', () => {
  app.resetSample();
  const outcome = app.addNotch(33);
  assert.equal(outcome.ok, true);
  const ids = app.getState().notches.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, '剪口 ID 不得重复');
  const newId = ids.at(-1);
  assert.notEqual(newId, 'V1');
  assert.notEqual(newId, 'V2');
  const selected = app.selectNotch(newId);
  assert.equal(selected.result.ok, true, selected.result.message);
});

test('应用新折线文本后按原入剪弧长重算', () => {
  app.resetSample();
  const state = app.getState();
  const polyA = document.querySelector('#poly-a');
  const polyB = document.querySelector('#poly-b');
  polyA.value = state.polylines.A.map((p) => `${p.x}, ${p.y}`).join('\n');
  // 把裁边整体下移 4 mm，凹折形状保留。
  polyB.value = state.polylines.B.map((p) => `${p.x}, ${p.y + 4}`).join('\n');
  document.querySelector('#apply-polylines').click();

  const next = app.getState();
  assert.equal(next.cut.result.ok, true, next.cut.result.message);
  assert.ok(Math.abs(next.cut.entryDistance - state.cut.entryDistance) < 1e-9, '入剪弧长保持');
  assert.ok(document.querySelector('[data-knife-line]'));
});
