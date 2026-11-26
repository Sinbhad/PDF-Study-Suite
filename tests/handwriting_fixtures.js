/**
 * Handwriting fixtures (Node): raster, segmenter, worker core (mock engine), client (fake Worker),
 * ink detection, recognised-text-to-lines, and an end-to-end run on a synthetic ink PDF (tests/hw_e2e.js).
 * Run: node tests/handwriting_fixtures.js
 */
const path = require('path');
const S = require('./hw_synth.js');
const src = (...p) => require(path.join(__dirname, '..', 'src', ...p));

let failed = 0;
let passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}
const { raster, segmenter } = S;
const inside = (outer, box) => box.x >= outer.x - 1 && box.y >= outer.y - 1 && box.x + box.w <= outer.x + outer.w + 1 && box.y + box.h <= outer.y + outer.h + 1;

function rasterTests() {
  const g = raster.toGray(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255]), 3, 1);
  check('toGray: length, white, black, red in between', g.length === 3 && g[0] === 255 && g[1] === 0 && g[2] > 40 && g[2] < 110, String(Array.from(g)));
  const bi = new Uint8Array(1000).fill(220).fill(30, 0, 200);
  const t = raster.otsu(bi);
  check('otsu separates 30 / 220', t >= 30 && t < 220, `t=${t}`);
  check('otsu on a flat image does not throw', Number.isFinite(raster.otsu(new Uint8Array(50).fill(200))));
  const img = S.bitmap(100, 60);
  S.rect(img, 10, 10, 30, 10);
  const b = S.binarised(img);
  check('binarise: ink = 1 and not inverted', b.inverted === false && b.data[15 * 100 + 20] === 1 && b.data[0] === 0 && b.data.reduce((a, v) => a + v, 0) === 300);
  const d = S.binarised(S.invert(S.copy(img)));
  check('binarise: dark paper sets inverted', d.inverted === true);
  check('binarise: dark paper gives the same ink mask', d.data.every((v, i) => v === b.data[i]));
  const grid = { data: Uint8Array.from({ length: 100 }, (_, i) => i), w: 10, h: 10 };
  let c = raster.crop(grid.data, 10, 10, { x: 2, y: 3, w: 3, h: 2 }, 1);
  check('crop: size with padding', c.w === 5 && c.h === 4 && c.data.length === 20);
  check('crop: content', c.data[0] === 21 && c.data[c.w + 1] === 32, String(Array.from(c.data)));
  c = raster.crop(grid.data, 10, 10, { x: 0, y: 0, w: 3, h: 3 }, 2);
  check('crop: clamped at top-left', c.w === 5 && c.h === 5 && c.data[0] === 0);
  c = raster.crop(grid.data, 10, 10, { x: 8, y: 8, w: 2, h: 2 }, 3);
  check('crop: clamped at bottom-right', c.w === 5 && c.h === 5 && c.data[c.data.length - 1] === 99);
  c = raster.crop(grid.data, 10, 10, { x: 4, y: 4, w: 2, h: 2 });
  check('crop: no pad argument', c.w === 2 && c.h === 2);
}

function segmenterTests() {
  const img = S.bitmap(600, 400);
  const rows = [45, 125, 205, 285].map((y) => S.wordRow(img, 50, y, 24, 4));
  const lines = segmenter.segmentPage(S.binarised(img));
  check('segment: 4 rows -> 4 lines', lines.length === 4, `got ${lines.length}`);
  check('segment: top-to-bottom order', lines.every((l, i) => l.index === i && (i === 0 || l.box.y > lines[i - 1].box.y)));
  check('segment: boxes contain the drawn rows', lines.length === 4 && lines.every((l, i) => inside(l.box, rows[i]) && inside(rows[i], l.box)), JSON.stringify(lines.map((l) => l.box)));
  const ruled = S.copy(img);
  S.ruledPaper(ruled, 40);
  check('segment: ruled paper lines are not lines', segmenter.segmentPage(S.binarised(ruled)).length === 4);
  const speck = S.copy(img);
  S.rect(speck, 500, 350, 2, 2);
  S.rect(speck, 300, 10, 1, 1);
  check('segment: specks ignored', segmenter.segmentPage(S.binarised(speck)).length === 4);
  const gap = S.bitmap(600, 100);
  S.wordRow(gap, 20, 30, 20, 2);
  S.wordRow(gap, 400, 30, 20, 2);
  const g = segmenter.segmentPage(S.binarised(gap));
  check('segment: wide gap -> one line, two regions left to right', g.length === 1 && g[0].regions.length === 2 && g[0].regions[0].box.x < g[0].regions[1].box.x, JSON.stringify(g));
  const fr = S.bitmap(300, 200);
  S.fraction(fr, 100, 80);
  const fb = S.binarised(fr);
  const fl = segmenter.segmentPage(fb);
  check('segment: fraction -> one line', fl.length === 1 && fl[0].regions.length === 1, JSON.stringify(fl));
  check('classifyRegion: fraction is math', fl.length === 1 && segmenter.classifyRegion(fb, fl[0].regions[0].box) === 'math');
  const tb = S.binarised(img);
  check('classifyRegion: word rows are text', segmenter.segmentPage(tb).every((l) => segmenter.classifyRegion(tb, l.regions[0].box) === 'text'));
  check('segment: blank page -> []', segmenter.segmentPage(S.binarised(S.bitmap(200, 200))).length === 0);
  const big = S.bitmap(1650, 2340);
  for (let y = 100; y < 2200; y += 55) S.wordRow(big, 120, y, 28, 10, 70, 20);
  const bl = segmenter.segmentPage(S.binarised(big));
  check('segment: 1650x2340 page finds all 39 lines', bl.length === 39, `${bl.length} lines`);
}

async function workerCoreTests() {
  const page = S.bitmap(600, 300);
  S.wordRow(page, 40, 30, 24, 4);
  S.fraction(page, 100, 100);
  S.wordRow(page, 40, 200, 24, 4);
  const run = async (engine, extra) => {
    const out = [];
    const h = S.core.createHandler({ engine, raster, segmenter, post: (m) => { out.push(m); if (extra) extra(m, h); } });
    await h.handle({ type: 'init' });
    await h.handle({ type: 'page', jobId: 7, pageNumber: 3, gray: page.gray.slice(), width: 600, height: 300, scale: 2 });
    return out;
  };
  const eng = S.mockEngine({ progress: true });
  const msgs = await run(eng);
  const types = msgs.map((m) => m.type);
  check('core: order ready ... progress* ... page-done', types.indexOf('ready') >= 0 && types[types.length - 1] === 'page-done' && types.filter((t) => t === 'progress').length === 3 && types.indexOf('ready') < types.indexOf('progress'), types.join(','));
  check('core: model-progress forwarded', msgs.some((m) => m.type === 'model-progress' && m.loaded === 5 && m.total === 10 && m.file === 'model.bin'));
  const ready = msgs.find((m) => m.type === 'ready');
  check('core: ready engine info', ready.engine.name === 'mock' && ready.engine.available === true);
  const prog = msgs.filter((m) => m.type === 'progress');
  check('core: progress done counts 1..3 of 3', prog.every((m, i) => m.done === i + 1 && m.total === 3 && m.jobId === 7 && m.pageNumber === 3));
  const res = msgs.find((m) => m.type === 'page-done').result;
  const regs = res.lines.flatMap((l) => l.regions);
  check('core: result shape', res.pageNumber === 3 && res.scale === 2 && res.width === 600 && res.height === 300 && res.lines.length === 3);
  check('core: ids p{page}-l{line}-r{n}', res.lines.every((l) => l.regions.every((r, n) => r.id === `p3-l${l.index}-r${n}`)), regs.map((r) => r.id).join(','));
  check('core: region fields', regs.every((r) => ['text', 'math'].includes(r.kind) && r.box && r.box.w > 0 && typeof r.text === 'string' && r.confidence >= 0 && r.confidence <= 1 && r.source === 'model'));
  check('core: kinds text/math/text with canned text', res.lines.map((l) => l.regions[0].kind).join() === 'text,math,text' && regs[1].text === '\\frac{a}{b}' && regs[0].text.startsWith('word'));
  const nm = await run(require('../src/hw/null-engine.js'));
  const nr = nm.find((m) => m.type === 'page-done').result.lines.flatMap((l) => l.regions);
  check('core null engine: available false', nm.find((m) => m.type === 'ready').engine.available === false);
  check('core null engine: empty manual regions', nr.length === 3 && nr.every((r) => r.text === '' && r.confidence === 0 && r.source === 'manual'));
  const th = await run(S.mockEngine({ throwOn: 2 }));
  const tr = th.find((m) => m.type === 'page-done');
  // the second read throws; which piece that is depends on the order (the widest lines are read first, upright.js)
  const trRegs = tr ? tr.result.lines.flatMap((l) => l.regions) : [];
  check('core: throwing engine does not lose the page', trRegs.length === 3 && trRegs.filter((r) => r.text === '').length === 1 && trRegs[0].text !== '', th.map((m) => m.type).join());
  const cm = await run(S.mockEngine(), (m, h) => { if (m.type === 'progress' && m.done === 1) h.handle({ type: 'cancel', jobId: 7 }); });
  check('core: cancel -> cancelled, no page-done', cm.some((m) => m.type === 'cancelled' && m.jobId === 7 && m.pageNumber === 3) && !cm.some((m) => m.type === 'page-done'), cm.map((m) => m.type).join());
  for (const [conf, want] of [[1.7, 1], [-0.5, 0], [NaN, 0]]) {
    const r = await run(S.mockEngine({ confidence: conf }));
    check(`core: confidence ${conf} clamps to ${want}`, r.find((m) => m.type === 'page-done').result.lines.flatMap((l) => l.regions).every((x) => x.confidence === want));
  }
}

async function clientTests() {
  const { hwClient } = { hwClient: src('hw', 'hw-client.js') };
  const page = S.bitmap(600, 200);
  [20, 80, 140].forEach((y) => S.wordRow(page, 40, y, 24, 4));
  const payload = () => ({ pageNumber: 1, gray: page.gray.slice(), width: 600, height: 200, scale: 1 });
  const stats = S.newStats();
  const client = hwClient.create({ workerFactory: S.fakeWorkerFactory(S.mockEngine(), stats) });
  check('client: no worker before init()', stats.created === 0);
  const info = await client.init();
  check('client: init creates the worker once', stats.created === 1 && info.available === true);
  await client.init();
  check('client: second init reuses it', stats.created === 1);
  const seen = [];
  const res = await client.recognisePage(payload(), (p) => seen.push(p.done));
  check('client: recognisePage resolves with the result', res.pageNumber === 1 && res.lines.length === 3 && seen.length === 3);
  const p = client.recognisePage(payload(), () => client.cancel());
  let err = null;
  try { await p; } catch (e) { err = e; }
  check('client: cancel() rejects with AbortError', !!err && err.name === 'AbortError', String(err));
  check('client: usable after a cancel', (await client.recognisePage(payload())).lines.length === 3);
  client.dispose();
  check('client: dispose terminates the worker', stats.terminated === 1);
}

function inkTests() {
  const ink = src('pdf', 'ink-detect.js');
  const w = (n) => ({ lines: n ? [{ wordCount: n }] : [] });
  let a = ink.assess(w(0), { pathOps: 40, imageOps: 0 });
  check('ink: 0 words / 40 paths -> no-text', a.reason === 'no-text' && a.needsRecognition === true && a.pathOps === 40);
  a = ink.assess(w(0), { pathOps: 0, imageOps: 1 });
  check('ink: 0 words / 1 image -> no-text', a.reason === 'no-text' && a.needsRecognition === true);
  a = ink.assess(w(200), { pathOps: 40, imageOps: 3 });
  check('ink: 200 words -> has-text', a.reason === 'has-text' && a.needsRecognition === false);
  a = ink.assess(w(0), { pathOps: 0, imageOps: 0 });
  check('ink: nothing -> blank', a.reason === 'blank' && a.needsRecognition === false);
  check('ink: 19 path ops is not enough', ink.assess(w(0), { pathOps: 19, imageOps: 0 }).reason === 'blank');
  check('ink: margin text does not count', ink.assess({ lines: [{ wordCount: 50, isMargin: true }] }, { pathOps: 30, imageOps: 0 }).needsRecognition === true);
  const z = ink.opStats(null, { stroke: 1 });
  check('ink: opStats(null) -> zeros', z.pathOps === 0 && z.imageOps === 0);
  const OPS = { constructPath: 3, stroke: 1, fill: 2, paintImageXObject: 4 };
  const st = ink.opStats({ fnArray: [3, 1, 3, 4, 2], argsArray: [[[0], []], [], [OPS.stroke, [], []], [], []] }, OPS);
  check('ink: opStats counts path and image ops', st.pathOps === 3 && st.imageOps === 1, JSON.stringify(st));
  const pg = (n, ink2) => ({ pageNumber: n, ink: ink2, lines: [] });
  const doc = { pageCache: new Map([[1, pg(1, { needsRecognition: true })], [2, pg(2, { needsRecognition: true, recognised: true })], [3, pg(3, { needsRecognition: false })], [4, pg(4, { needsRecognition: true })]]) };
  check('ink: pagesNeeding skips recognised and text pages', ink.pagesNeeding(doc, 1, 4).join() === '1,4' && ink.pagesNeeding(doc, 2, 3).length === 0 && ink.pagesNeeding(doc, 2, 4).join() === '4');
  const s = ink.summarise(doc);
  check('ink: summarise loaded/needing/share', s.loaded === 4 && s.needing === 2 && s.share === 0.5, JSON.stringify(s));
}

function ocrTests() {
  const ocr = src('pdf', 'ocr-lines.js');
  const reg = (id, kind, x, w, text, confidence, source = 'model') => ({ id, kind, box: { x, y: 0, w, h: 30 }, text, confidence, source });
  const mk = (index, y, h, regions) => ({ index, box: { x: 100, y, w: 400, h }, regions: regions.map((r) => ({ ...r, box: { ...r.box, y, h } })) });
  const result = {
    pageNumber: 1, scale: 2, width: 1224, height: 1584,
    lines: [
      mk(0, 200, 30, [reg('p1-l0-r0', 'text', 100, 400, 'A limit describes the value', 0.9)]),
      mk(1, 300, 60, [reg('p1-l1-r0', 'math', 100, 200, 'x^2 + 1', 0.8)]),
      mk(2, 400, 30, [reg('p1-l2-r1', 'math', 600, 100, 'a+b', 0.7), reg('p1-l2-r0', 'text', 100, 300, 'where', 0.9)]),
      mk(3, 500, 30, [reg('p1-l3-r0', 'text', 100, 300, '', 0, 'manual')]),
      mk(4, 600, 30, [reg('p1-l4-r0', 'text', 100, 300, 'unclear scribble here', 0.3)]),
    ],
  };
  const page = { pageNumber: 1, width: 612, height: 792, lines: [], wordCount: 0, ink: { needsRecognition: true, reason: 'no-text', pathOps: 40, imageOps: 0 } };
  const L = ocr.toPageLines(result, page);
  const LA = ocr.toPageLines(result, page, { includeLow: true });
  check('ocr: empty line dropped; low line only with includeLow', L.length === 3 && LA.length === 4, `${L.length} ${LA.length}`);
  const fields = 'text cleanText formattedText x0 textX0 x1 topY bottomY fontSize isBold hasBullet hasMath isCode wordCount pageWidth pageHeight'.split(' ');
  check('ocr: every line-builder field present', L.every((l) => fields.every((f) => f in l && l[f] !== undefined)), fields.filter((f) => !(f in (L[0] || {}))).join());
  check('ocr: coordinates divided by scale', L[0].x0 === 50 && L[0].x1 === 250 && L[0].topY === 100 && L[0].bottomY === 115 && L[0].pageWidth === 612, JSON.stringify(L[0]));
  check('ocr: single math region -> $$..$$ + hasMath', L[1].text === '$$x^2 + 1$$' && L[1].hasMath === true);
  check('ocr: mixed line -> inline $..$ in x order', L[2].text === 'where $a+b$' && L[2].hasMath === true, L[2].text);
  check('ocr: text line has no math', L[0].hasMath === false && L[0].wordCount === 5);
  check('ocr: confidence is min over regions, low below 0.6', L[2].ocr.confidence === 0.7 && L[2].ocr.low === false && LA[3].ocr.low === true && LA[3].ocr.lineIndex === 4);
  check('ocr: regionIds carried', L[2].ocr.regionIds.length === 2 && L[0].ocr.regionIds[0] === 'p1-l0-r0');
  ocr.applyToPage(page, result);
  check('ocr: applyToPage sets lines, wordCount, kind, ink', page.lines.length === 3 && page.wordCount === page.lines.reduce((s, l) => s + l.wordCount, 0) && page.wordCount > 0 && typeof page.kind !== 'undefined' && page.ink.recognised === true && page.ink.result === result);
  const low = ocr.lowConfidence(page);
  check('ocr: lowConfidence lists manual/empty and low regions with pageNumber', low.length === 2 && low.every((r) => r.pageNumber === 1) && low.map((r) => r.id).join() === 'p1-l3-r0,p1-l4-r0', JSON.stringify(low));
  check('ocr: applyCorrection unknown id -> false', ocr.applyCorrection(page, 'nope', 'x') === false);
  check('ocr: applyCorrection -> true', ocr.applyCorrection(page, 'p1-l4-r0', 'A corrected sentence is here.') === true);
  const fixed = result.lines[4].regions[0];
  check('ocr: correction sets confidence 1 / user and rebuilds lines', fixed.confidence === 1 && fixed.source === 'user' && page.lines[3].text === 'A corrected sentence is here.' && page.lines[3].ocr.low === false);
  check('ocr: lowConfidence shrinks after correction', ocr.lowConfidence(page).length === 1);
}

async function strokeAndPrepTests() {
  const fs = require('fs');
  const sd = src('hw', 'stroke-detect.js');
  const pd = src('hw', 'print-detect.js');
  const prep = src('hw', 'page-prep.js');
  const rules = src('hw', 'rule-strip.js');
  const clean = src('hw', 'clean.js');

  // 1. Small printed tablet timestamp ("10:42 AM") vs cleanly hand-printed heading vs diagram
  const W = 500;
  const H = 300;
  const g = new Uint8Array(W * H).fill(255);
  const drawRect = (x, y, w, h, v = 30) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) g[yy * W + xx] = v;
  };
  const tsStrokes = [];
  [20, 30, 44, 54, 72, 84].forEach((x) => {
    drawRect(x, 20, 6, 10, 25);
    tsStrokes.push({ x0: x, y0: 20, x1: x + 6, y1: 30, keep: true });
  });
  drawRect(38, 22, 2, 2, 25);
  drawRect(38, 27, 2, 2, 25);
  const tsCls = sd.classifyRegion(tsStrokes, { data: g, w: W, h: H }, { x: 18, y: 18, w: 80, h: 14 });
  check('stroke-detect: small printed tablet timestamp is print', tsCls.kind === 'print' && tsCls.print === true, JSON.stringify(tsCls));
  check('stroke-detect: exports all five classification features', ['baselineResidual', 'topBimodality', 'strokeWidthCV', 'slantDispersion', 'ligatureRatio'].every((k) => Number.isFinite(tsCls.features[k])));

  // Hand-printed heading with natural baseline/top/width/slant variation
  const handStrokes = [];
  const jigY = [0, 5, -4, 6, -5, 3, -3, 5];
  const widths = [2, 5, 3, 6, 2, 4, 5, 3];
  for (let i = 0; i < 8; i++) {
    const sx = 40 + i * 28;
    const sy = 90 + jigY[i];
    const sh = 24 + (i % 3) * 4;
    const sw = widths[i];
    for (let dy = 0; dy < sh; dy++) {
      const slant = Math.round(((i % 2 ? 1 : -1) * dy) / 5);
      drawRect(sx + slant, sy + dy, sw, 1, 35);
    }
    handStrokes.push({ x0: sx - 4, y0: sy, x1: sx + sw + 10, y1: sy + sh, keep: true });
  }
  const handCls = sd.classifyRegion(handStrokes, { data: g, w: W, h: H }, { x: 35, y: 80, w: 240, h: 40 });
  check('stroke-detect: hand-printed heading is handwriting, not print', handCls.kind === 'handwriting' && handCls.print === false, JSON.stringify(handCls));

  // Hollow non-text diagram circle/box
  const diagG = new Uint8Array(200 * 200).fill(255);
  for (let x = 40; x < 140; x++) { diagG[40 * 200 + x] = 20; diagG[140 * 200 + x] = 20; }
  for (let y = 40; y < 140; y++) { diagG[y * 200 + 40] = 20; diagG[y * 200 + 139] = 20; }
  const diagCls = sd.classifyRegion([{ x0: 40, y0: 40, x1: 140, y1: 141, n: 400, keep: true }], { data: diagG, w: 200, h: 200 }, { x: 40, y: 40, w: 100, h: 101 });
  check('stroke-detect: hollow box/diagram classified as diagram', diagCls.kind === 'diagram' && diagCls.diagram === true, JSON.stringify(diagCls));

  // hw-worker-core skips non-text diagram regions without invoking the OCR engine
  const diagPage = new Uint8Array(400 * 300).fill(255);
  for (let x = 140; x < 240; x++) { diagPage[120 * 400 + x] = 20; diagPage[220 * 400 + x] = 20; }
  for (let y = 120; y < 220; y++) { diagPage[y * 400 + 140] = 20; diagPage[y * 400 + 239] = 20; }
  const diagPlan = {
    bin: { data: new Uint8Array(400 * 300), w: 400, h: 300 },
    flat: diagPage,
    medH: 20,
    inverted: false,
    printed: false,
    comps: [{ x0: 140, y0: 120, x1: 240, y1: 221, n: 400, keep: true }],
    owner: Int32Array.from([0]),
    regionOf: new Map([['140,120,100,101', 0]]),
    leaves: [{ x: 140, y: 120, w: 100, h: 101 }],
    lines: [{ index: 0, box: { x: 140, y: 120, w: 100, h: 101 }, regions: [{ box: { x: 140, y: 120, w: 100, h: 101 } }] }],
  };
  const diagMsgs = [];
  const diagEng = S.mockEngine();
  const dh = S.core.createHandler({
    engine: diagEng,
    raster,
    segmenter: { classifyRegion: () => 'text' },
    prep: { plan: () => diagPlan, cropFor: () => ({ data: new Uint8Array(4).fill(200), w: 2, h: 2 }) },
    post: (m) => diagMsgs.push(m),
  });
  await dh.handle({ type: 'page', jobId: 9, pageNumber: 1, gray: diagPage, width: 400, height: 300, scale: 1 });
  const diagRes = diagMsgs.find((m) => m.type === 'page-done').result;
  check('core: diagram region is skipped without calling engine and marked picture', diagEng.calls.length === 0 && diagRes.lines[0].regions[0].kind === 'picture' && diagRes.lines[0].regions[0].text === '');

  // print-detect filters small tablet timestamp below/above a hand-printed heading while preserving the heading
  const pageStrokes = handStrokes.concat(tsStrokes);
  const owner = new Int32Array(pageStrokes.length);
  for (let i = 0; i < handStrokes.length; i++) owner[i] = 0;
  for (let i = handStrokes.length; i < pageStrokes.length; i++) owner[i] = 1;
  const regionOf = new Map([['35,80,240,40', 0], ['18,18,80,14', 1]]);
  const linesIn = [
    { index: 0, box: { x: 18, y: 18, w: 80, h: 14 }, regions: [{ box: { x: 18, y: 18, w: 80, h: 14 } }] },
    { index: 1, box: { x: 35, y: 80, w: 240, h: 40 }, regions: [{ box: { x: 35, y: 80, w: 240, h: 40 } }] },
  ];
  const rev = pd.review(linesIn, { comps: pageStrokes, owner, regionOf, height: 600, width: W, flat: g });
  check('print-detect: small tablet timestamp filtered, hand-printed heading kept', rev.letterhead.length === 1 && rev.lines.length === 1 && rev.lines[0].box.y === 80, JSON.stringify(rev));

  // 2. Shadow-resilient illumination normalization in page-prep.js (desk-lamp shadow: bright 235 -> deep shadow 72)
  const shW = 600;
  const shH = 400;
  const shadow = new Uint8Array(shW * shH);
  for (let y = 0; y < shH; y++) {
    for (let x = 0; x < shW; x++) {
      shadow[y * shW + x] = x < 300 ? 235 : 72;
    }
  }
  const drawWordLine = (y) => {
    for (let k = 0; k < 7; k++) {
      const x = 40 + k * 78;
      for (let yy = y; yy < y + 20; yy++) {
        for (let xx = x; xx < x + 55; xx++) {
          const bg = xx < 300 ? 235 : 72;
          shadow[yy * shW + xx] = Math.round(bg * 0.25);
        }
      }
    }
  };
  [80, 180, 280].forEach(drawWordLine);
  const shPlan = prep.plan(shadow, shW, shH);
  const fullSpanInk = shPlan.lines.every((l) => l.box.x <= 45 && l.box.x + l.box.w > 550);
  check('page-prep: desk-lamp shadow normalization preserves writing inside dark shadow (bg 72)', shPlan.lines.length === 3 && fullSpanInk, JSON.stringify(shPlan.lines.map((l) => l.box)));

  // 3. Stroke-safe horizontal rule stripping preserves bridge pixels (y - 2 .. y + 2)
  const rw = 240;
  const rh = 120;
  const bin = { data: new Uint8Array(rw * rh), w: rw, h: rh };
  for (let x = 10; x < 230; x++) { bin.data[60 * rw + x] = 1; bin.data[61 * rw + x] = 1; }
  // 2px wide slanted stroke crossing the 2px horizontal rule (~45 degrees: vertical run at any single x is <= 4 <= thick)
  for (let dy = -15; dy <= 15; dy++) {
    const y = 60 + dy;
    const x = 100 + dy;
    bin.data[y * rw + x] = 1;
    bin.data[y * rw + x + 1] = 1;
  }
  rules.stripRules(bin, 1);
  const labelled = clean.label(bin);
  const crossing = labelled.comps.filter((c) => c.x0 <= 120 && c.x1 >= 80);
  check('rule-strip: horizontal rule erased away from crossing stroke', bin.data[60 * rw + 20] === 0 && bin.data[61 * rw + 200] === 0);
  check('rule-strip: slanted crossing stroke bridge preserved as one unbroken component', crossing.length === 1 && crossing[0].y0 <= 46 && crossing[0].y1 >= 75, JSON.stringify(crossing));

  // 3b. Vertical rule bridge preservation & narrow aligned ledger column survival
  const vbin = { data: new Uint8Array(rw * rh), w: rw, h: rh };
  for (let y = 10; y < 110; y++) { vbin.data[y * rw + 120] = 1; vbin.data[y * rw + 121] = 1; }
  // Slanted stroke crossing the vertical rule at y=60
  for (let dx = -15; dx <= 15; dx++) {
    const x = 120 + dx;
    const y = 60 + Math.round(dx * 0.4);
    vbin.data[y * rw + x] = 1;
    vbin.data[(y + 1) * rw + x] = 1;
  }
  // Aligned narrow ledger column digits ("1" with small serif/base) stacked across 14% of height (4 rows on 120px)
  for (let row = 0; row < 4; row++) {
    const yTop = 12 + row * 26;
    vbin.data[(yTop + 1) * rw + 59] = 1;
    for (let dy = 0; dy < 4; dy++) {
      vbin.data[(yTop + dy) * rw + 60] = 1;
      vbin.data[(yTop + dy) * rw + 61] = 1;
    }
    for (let dx = -2; dx <= 3; dx++) vbin.data[(yTop + 4) * rw + 60 + dx] = 1;
  }
  rules.stripRules(vbin, 1);
  const vLabel = clean.label(vbin);
  const vCrossing = vLabel.comps.filter((c) => c.x0 <= 115 && c.x1 >= 126);
  const ledgerInk = [0, 1, 2, 3].reduce((sum, row) => {
    const yTop = 12 + row * 26;
    for (let dy = 0; dy < 5; dy++) sum += vbin.data[(yTop + dy) * rw + 60];
    return sum;
  }, 0);
  check('rule-strip: vertical rule erased away from crossing stroke', vbin.data[20 * rw + 120] === 0 && vbin.data[95 * rw + 121] === 0);
  check('rule-strip: crossing stroke across vertical rule preserved as one component', vCrossing.length === 1 && vCrossing[0].x0 <= 106 && vCrossing[0].x1 >= 135, JSON.stringify(vCrossing));
  check('rule-strip: aligned narrow ledger column digits survive stripBrokenColumns', ledgerInk === 20, String(ledgerInk));

  // 4. hw-worker.js loads stroke-detect.js before print-detect.js
  const workerSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'hw', 'hw-worker.js'), 'utf8');
  const si = workerSrc.indexOf("'stroke-detect.js'");
  const pi = workerSrc.indexOf("'print-detect.js'");
  check('hw-worker: importScripts includes stroke-detect.js before print-detect.js', si >= 0 && pi > si);
}

(async () => {
  rasterTests();
  segmenterTests();
  await workerCoreTests();
  await clientTests();
  inkTests();
  ocrTests();
  await strokeAndPrepTests();
  await require('./hw_e2e.js').run(check);
  console.log(`handwriting_fixtures: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(`FAIL uncaught: ${e && e.stack || e}`); process.exit(1); });
