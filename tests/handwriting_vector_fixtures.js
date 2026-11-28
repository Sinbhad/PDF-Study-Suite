/**
 * Vector Handwriting & Path Sub-command Fixtures (Node, 100% deterministic, 0 wall-clock assertions).
 * Tests:
 *  1. Sub-command PDF path & graphics-state analysis (src/pdf/ink-geometry.js measure)
 *  2. PDF /Ink annotation inkLists clustering & stray-dot rejection (src/pdf/ink-geometry.js inkAnnotations)
 *  3. Stylus handwriting positives: 5-stroke cursive multi-bezier notes, wide cursive phrases (>200pt),
 *     GoodNotes/Xournal++ open stroked polylines, legacy >=18 threshold preservation
 *  4. Hard-negative vector diagram rejection: bar charts, scatter plots with 40 ticks, circuit diagrams,
 *     tables, hatched fills, geometric figures & arrow-and-box flowcharts
 *  5. Book-mode selectForReading on mixed: 'paths', handwriting metadata on assess() & inkSummary
 *  6. Real PDF.js (vendor/pdf.min.js) end-to-end operator-list & /Ink annotation parsing
 * Run: node tests/handwriting_vector_fixtures.js
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..');

globalThis.window = globalThis;
globalThis.pdfjsLib = require(path.join(ROOT, 'vendor/pdf.min.js'));
globalThis.pdfjsWorker = require(path.join(ROOT, 'vendor/pdf.worker.min.js'));
const OPS = globalThis.pdfjsLib.OPS;

const src = (...p) => require(path.join(ROOT, 'src', ...p));
const geo = src('pdf', 'ink-geometry.js');
const strokeDetect = src('hw', 'stroke-detect.js');
const inkDetect = src('pdf', 'ink-detect.js');
const inkSummary = src('pdf', 'ink-summary.js');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

const W = 612;
const H = 792;
const BASE_TF = [1, 0, 0, -1, 0, H]; // standard PDF -> viewport transform

const typedLine = (text, x, y, w = 320) => ({
  text,
  formattedText: text,
  cleanText: text,
  x0: x,
  textX0: x,
  x1: x + w,
  topY: y,
  bottomY: y + 14,
  fontSize: 12,
  wordCount: text.split(/\s+/).length,
  pageWidth: W,
  pageHeight: H,
});

const typedBookPage = (n) => {
  const lines = Array.from({ length: 8 }, (_, i) =>
    typedLine('Every continuous function on a closed interval attains its bounds.', 72, 80 + i * 26, 300)
  );
  return {
    pageNumber: n,
    width: W,
    height: H,
    aspectRatio: W / H,
    lines,
    wordCount: lines.reduce((s, l) => s + l.wordCount, 0),
  };
};

/** Helper: builds a constructPath opList entry for an organic multi-bezier cursive word stroke in PDF coords. */
function pushCursiveBezier(fnArray, argsArray, x0, y0, width, height, loops, opts = {}) {
  const ops = [OPS.moveTo];
  const coords = [x0, y0];
  const step = width / loops;
  for (let i = 0; i < loops; i++) {
    const sx = x0 + i * step;
    const up = i % 2 === 0 ? 1 : -1;
    const amp = height * (0.95 + 0.2 * ((i * 7) % 3));
    const c1x = sx + step * 0.25;
    const c1y = y0 + up * amp;
    const c2x = sx + step * 0.72;
    const c2y = y0 - up * amp * 0.85;
    const ex = sx + step;
    const ey = y0 + (i % 3 === 0 ? 2 : -1.5);
    ops.push(OPS.curveTo);
    coords.push(c1x, c1y, c2x, c2y, ex, ey);
  }
  if (opts.roundCap !== false) {
    fnArray.push(OPS.setLineCap);
    argsArray.push([1]);
  }
  fnArray.push(OPS.setLineWidth);
  argsArray.push([opts.lineWidth || 1.4]);
  fnArray.push(OPS.constructPath, opts.paintOp || OPS.stroke);
  argsArray.push([ops, coords, null], []);
}

/** Helper: builds an organic dense polyline stroke (GoodNotes / Xournal++ style, lineTo vertices). */
function pushStylusPolyline(fnArray, argsArray, x0, y0, width, height, verts, phase = 0) {
  const ops = [OPS.moveTo];
  const coords = [x0, y0];
  for (let i = 1; i <= verts; i++) {
    const t = i / verts;
    const x = x0 + t * width + Math.sin(t * 9 + phase) * 1.8;
    const y = y0 + Math.sin(t * Math.PI * 5 + phase) * (height * 0.5) + Math.cos(t * Math.PI * 3.1) * (height * 0.2);
    ops.push(OPS.lineTo);
    coords.push(x, y);
  }
  fnArray.push(OPS.setLineCap, OPS.setLineWidth, OPS.constructPath, OPS.stroke);
  argsArray.push([1], [1.2], [ops, coords, null], []);
}

/** Helper: pushes a single straight line segment. */
function pushLine(fnArray, argsArray, x0, y0, x1, y1, paintOp = OPS.stroke) {
  fnArray.push(OPS.constructPath, paintOp);
  argsArray.push([[OPS.moveTo, OPS.lineTo], [x0, y0, x1, y1], [Math.min(x0, x1), Math.max(x0, x1), Math.min(y0, y1), Math.max(y0, y1)]], []);
}

/** Helper: pushes a PDF rectangle. */
function pushRect(fnArray, argsArray, x, y, w, h, paintOp = OPS.stroke) {
  fnArray.push(OPS.constructPath, paintOp);
  argsArray.push([[OPS.rectangle], [x, y, w, h], [x, x + w, y, y + h]], []);
}

/** Helper: pushes a closed regular polygon (triangle, diamond, hexagon, circle-approx). */
function pushPolygon(fnArray, argsArray, cx, cy, r, sides, paintOp = OPS.stroke) {
  const ops = [OPS.moveTo];
  const coords = [cx + r, cy];
  for (let i = 1; i < sides; i++) {
    const a = (2 * Math.PI * i) / sides;
    ops.push(OPS.lineTo);
    coords.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
  }
  ops.push(OPS.closePath);
  fnArray.push(OPS.constructPath, paintOp);
  argsArray.push([ops, coords, null], []);
}

function geometrySubOpTests() {
  const fnArray = [];
  const argsArray = [];
  // 1. Open stroked round-cap cursive bezier path inside save/restore
  fnArray.push(OPS.save, OPS.setLineWidth, OPS.setLineCap, OPS.setLineJoin);
  argsArray.push([], [2.2], [1], [1]);
  pushCursiveBezier(fnArray, argsArray, 420, 600, 60, 14, 5, { lineWidth: 2.2, roundCap: true });
  // 2. Dashed straight line inside same state
  fnArray.push(OPS.setDash);
  argsArray.push([[4, 2], 0]);
  pushLine(fnArray, argsArray, 400, 500, 520, 500);
  fnArray.push(OPS.restore);
  argsArray.push([]);
  // 3. Filled rectangle (state restored: dashed=false, lineCap=0, lineWidth=1)
  pushRect(fnArray, argsArray, 410, 400, 40, 25, OPS.fill);
  // 4. CloseFillStroke triangle using curveTo2/curveTo3 & closeFillStroke check
  fnArray.push(OPS.constructPath, OPS.closeFillStroke);
  argsArray.push([[OPS.moveTo, OPS.curveTo2, OPS.curveTo3], [420, 300, 430, 315, 440, 300, 450, 285, 460, 300], null], []);
  // 5. Legacy mock with only a[2] minMax and empty sub-ops
  fnArray.push(OPS.constructPath, OPS.stroke);
  argsArray.push([[], [], [10, 30, 700, 720]], []);
  // 6. Folded paint op constructPath (PDF.js v4+ style)
  fnArray.push(OPS.constructPath);
  argsArray.push([OPS.fillStroke, [], [40, 60, 700, 720]]);

  const m = geo.measure({ fnArray, argsArray }, OPS, BASE_TF);
  check('geo: measures all 6 painted paths', m.pathsMeasured === true && m.paths.length === 6, JSON.stringify(m.paths.length));

  const p0 = m.paths[0];
  const requiredFields = ['x', 'y', 'w', 'h', 'stroked', 'filled', 'closed', 'isRect', 'dashed', 'subpaths', 'segments', 'curves', 'arcLen', 'chordLen', 'turnVar', 'lineWidth', 'roundCap'];
  check('geo: path carries every required sub-command & graphics-state field', requiredFields.every((k) => k in p0), JSON.stringify(p0));
  check('geo: cursive bezier has stroked=true, filled=false, closed=false, curves=5, sinuosity>1.15, turnVar>0, roundCap=true',
    p0.stroked === true && p0.filled === false && p0.closed === false && p0.isRect === false && p0.dashed === false
    && p0.subpaths === 1 && p0.curves === 5 && p0.arcLen > 1.15 * p0.chordLen && p0.turnVar > 0.01 && p0.roundCap === true && Math.abs(p0.lineWidth - 2.2) < 1e-6,
    JSON.stringify(p0));

  const p1 = m.paths[1];
  check('geo: dashed straight line tracks dashed=true, segments=1, curves=0, chordLen===arcLen',
    p1.dashed === true && p1.segments === 1 && p1.curves === 0 && Math.abs(p1.chordLen - p1.arcLen) < 1e-4, JSON.stringify(p1));

  const p2 = m.paths[2];
  check('geo: restore resets dashed/roundCap/lineWidth and filled rect sets filled=true, stroked=false, isRect=true, closed=true',
    p2.filled === true && p2.stroked === false && p2.isRect === true && p2.closed === true && p2.dashed === false && p2.roundCap === false && Math.abs(p2.lineWidth - 1) < 1e-6,
    JSON.stringify(p2));

  const p3 = m.paths[3];
  check('geo: curveTo2/curveTo3 + closeFillStroke sets curves=2, stroked=true, filled=true, closed=true',
    p3.curves === 2 && p3.stroked === true && p3.filled === true && p3.closed === true, JSON.stringify(p3));

  const p4 = m.paths[4];
  check('geo: legacy minMax-only constructPath keeps backward-compatible bounds with subpaths=0',
    p4.x === 10 && p4.w === 20 && p4.y === 72 && p4.h === 20 && p4.subpaths === 0 && p4.stroked === true, JSON.stringify(p4));

  const p5 = m.paths[5];
  check('geo: folded paint op constructPath records fillStroke',
    p5.x === 40 && p5.w === 20 && p5.stroked === true && p5.filled === true, JSON.stringify(p5));
}

function inkAnnotationsTests() {
  // Single full-page /Ink annotation holding two distant margin notes in PDF.js {x,y} inkLists format + 1 stray dot
  const anns = [{
    subtype: 'Ink',
    rect: [0, 0, W, H], // giant full-page rect
    inkLists: [
      // Note 1 (top-right margin): 3 strokes
      [{ x: 430, y: 700 }, { x: 445, y: 708 }, { x: 460, y: 698 }],
      [{ x: 466, y: 702 }, { x: 482, y: 710 }, { x: 495, y: 700 }],
      [{ x: 432, y: 685 }, { x: 455, y: 690 }, { x: 478, y: 682 }],
      // Note 2 (bottom-right margin, > 300pt away): 2 strokes
      [{ x: 440, y: 200 }, { x: 465, y: 210 }, { x: 488, y: 198 }],
      [{ x: 492, y: 204 }, { x: 515, y: 212 }, { x: 530, y: 202 }],
      // Single tiny stray tap dot (< 2pt)
      [{ x: 100, y: 400 }, { x: 100.6, y: 400.5 }],
    ],
  }];
  const res = geo.inkAnnotations(anns, BASE_TF);
  check('inkAnnot: counts 5 genuine strokes and rejects < 2pt stray dot', res.strokes === 5, JSON.stringify(res));
  check('inkAnnot: clusters distant notes into 2 tight boxes instead of full-page rect',
    res.boxes.length === 2 && res.boxes[0].w < 120 && res.boxes[0].h < 40 && res.boxes[1].w < 120 && res.boxes[1].h < 40,
    JSON.stringify(res.boxes));
  check('inkAnnot: top note comes before bottom note in viewport coordinates',
    res.boxes.length === 2 && res.boxes[0].y < 150 && res.boxes[1].y > 550, JSON.stringify(res.boxes));

  // Stray-dots-only /Ink annotation must NOT count as ink
  const dotsOnly = geo.inkAnnotations([{
    subtype: 'Ink',
    rect: [100, 100, 200, 200],
    inkLists: [
      [{ x: 110, y: 110 }, { x: 110.5, y: 110.4 }],
      [120, 120, 120.8, 120.2],
      [[130, 130], [130.5, 130.5]],
      [{ x: 140, y: 140 }],
    ],
  }], BASE_TF);
  check('inkAnnot: stray dots < 2pt across all formats yield 0 strokes and 0 boxes',
    dotsOnly.strokes === 0 && dotsOnly.boxes.length === 0, JSON.stringify(dotsOnly));

  // Flat numeric inkList format (4 strokes) + hidden annotation ignored
  const flatRes = geo.inkAnnotations([
    {
      subtype: 'Ink',
      rect: [0, 0, W, H],
      inkLists: [
        [420, 500, 435, 508, 450, 498],
        [455, 502, 470, 510, 485, 500],
        [425, 486, 448, 492, 470, 484],
        [475, 488, 498, 494, 512, 486],
      ],
    },
    { subtype: 'Ink', hidden: true, rect: [0, 0, 100, 100], inkLists: [[10, 10, 50, 50]] },
  ], BASE_TF);
  check('inkAnnot: flat numeric inkLists clustered tightly and hidden ink ignored',
    flatRes.strokes === 4 && flatRes.boxes.length === 1 && flatRes.boxes[0].w < 120, JSON.stringify(flatRes));
}

function positiveVectorHandwritingTests() {
  const page = typedBookPage(1);

  // 1. 5-stroke cursive multi-bezier margin note (< 18 strokes, segments + 2*curves >= 36)
  const fn1 = [];
  const arg1 = [];
  for (let i = 0; i < 5; i++) {
    pushCursiveBezier(fn1, arg1, 415 + (i % 2) * 58, 620 - Math.floor(i / 2) * 18, 48 + (i % 3) * 6, 11 + (i % 2) * 2, 4 + (i % 2));
  }
  const m1 = geo.measure({ fnArray: fn1, argsArray: arg1 }, OPS, BASE_TF);
  const c1 = strokeDetect.clusterHandwritingPaths(m1.paths, page.lines, { width: W, height: H });
  check('positive: 5-stroke cursive multi-bezier margin note triggers (< 18 strokes)',
    c1.triggered === true && c1.clusteredCount === 5 && c1.confidence >= 0.65 && c1.readBoxes.length === 1 && c1.readBoxes[0].x >= 410,
    JSON.stringify(c1));

  const a1 = inkDetect.assess(page, { pathOps: 5, imageOps: 0 }, { geometry: m1 });
  check('positive: assess() marks 5-stroke cursive note mixed/paths with handwriting metadata',
    a1.needsRecognition === true && a1.reason === 'mixed' && a1.mixed === 'paths'
    && a1.hasHandwriting === true && a1.handwritingSource === 'vector-strokes'
    && a1.handwritingConfidence >= 0.65 && a1.handwritingBoxes.length === 1,
    JSON.stringify(a1));

  // 2. Wide continuous cursive phrase (> 200pt wide, > 0.22 * 612 = 134.6pt, previously dropped by MAX_PAGE_SHARE)
  const fn2 = [];
  const arg2 = [];
  for (let i = 0; i < 4; i++) {
    pushCursiveBezier(fn2, arg2, 80, 390 - i * 20, 260 + i * 12, 13 + (i % 2) * 2, 12);
  }
  const m2 = geo.measure({ fnArray: fn2, argsArray: arg2 }, OPS, BASE_TF);
  const c2 = strokeDetect.clusterHandwritingPaths(m2.paths, page.lines, { width: W, height: H });
  check('positive: wide continuous cursive phrase (>200pt) survives MAX_PAGE_SHARE and triggers',
    c2.triggered === true && c2.clusteredCount === 4 && c2.readBoxes.length === 1 && c2.readBoxes[0].w > 250,
    JSON.stringify(c2));

  // 3. GoodNotes / Xournal++ open stroked polyline margin note (8 strokes, curves === 0, dense lineTo)
  const fn3 = [];
  const arg3 = [];
  for (let i = 0; i < 8; i++) {
    pushStylusPolyline(fn3, arg3, 415 + (i % 2) * 65, 580 - Math.floor(i / 2) * 18, 46 + (i % 3) * 8, 12 + (i % 2) * 3, 10 + (i % 4), i * 0.7);
  }
  const m3 = geo.measure({ fnArray: fn3, argsArray: arg3 }, OPS, BASE_TF);
  const c3 = strokeDetect.clusterHandwritingPaths(m3.paths, page.lines, { width: W, height: H });
  check('positive: GoodNotes/Xournal++ open stroked polylines trigger handwriting detection',
    c3.triggered === true && c3.clusteredCount === 8 && c3.confidence >= 0.6 && c3.readBoxes.length === 1,
    JSON.stringify(c3));

  // 4. Cursive note with a tiny closed 'o' loop mixed among open strokes
  const fn4 = fn1.slice();
  const arg4 = arg1.slice();
  fn4.push(OPS.constructPath, OPS.closeStroke);
  arg4.push([[OPS.moveTo, OPS.curveTo, OPS.curveTo], [460, 610, 468, 618, 474, 610, 468, 602, 462, 598, 456, 604, 460, 610], null], []);
  const m4 = geo.measure({ fnArray: fn4, argsArray: arg4 }, OPS, BASE_TF);
  const c4 = strokeDetect.clusterHandwritingPaths(m4.paths, page.lines, { width: W, height: H });
  check('positive: tiny closed cursive loop "o" kept inside cursive cluster',
    c4.triggered === true && c4.clusteredCount === 6, JSON.stringify(c4));

  // 5. Legacy box-only paths without sub-op metadata keep the safe >= 18 threshold
  const legacy12 = Array.from({ length: 12 }, (_, i) => ({
    x: 430 + (i % 4) * 16, y: 400 + Math.floor(i / 4) * 18, w: 8 + (i % 3) * 2, h: 10 + (i % 2) * 2,
  }));
  const legacy20 = Array.from({ length: 20 }, (_, i) => ({
    x: 430 + (i % 5) * 16, y: 400 + Math.floor(i / 5) * 18, w: 8 + (i % 3) * 2, h: 10 + (i % 2) * 2,
  }));
  const cl12 = strokeDetect.clusterHandwritingPaths(legacy12, page.lines, { width: W, height: H });
  const cl20 = strokeDetect.clusterHandwritingPaths(legacy20, page.lines, { width: W, height: H });
  check('compat: legacy box-only paths stay conservative (< 18 does not trigger, >= 18 triggers with confidence)',
    cl12.triggered === false && cl12.confidence === 0 && cl20.triggered === true && cl20.confidence >= 0.55,
    JSON.stringify({ cl12, cl20 }));

  // 6. No-text page with 5 cursive stylus strokes (< MIN_PATH_OPS = 20) still recognized as handwriting
  const blankPage = { pageNumber: 2, width: W, height: H, lines: [], wordCount: 0 };
  const aBlank = inkDetect.assess(blankPage, { pathOps: 5, imageOps: 0 }, { geometry: m1 });
  check('positive: blank page with 5 cursive vector strokes is no-text with hasHandwriting=true',
    aBlank.reason === 'no-text' && aBlank.needsRecognition === true && aBlank.hasHandwriting === true
    && aBlank.handwritingSource === 'vector-strokes' && aBlank.handwritingBoxes.length === 1,
    JSON.stringify(aBlank));

  // 7. Wide 3-stroke continuous cursive derivation with 28pt row spacing (previously split/dropped by gapY=17 & MIN_CLUSTER_SIZE=4)
  const fn7 = [];
  const arg7 = [];
  for (let i = 0; i < 3; i++) {
    pushCursiveBezier(fn7, arg7, 90, 420 - i * 44, 260 + i * 10, 14, 10);
  }
  const m7 = geo.measure({ fnArray: fn7, argsArray: arg7 }, OPS, BASE_TF);
  const c7 = strokeDetect.clusterHandwritingPaths(m7.paths, page.lines, { width: W, height: H });
  check('positive: 3-stroke wide stacked cursive derivation with ~28pt row spacing clusters and triggers',
    c7.triggered === true && c7.clusteredCount === 3 && c7.readBoxes.length === 1 && c7.readBoxes[0].w > 250,
    JSON.stringify(c7));

  // 8. Tall multi-line math derivation (h ~ 88pt > 0.12*minPage, <= 0.22*minPage) + fraction bars + curved symbols
  const fn8 = [];
  const arg8 = [];
  // Tall handwritten integral/brace stroke (h ~ 88pt, curved) + 4 equation strokes + 2 straight fraction/equals bars
  fn8.push(OPS.setLineCap, OPS.constructPath, OPS.stroke);
  arg8.push([1], [[OPS.moveTo, OPS.curveTo, OPS.curveTo, OPS.curveTo],
    [120, 460, 100, 445, 118, 420, 110, 405, 102, 390, 122, 380, 104, 372], null], []);
  for (let i = 0; i < 4; i++) {
    pushCursiveBezier(fn8, arg8, 132 + (i % 2) * 85, 445 - Math.floor(i / 2) * 34, 72, 16, 5);
  }
  pushLine(fn8, arg8, 132, 428, 210, 428); // fraction vinculum
  pushLine(fn8, arg8, 215, 430, 228, 430); // equals bar 1
  pushLine(fn8, arg8, 215, 425, 228, 425); // equals bar 2
  const m8 = geo.measure({ fnArray: fn8, argsArray: arg8 }, OPS, BASE_TF);
  const c8 = strokeDetect.clusterHandwritingPaths(m8.paths, page.lines, { width: W, height: H });
  check('positive: tall math derivation (h > 0.12*minPage) with integral and fraction bars triggers',
    c8.triggered === true && c8.clusteredCount >= 5 && c8.readBoxes.length === 1 && c8.readBoxes[0].h >= 75,
    JSON.stringify(c8));

  // 9. Tall handwritten derivation whose top stroke slightly grazes the bottom 4pt pad of a typed line still survives
  const fn9 = [];
  const arg9 = [];
  // Last typed line of page is y = 80 + 7*26 = 262..276 (pad bottom = 280 -> PDF y = 512)
  // Place derivation right below at viewport y = 278..330 (PDF y = 514..462), slightly grazing pad by 2pt
  for (let i = 0; i < 4; i++) {
    pushCursiveBezier(fn9, arg9, 90 + (i % 2) * 95, 502 - Math.floor(i / 2) * 26, 80, 18, 5);
  }
  const m9 = geo.measure({ fnArray: fn9, argsArray: arg9 }, OPS, BASE_TF);
  const c9 = strokeDetect.clusterHandwritingPaths(m9.paths, page.lines, { width: W, height: H });
  check('positive: derivation slightly grazing typed line pad is kept (not dropped as underline)',
    c9.triggered === true && c9.clusteredCount === 4, JSON.stringify(c9));

  // 10. Negative guard: 2 simple diagram arcs (< 36 complexity) do NOT trigger the 2-3 stroke cursive path
  const fn10 = [];
  const arg10 = [];
  fn10.push(OPS.constructPath, OPS.stroke, OPS.constructPath, OPS.stroke);
  arg10.push(
    [[OPS.moveTo, OPS.curveTo], [120, 420, 160, 460, 200, 460, 240, 420], null], [],
    [[OPS.moveTo, OPS.curveTo], [120, 400, 160, 360, 200, 360, 240, 400], null], []
  );
  const m10 = geo.measure({ fnArray: fn10, argsArray: arg10 }, OPS, BASE_TF);
  const c10 = strokeDetect.clusterHandwritingPaths(m10.paths, page.lines, { width: W, height: H });
  check('negative: 2 simple curved diagram arcs do NOT trigger 2-3 stroke cursive path',
    c10.triggered === false, JSON.stringify(c10));

  // 11. Positive: thick-marker handwriting (lineWidth=8pt, letter height >= 3*lineWidth=26..32pt away from typed lines)
  const fn11 = [];
  const arg11 = [];
  for (let i = 0; i < 4; i++) {
    pushCursiveBezier(fn11, arg11, 90 + (i % 2) * 145, 430 - Math.floor(i / 2) * 48, 125, 30, 6, { lineWidth: 8, roundCap: true });
  }
  const m11 = geo.measure({ fnArray: fn11, argsArray: arg11 }, OPS, BASE_TF);
  const c11 = strokeDetect.clusterHandwritingPaths(m11.paths, page.lines, { width: W, height: H });
  check('positive: genuine thick-marker handwriting (lineWidth=8pt, h >= 3*lw) still triggers',
    c11.triggered === true && c11.clusteredCount === 4 && c11.readBoxes.length === 1,
    JSON.stringify(c11));
}

function hardNegativeVectorDiagramTests() {
  const page = typedBookPage(1);

  // 1. Vector bar chart: axes, gridlines, 10 filled bars + 10 stroked rect bars + 12 ticks
  const barFn = [];
  const barArg = [];
  pushLine(barFn, barArg, 100, 320, 500, 320); // x-axis
  pushLine(barFn, barArg, 100, 320, 100, 520); // y-axis
  for (let i = 0; i < 6; i++) pushLine(barFn, barArg, 100, 350 + i * 30, 500, 350 + i * 30); // gridlines
  for (let i = 0; i < 10; i++) {
    pushRect(barFn, barArg, 115 + i * 36, 320, 22, 30 + (i * 19) % 140, OPS.fill);
    pushRect(barFn, barArg, 115 + i * 36, 320, 22, 30 + (i * 19) % 140, OPS.stroke);
    pushLine(barFn, barArg, 126 + i * 36, 316, 126 + i * 36, 320);
  }
  const barM = geo.measure({ fnArray: barFn, argsArray: barArg }, OPS, BASE_TF);
  const barA = inkDetect.assess(page, { pathOps: barM.paths.length, imageOps: 0 }, { geometry: barM });
  check('negative: vector bar chart does NOT trigger handwriting', barA.needsRecognition === false && barA.hasHandwriting === false, JSON.stringify(barA));

  // 2. Scatter plot with 40 ticks + 40 data markers (filled circles, closed diamonds, stroked '+' crosses) + trendline
  const scatFn = [];
  const scatArg = [];
  pushLine(scatFn, scatArg, 100, 300, 520, 300);
  pushLine(scatFn, scatArg, 100, 300, 100, 520);
  for (let i = 0; i < 20; i++) {
    pushLine(scatFn, scatArg, 110 + i * 20, 296, 110 + i * 20, 300);
    pushLine(scatFn, scatArg, 96, 310 + i * 10, 100, 310 + i * 10);
  }
  for (let i = 0; i < 20; i++) {
    const cx = 120 + ((i * 37) % 360);
    const cy = 320 + ((i * 29) % 170);
    // closed diamond marker
    pushPolygon(scatFn, scatArg, cx, cy, 4, 4, OPS.stroke);
    // filled square marker
    pushRect(scatFn, scatArg, cx + 6, cy + 4, 5, 5, OPS.fill);
    // '+' cross marker as 2-subpath stroked path
    scatFn.push(OPS.constructPath, OPS.stroke);
    scatArg.push([[OPS.moveTo, OPS.lineTo, OPS.moveTo, OPS.lineTo], [cx - 3, cy - 8, cx + 3, cy - 8, cx, cy - 11, cx, cy - 5], null], []);
  }
  pushLine(scatFn, scatArg, 110, 330, 500, 480); // regression line
  const scatM = geo.measure({ fnArray: scatFn, argsArray: scatArg }, OPS, BASE_TF);
  const scatA = inkDetect.assess(page, { pathOps: scatM.paths.length, imageOps: 0 }, { geometry: scatM });
  check('negative: scatter plot with 40 ticks and 60 data markers does NOT trigger', scatA.needsRecognition === false && scatA.hasHandwriting === false, JSON.stringify(scatA));

  // 3. Circuit diagram: orthogonal multi-bend wires, dashed bus lines, IC boxes, circles, 6 identical resistor zigzags, filled arrowheads
  const cirFn = [];
  const cirArg = [];
  // Orthogonal L/U/Z-bend wires
  for (let i = 0; i < 12; i++) {
    const x = 120 + i * 30;
    const y = 340 + (i % 3) * 40;
    cirFn.push(OPS.constructPath, OPS.stroke);
    cirArg.push([[OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo],
      [x, y, x + 20, y, x + 20, y + 18, x + 42, y + 18, x + 42, y + 6, x + 55, y + 6], null], []);
  }
  // Dashed ground / bus connectors
  cirFn.push(OPS.save, OPS.setDash);
  cirArg.push([], [[5, 3], 0]);
  for (let i = 0; i < 8; i++) pushCursiveBezier(cirFn, cirArg, 120 + i * 40, 460, 32, 10, 4, { roundCap: false });
  cirFn.push(OPS.restore);
  cirArg.push([]);
  // 6 identical resistor zigzags (uniform size & segment count, curves=0)
  for (let i = 0; i < 6; i++) {
    const rx = 140 + i * 45;
    const ry = 400;
    cirFn.push(OPS.constructPath, OPS.stroke);
    cirArg.push([
      [OPS.moveTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo, OPS.lineTo],
      [rx, ry, rx + 4, ry + 6, rx + 8, ry - 6, rx + 12, ry + 6, rx + 16, ry - 6, rx + 20, ry + 6, rx + 24, ry - 6, rx + 28, ry],
      null,
    ], []);
  }
  // IC chips & voltage source circles
  for (let i = 0; i < 4; i++) {
    pushRect(cirFn, cirArg, 140 + i * 90, 320, 44, 30, OPS.stroke);
    pushPolygon(cirFn, cirArg, 160 + i * 90, 480, 18, 16, OPS.stroke);
  }
  const cirM = geo.measure({ fnArray: cirFn, argsArray: cirArg }, OPS, BASE_TF);
  const cirA = inkDetect.assess(page, { pathOps: cirM.paths.length, imageOps: 0 }, { geometry: cirM });
  check('negative: circuit diagram (wires, dashed bus, IC boxes, circles, resistors) does NOT trigger',
    cirA.needsRecognition === false && cirA.hasHandwriting === false, JSON.stringify(cirA));

  // 4. Table: horizontal & vertical rules + rectangular cells
  const tblFn = [];
  const tblArg = [];
  for (let r = 0; r < 6; r++) {
    pushLine(tblFn, tblArg, 80, 300 + r * 24, 520, 300 + r * 24);
    for (let c = 0; c < 5; c++) pushRect(tblFn, tblArg, 80 + c * 88, 300 + r * 24, 88, 24, OPS.stroke);
  }
  for (let c = 0; c <= 5; c++) pushLine(tblFn, tblArg, 80 + c * 88, 300, 80 + c * 88, 444);
  const tblM = geo.measure({ fnArray: tblFn, argsArray: tblArg }, OPS, BASE_TF);
  const tblA = inkDetect.assess(page, { pathOps: tblM.paths.length, imageOps: 0 }, { geometry: tblM });
  check('negative: vector table does NOT trigger handwriting', tblA.needsRecognition === false && tblA.hasHandwriting === false, JSON.stringify(tblA));

  // 5. Hatched fill: 30 parallel diagonal lines inside a rectangle
  const hatchFn = [];
  const hatchArg = [];
  pushRect(hatchFn, hatchArg, 120, 320, 240, 120, OPS.stroke);
  for (let i = 0; i < 30; i++) {
    pushLine(hatchFn, hatchArg, 120 + i * 8, 320, 150 + i * 8, 440);
  }
  const hatchM = geo.measure({ fnArray: hatchFn, argsArray: hatchArg }, OPS, BASE_TF);
  const hatchA = inkDetect.assess(page, { pathOps: hatchM.paths.length, imageOps: 0 }, { geometry: hatchM });
  check('negative: hatched fill does NOT trigger handwriting', hatchA.needsRecognition === false && hatchA.hasHandwriting === false, JSON.stringify(hatchA));

  // 6. Geometric figures & arrow-and-box flowchart
  const geomFn = [];
  const geomArg = [];
  for (let i = 0; i < 8; i++) {
    const cx = 140 + (i % 4) * 90;
    const cy = 350 + Math.floor(i / 4) * 90;
    pushPolygon(geomFn, geomArg, cx, cy, 24, 3 + (i % 5), OPS.stroke); // triangles, squares, pentagons, hexagons
    pushPolygon(geomFn, geomArg, cx + 38, cy, 5, 3, OPS.fill); // filled arrowheads
    pushLine(geomFn, geomArg, cx + 24, cy, cx + 38, cy);
  }
  // Straight horizontal divider rule (wide, thin)
  pushLine(geomFn, geomArg, 72, 520, 540, 520);
  const geomM = geo.measure({ fnArray: geomFn, argsArray: geomArg }, OPS, BASE_TF);
  const geomA = inkDetect.assess(page, { pathOps: geomM.paths.length, imageOps: 0 }, { geometry: geomM });
  check('negative: geometric figures and arrow-and-box flowchart do NOT trigger', geomA.needsRecognition === false && geomA.hasHandwriting === false, JSON.stringify(geomA));

  // 7. Multi-curve round-cap vector highlighter swipes (lineWidth=13pt, w=97..266pt, shallow centerline h=4..8.5pt, curves=14..32)
  const hlFn = [];
  const hlArg = [];
  const pushHighlighterSwipe = (x0, y0, width, wobble, segs, lw = 13.09) => {
    const ops = [OPS.moveTo];
    const coords = [x0, y0];
    const step = width / segs;
    for (let i = 0; i < segs; i++) {
      const sx = x0 + i * step;
      const dy = (i % 2 === 0 ? 1 : -1) * wobble;
      ops.push(OPS.curveTo);
      coords.push(sx + step * 0.3, y0 + dy, sx + step * 0.7, y0 - dy * 0.8, sx + step, y0 + (i % 3 === 0 ? 0.6 : -0.5));
    }
    // Slight double-back return stroke (common in tablet highlighter exports, raises arcLen/chordLen > 1.2)
    ops.push(OPS.curveTo, OPS.curveTo);
    coords.push(x0 + width * 0.7, y0 + wobble, x0 + width * 0.4, y0 - wobble, x0 + width * 0.2, y0 + 0.5,
      x0 + width * 0.15, y0 - wobble, x0 + width * 0.05, y0 + wobble, x0, y0);
    hlFn.push(OPS.setLineCap, OPS.setLineWidth, OPS.constructPath, OPS.stroke);
    hlArg.push([1], [lw], [ops, coords, null], []);
  };
  // Two highlighter swipes away from typed lines (must still be rejected by ribbon thickness geometry!)
  pushHighlighterSwipe(90, 420, 240, 4.0, 24, 13.09);
  pushHighlighterSwipe(100, 395, 160, 3.5, 16, 13.09);
  // Two highlighter swipes directly over typed text lines (y_vp ~ 106..132 -> y_pdf ~ 660..686)
  pushHighlighterSwipe(76, 680, 220, 3.0, 18, 12.0);
  pushHighlighterSwipe(76, 654, 180, 2.5, 14, 12.0);
  const hlM = geo.measure({ fnArray: hlFn, argsArray: hlArg }, OPS, BASE_TF);
  const hlA = inkDetect.assess(page, { pathOps: hlM.paths.length, imageOps: 0 }, { geometry: hlM });
  check('negative: multi-curve round-cap vector highlighter swipes do NOT trigger handwriting',
    hlA.needsRecognition === false && hlA.hasHandwriting === false, JSON.stringify(hlA));
}

function bookModeSelectionAndSummaryTests() {
  const p1 = typedBookPage(1);
  p1.ink = inkDetect.assess(p1, { pathOps: 2, imageOps: 0 });

  // Page 2: typed book page with 5-stroke vector cursive handwriting in margin (mixed: 'paths')
  const p2 = typedBookPage(2);
  const fn = [];
  const arg = [];
  for (let i = 0; i < 5; i++) pushCursiveBezier(fn, arg, 415 + (i % 2) * 55, 620 - Math.floor(i / 2) * 18, 48, 12, 5);
  p2.ink = inkDetect.assess(p2, { pathOps: 5, imageOps: 0 }, { geometry: geo.measure({ fnArray: fn, argsArray: arg }, OPS, BASE_TF) });

  // Page 3: typed book page with /Ink annotation handwriting (mixed: 'annotation-ink')
  const p3 = typedBookPage(3);
  p3.ink = inkDetect.assess(p3, { pathOps: 2, imageOps: 0 }, {
    annotationInk: geo.inkAnnotations([{
      subtype: 'Ink',
      rect: [0, 0, W, H],
      inkLists: [
        [{ x: 420, y: 620 }, { x: 450, y: 628 }, { x: 475, y: 618 }],
        [{ x: 422, y: 600 }, { x: 455, y: 608 }, { x: 480, y: 598 }],
        [{ x: 425, y: 580 }, { x: 458, y: 586 }, { x: 482, y: 578 }],
        [{ x: 428, y: 560 }, { x: 460, y: 566 }, { x: 485, y: 558 }],
      ],
    }], BASE_TF),
  });

  // Page 4: typed book page with plain untexted figure image (mixed: 'image', hasHandwriting: false)
  const p4 = { pageNumber: 4, width: W, height: H, aspectRatio: W / H, lines: [typedLine('Figure 4.1 Diagram', 72, 80, 140)], wordCount: 3 };
  p4.lines.push(typedLine('See caption below', 72, 100, 140));
  p4.wordCount = 6;
  p4.ink = inkDetect.assess(p4, { pathOps: 0, imageOps: 1 }, { geometry: { images: [{ x: 72, y: 180, w: 460, h: 420 }], paths: [], pathsMeasured: true } });

  // Page 5: typed book page with mixed: 'image' explicitly tagged hasHandwriting: true (e.g., by raster pixel-detector)
  const p5 = { pageNumber: 5, width: W, height: H, aspectRatio: W / H, lines: p4.lines.slice(), wordCount: 6 };
  p5.ink = inkDetect.assess(p5, { pathOps: 0, imageOps: 1 }, { geometry: { images: [{ x: 72, y: 180, w: 460, h: 420 }], paths: [], pathsMeasured: true } });
  p5.ink.hasHandwriting = true;

  const p6 = typedBookPage(6);
  p6.ink = inkDetect.assess(p6, { pathOps: 2, imageOps: 0 });

  check('metadata: assess() sets handwriting metadata on all page types',
    p1.ink.hasHandwriting === false && p1.ink.handwritingSource === null && p1.ink.handwritingConfidence === 0 && Array.isArray(p1.ink.handwritingBoxes)
    && p2.ink.mixed === 'paths' && p2.ink.hasHandwriting === true && p2.ink.handwritingSource === 'vector-strokes' && p2.ink.handwritingConfidence > 0.6 && p2.ink.handwritingBoxes.length === 1
    && p3.ink.mixed === 'annotation-ink' && p3.ink.hasHandwriting === true && p3.ink.handwritingSource === 'annotation-ink' && p3.ink.handwritingConfidence >= 0.72 && p3.ink.handwritingBoxes.length === 1
    && p4.ink.mixed === 'image' && p4.ink.hasHandwriting === false && p4.ink.handwritingSource === null,
    JSON.stringify({ p2: p2.ink, p3: p3.ink, p4: p4.ink }));

  const doc = {
    numPages: 6,
    pages: [p1, p2, p3, p4, p5, p6],
    pageCache: new Map([p1, p2, p3, p4, p5, p6].map((p) => [p.pageNumber, p])),
  };

  // Book mode: picks mixed:'paths' (p2), mixed:'annotation-ink' (p3), and mixed:'image' with hasHandwriting:true (p5), skips plain mixed:'image' (p4)!
  const bookPicked = inkDetect.selectForReading(doc, 1, 6, {});
  check('selectForReading (book mode): selects mixed/paths, annotation-ink, and hasHandwriting image; skips plain figure image',
    bookPicked.join() === '2,3,5' && p4.ink.passedOver === true && p2.ink.passedOver === false,
    JSON.stringify({ bookPicked, p2Over: p2.ink.passedOver, p4Over: p4.ink.passedOver }));

  // Slide mode still selects all 4 mixed candidates
  const slidePicked = inkDetect.selectForReading(doc, 1, 6, { slides: true });
  check('selectForReading (slide mode): selects all mixed candidates', slidePicked.join() === '2,3,4,5', slidePicked.join());

  // inkSummary tracks handwriting page count while keeping existing summary fields exact
  const sum = inkSummary.summarise(doc);
  check('inkSummary: counts handwriting pages without altering class totals or verdict',
    sum.pages === 6 && sum.known === 6 && sum.typed === 2 && sum.mixed === 4 && sum.handwriting === 3 && inkSummary.verdict(sum) === 'mixed',
    JSON.stringify(sum));
}

async function realPdfJsIntegrationTests() {
  ['span-format', 'math-glyphs', 'math-tex', 'font-decoder', 'page-rules', 'math-line', 'formula-builder', 'column-layout',
    'line-builder', 'invisible-text', 'line-kinds', 'page-kind', 'pdf-loader']
    .forEach((m) => src('pdf', `${m}.js`));

  const buildPdf = (pageDefs) => {
    const objs = [];
    const add = (s) => objs.push(s) && objs.length;
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const kids = [];
    for (const def of pageDefs) {
      const c = add(`<< /Length ${def.ops.length} >>\nstream\n${def.ops}\nendstream`);
      const annotRefs = [];
      for (const a of def.annots || []) annotRefs.push(add(a));
      const annotStr = annotRefs.length ? ` /Annots [${annotRefs.map((r) => `${r} 0 R`).join(' ')}]` : '';
      kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${f1} 0 R >> >> /Contents ${c} 0 R${annotStr} >>`));
    }
    objs[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
    let out = '%PDF-1.4\n';
    const offs = [];
    objs.forEach((o, i) => {
      offs.push(out.length);
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };

  const typedBody = Array.from({ length: 6 }, (_, i) =>
    `BT /F1 12 Tf 1 0 0 1 72 ${700 - i * 24} Tm (The fundamental theorem links differentiation and integration.) Tj ET`
  ).join('\n');

  // Page 1: typed book page + 5 cursive bezier stylus strokes in right margin
  const cursiveOps = ['1.5 w 1 J 1 j'];
  for (let i = 0; i < 5; i++) {
    const x0 = 420 + (i % 2) * 58;
    const y0 = 640 - Math.floor(i / 2) * 18;
    let s = `${x0} ${y0} m`;
    for (let k = 0; k < 5; k++) {
      const sx = x0 + k * 10;
      const up = k % 2 === 0 ? 1 : -1;
      s += ` ${(sx + 3).toFixed(1)} ${(y0 + up * 7).toFixed(1)} ${(sx + 7).toFixed(1)} ${(y0 - up * 6).toFixed(1)} ${(sx + 10).toFixed(1)} ${(y0 + (k % 3 === 0 ? 1.5 : -1)).toFixed(1)} c`;
    }
    cursiveOps.push(`${s} S`);
  }

  // Page 2: typed book page + PDF /Ink annotation with full-page Rect and tight InkList margin note
  const inkAnnot = '<< /Type /Annot /Subtype /Ink /Rect [0 0 612 792] /InkList ['
    + '[430 660 448 668 465 658 482 666] '
    + '[432 642 452 650 470 640 488 648] '
    + '[434 624 454 632 472 622 490 630] '
    + '[436 606 456 614 474 604 492 612] '
    + '[120 120 120.4 120.3]'
    + '] >>';

  // Page 3: typed book page + vector bar chart (hard negative through real PDF.js)
  const chartOps = ['1 w 0 J 100 320 m 480 320 l S 100 320 m 100 480 l S'];
  for (let i = 0; i < 8; i++) {
    chartOps.push(`${115 + i * 40} 320 24 ${35 + i * 14} re f`);
    chartOps.push(`${115 + i * 40} 320 24 ${35 + i * 14} re S`);
  }

  const buf = buildPdf([
    { ops: `${typedBody}\n${cursiveOps.join('\n')}` },
    { ops: typedBody, annots: [inkAnnot] },
    { ops: `${typedBody}\n${chartOps.join('\n')}` },
  ]);
  const parsed = await globalThis.PDFStudy.pdfLoader.loadPdfDocument(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
  const [pg1, pg2, pg3] = parsed.pages;

  check('pdf.js e2e: page 1 cursive vector margin note detected as mixed/paths with handwriting metadata',
    pg1.ink.reason === 'mixed' && pg1.ink.mixed === 'paths' && pg1.ink.hasHandwriting === true
    && pg1.ink.handwritingSource === 'vector-strokes' && pg1.ink.readBoxes.length === 1 && pg1.ink.readBoxes[0].x > 400,
    JSON.stringify(pg1.ink));

  check('pdf.js e2e: page 2 /Ink annotation clustered tightly (not full-page rect) and stray dot dropped',
    pg2.ink.reason === 'mixed' && pg2.ink.mixed === 'annotation-ink' && pg2.ink.annotationStrokes === 4
    && pg2.ink.hasHandwriting === true && pg2.ink.handwritingSource === 'annotation-ink'
    && pg2.ink.readBoxes.length === 1 && pg2.ink.readBoxes[0].w < 120 && pg2.ink.readBoxes[0].h < 100,
    JSON.stringify(pg2.ink));

  check('pdf.js e2e: page 3 vector bar chart stays clean has-text with hasHandwriting=false',
    pg3.ink.reason === 'has-text' && pg3.ink.needsRecognition === false && pg3.ink.hasHandwriting === false,
    JSON.stringify(pg3.ink));

  const chosen = inkDetect.selectForReading(parsed, 1, 3, {});
  check('pdf.js e2e: book-mode selectForReading picks pages 1 & 2 and skips chart page 3',
    chosen.join() === '1,2', chosen.join());

  // Fast-lane landscape slide with 32 typed words (16..100) + large embedded raster image (>= 22% of slide)
  const buildSlidePdf = (ops, withImg) => {
    const objs = [];
    const add = (s) => objs.push(s) && objs.length;
    add('<< /Type /Catalog /Pages 2 0 R >>');
    add('');
    const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
    const im = withImg
      ? add(`<< /Type /XObject /Subtype /Image /Width 4 /Height 4 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 48 >>\nstream\n${'A'.repeat(48)}\nendstream`)
      : null;
    const c = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    const xobj = im ? ` /XObject << /Im1 ${im} 0 R >>` : '';
    const pg = add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /Font << /F1 ${f1} 0 R >>${xobj} >> /Contents ${c} 0 R >>`);
    objs[1] = `<< /Type /Pages /Kids [${pg} 0 R] /Count 1 >>`;
    let out = '%PDF-1.4\n';
    const offs = [];
    objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
    const xref = out.length;
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  };
  const slideBullets = [
    'BT /F1 24 Tf 1 0 0 1 48 470 Tm (Electromagnetism Lecture Summary) Tj ET',
    'BT /F1 16 Tf 1 0 0 1 48 410 Tm (Faraday law links changing magnetic flux to induced emf.) Tj ET',
    'BT /F1 16 Tf 1 0 0 1 48 370 Tm (Lenz law gives the polarity opposing the flux change.) Tj ET',
    'BT /F1 16 Tf 1 0 0 1 48 330 Tm (Self inductance stores energy inside the magnetic field.) Tj ET',
  ].join('\n');
  const slideWithImgBuf = buildSlidePdf(`${slideBullets}\nq 400 0 0 340 500 90 cm /Im1 Do Q`, true);
  const slideParsed = await globalThis.PDFStudy.pdfLoader.loadPdfDocument(
    slideWithImgBuf.buffer.slice(slideWithImgBuf.byteOffset, slideWithImgBuf.byteOffset + slideWithImgBuf.byteLength),
    () => {}
  );
  const sp = slideParsed.pages[0];
  check('pdf.js fast-lane: landscape slide with 30+ words recovers stripped large image as mixed/image',
    sp.wordCount > inkDetect.MIXED_MAX_WORDS && sp.wordCount <= inkDetect.SLIDE_MIXED_MAX_WORDS
    && sp.ink.imageOps === 1 && sp.ink.reason === 'mixed' && sp.ink.mixed === 'image' && sp.ink.readBoxes.length === 1,
    JSON.stringify({ wc: sp.wordCount, ink: sp.ink }));
  if (slideParsed.pdfDoc && slideParsed.pdfDoc.destroy) await slideParsed.pdfDoc.destroy();
  if (parsed.pdfDoc && parsed.pdfDoc.destroy) await parsed.pdfDoc.destroy();
}

(async () => {
  geometrySubOpTests();
  inkAnnotationsTests();
  positiveVectorHandwritingTests();
  hardNegativeVectorDiagramTests();
  bookModeSelectionAndSummaryTests();
  await realPdfJsIntegrationTests();
  console.log(`handwriting_vector_fixtures: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.log(`FAIL uncaught: ${(e && e.stack) || e}`);
  process.exit(1);
});
