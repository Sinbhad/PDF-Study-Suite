/**
 * Classical bitmap handwriting detector & real-page prep fixtures (Node, 100% deterministic, zero wall-clock checks).
 * Tests `src/hw/handwriting-detect.js` (`PDFStudy.hwDetect`) plus mixed-contrast adaptive rescue, strip-aware
 * line pitch, and all-caps printed letterhead suppression in `clean.js`, `page-prep.js`, and `print-detect.js`.
 * Run: node tests/handwriting_detect_fixtures.js
 */
const path = require('path');
const hw = (f) => require(path.join(__dirname, '..', 'src', 'hw', f));
const detPrep = hw('hw-detect-prep.js');
const detFeat = hw('hw-detect-features.js');
const det = hw('handwriting-detect.js');
const prep = hw('page-prep.js');
const pd = hw('print-detect.js');

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

function makeCanvas(w, h, bg = 248) {
  return { g: new Uint8Array(w * h).fill(bg), w, h };
}

function fillRect(p, x, y, w, h, v) {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(p.w, Math.round(x + w));
  const y1 = Math.min(p.h, Math.round(y + h));
  for (let yy = y0; yy < y1; yy++) {
    const o = yy * p.w;
    for (let xx = x0; xx < x1; xx++) p.g[o + xx] = v;
  }
}

function drawSeg(p, x0, y0, x1, y1, r, v) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 1.5));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    fillRect(p, cx - r, cy - r, 2 * r + 1, 2 * r + 1, v);
  }
}

function drawCircle(p, cx, cy, rad, thick, v) {
  for (let a = 0; a < 360; a++) {
    const th = (a * Math.PI) / 180;
    const x = Math.round(cx + Math.cos(th) * rad);
    const y = Math.round(cy + Math.sin(th) * rad);
    fillRect(p, x - thick, y - thick, thick * 2 + 1, thick * 2 + 1, v);
  }
}

/** Draw one crisp typeset printed text line (separate glyphs, exact baseline & x/cap heights). */
function drawPrintedLine(p, x, baseY, count, xh = 16, ink = 25, allCaps = false, tracking = 1.0) {
  const step = Math.round(xh * 0.92 * tracking);
  for (let k = 0; k < count; k++) {
    if (k % 7 === 6) continue; // word space
    const gx = x + k * step;
    const h = allCaps ? Math.round(xh * 1.25) : (k % 3 === 0 ? Math.round(xh * 1.45) : xh);
    const gw = Math.max(4, Math.round(xh * 0.56));
    const y0 = baseY - h;
    const sw = Math.max(2, Math.round(xh * 0.14));
    // Vary clean upright letter shapes (H, E, O, L, T, n, u)
    const kind = k % 5;
    if (kind === 0) { // H / n
      fillRect(p, gx, y0, sw, h, ink);
      fillRect(p, gx + gw - sw, y0, sw, h, ink);
      fillRect(p, gx, y0 + Math.round(h * 0.45), gw, sw, ink);
    } else if (kind === 1) { // E / F
      fillRect(p, gx, y0, sw, h, ink);
      fillRect(p, gx, y0, gw, sw, ink);
      fillRect(p, gx, y0 + Math.round(h * 0.45), Math.round(gw * 0.8), sw, ink);
      fillRect(p, gx, baseY - sw, gw, sw, ink);
    } else if (kind === 2) { // O / D
      fillRect(p, gx, y0, sw, h, ink);
      fillRect(p, gx + gw - sw, y0, sw, h, ink);
      fillRect(p, gx, y0, gw, sw, ink);
      fillRect(p, gx, baseY - sw, gw, sw, ink);
    } else if (kind === 3) { // L / C
      fillRect(p, gx, y0, sw, h, ink);
      fillRect(p, gx, baseY - sw, gw, sw, ink);
      fillRect(p, gx, y0, gw, sw, ink);
    } else { // T / I
      fillRect(p, gx + Math.round((gw - sw) * 0.5), y0, sw, h, ink);
      fillRect(p, gx, y0, gw, sw, ink);
      fillRect(p, gx, baseY - sw, gw, sw, ink);
    }
  }
}

/** Draw a joined-up cursive handwritten line with organic multi-peak waves, slant, and ascenders/descenders. */
function drawCursiveLine(p, x, baseY, words, xh = 20, ink = 45, strokeR = 1) {
  let cx = x;
  for (let wi = 0; wi < words.length; wi++) {
    const wLen = words[wi];
    const peaks = Math.max(3, Math.round(wLen / (xh * 0.72)));
    let px = cx;
    let py = baseY + ((wi % 3) - 1) * 3;
    for (let k = 0; k < peaks; k++) {
      const nx = cx + Math.round(((k + 1) * wLen) / peaks);
      const midX = Math.round((px + nx) * 0.5 + xh * 0.22); // natural right slant
      const asc = (k + wi) % 4 === 1 ? Math.round(xh * 0.85) : 0;
      const desc = (k + wi) % 5 === 3 ? Math.round(xh * 0.6) : 0;
      const jitter = ((k * 7 + wi * 3) % 7) - 3;
      const topY = baseY - xh - asc + jitter;
      const botY = baseY + desc + ((k * 5 + wi) % 5) - 2;
      drawSeg(p, px, py, midX, topY, strokeR, ink);
      drawSeg(p, midX, topY, nx, botY, strokeR, ink);
      px = nx;
      py = botY;
    }
    cx += wLen + Math.round(xh * 1.1);
  }
}

/** Draw an irregular hand-printed line (separate letters with wandering baseline, height & slant variance). */
function drawHandPrintedLine(p, x, baseY, count, xh = 22, ink = 45) {
  const bJig = [0, 5, -4, 6, -5, 3, -3, 5, -6, 4];
  const hJig = [0, -4, 5, -3, 6, -5, 4, -2, 5, -4];
  const slantJig = [3, -2, 5, 1, -4, 6, 2, -3, 4, -1];
  let cx = x;
  for (let k = 0; k < count; k++) {
    if (k % 6 === 5) { cx += Math.round(xh * 0.8); continue; }
    const by = baseY + bJig[k % 10];
    const h = Math.max(10, xh + hJig[k % 10]);
    const sl = slantJig[k % 10];
    const gw = Math.max(8, Math.round(xh * (0.55 + (k % 3) * 0.14)));
    drawSeg(p, cx + sl, by - h, cx, by, 1, ink);
    drawSeg(p, cx + sl + gw, by - h + (k % 3) - 1, cx + gw, by - (k % 2), 1, ink);
    drawSeg(p, cx + 2, by - Math.round(h * 0.45), cx + gw - 1, by - Math.round(h * 0.52), 1, ink);
    cx += gw + Math.round(xh * (0.35 + (k % 4) * 0.12));
  }
}

function grayToRgba(gray, w, h) {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    out[p] = gray[i];
    out[p + 1] = gray[i];
    out[p + 2] = gray[i];
    out[p + 3] = 255;
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. Contract & empty/edge inputs
// ---------------------------------------------------------------------------
{
  check('exports: PDFStudy.hwDetect API surface and sibling split modules', typeof det.detectPage === 'function' && typeof det.classifyRegion === 'function' && typeof det.isPhotoOrGraphic === 'function' && typeof det.fitLine === 'function' && typeof detPrep.extractComponents === 'function' && typeof detFeat.classifyRegion === 'function');
  const empty = det.detectPage({ gray: new Uint8Array(0), width: 0, height: 0 });
  check('empty input: returns blank, hasHandwriting=false', empty.hasHandwriting === false && empty.pageKind === 'blank' && empty.confidence === 0);
  const blank = makeCanvas(800, 1000, 252);
  const rb = det.detectPage({ gray: blank.g, width: blank.w, height: blank.h });
  check('blank white page: pageKind=blank, hasHandwriting=false', rb.hasHandwriting === false && rb.pageKind === 'blank' && rb.handwritingBoxes.length === 0, JSON.stringify(rb.metrics));
}

// ---------------------------------------------------------------------------
// 2. Cursive handwriting (light paper & inverted dark chalkboard) + RGBA input
// ---------------------------------------------------------------------------
{
  const p = makeCanvas(900, 1100, 248);
  for (let r = 0; r < 8; r++) drawCursiveLine(p, 80, 160 + r * 95, [110, 95, 130, 85, 115], 22, 40, 1);
  const res = det.detectPage({ gray: p.g, width: p.w, height: p.h });
  check('cursive page: detected as handwritten with high confidence', res.hasHandwriting === true && res.pageKind === 'handwritten' && res.confidence >= 0.7 && res.handwritingBoxes.length >= 6, JSON.stringify({ kind: res.pageKind, conf: res.confidence, hw: res.handwritingBoxes.length, pr: res.printedBoxes.length }));

  const rgba = grayToRgba(p.g, p.w, p.h);
  const resRgba = det.detectPage({ rgba, width: p.w, height: p.h });
  check('RGBA input: matches grayscale detection', resRgba.hasHandwriting === true && resRgba.pageKind === 'handwritten' && resRgba.handwritingBoxes.length >= 6);

  // Dark-mode / chalkboard page (light cursive ink on dark background)
  const dark = p.g.map((v) => 255 - v);
  const resDark = det.detectPage({ gray: dark, width: p.w, height: p.h });
  check('inverted dark chalkboard: detected as handwritten', resDark.hasHandwriting === true && resDark.pageKind === 'handwritten' && resDark.metrics.inverted === true, JSON.stringify(resDark.metrics));
}

// ---------------------------------------------------------------------------
// 3. Neat hand-printed notes (separate letters with natural hand variance)
// ---------------------------------------------------------------------------
{
  const p = makeCanvas(900, 1000, 248);
  for (let r = 0; r < 6; r++) drawHandPrintedLine(p, 70, 150 + r * 110, 26, 22, 42);
  const res = det.detectPage({ gray: p.g, width: p.w, height: p.h });
  check('hand-printed notes: detected as handwritten', res.hasHandwriting === true && res.pageKind === 'handwritten' && res.handwritingBoxes.length >= 4, JSON.stringify({ kind: res.pageKind, conf: res.confidence, hw: res.handwritingBoxes.length, pr: res.printedBoxes.length }));
}

// ---------------------------------------------------------------------------
// 4. Clean typeset printed pages (1-col & 2-col) -> ZERO false positives
// ---------------------------------------------------------------------------
{
  const oneCol = makeCanvas(950, 1200, 250);
  for (let r = 0; r < 14; r++) drawPrintedLine(oneCol, 80, 140 + r * 62, 42, 16, 20, false);
  const r1 = det.detectPage({ gray: oneCol.g, width: oneCol.w, height: oneCol.h });
  check('printed 1-column book page: pageKind=printed, hasHandwriting=false', r1.hasHandwriting === false && r1.pageKind === 'printed' && r1.printedBoxes.length >= 10 && r1.handwritingBoxes.length === 0, JSON.stringify({ kind: r1.pageKind, hw: r1.handwritingBoxes.length, pr: r1.printedBoxes.length }));

  const twoCol = makeCanvas(1100, 1100, 250);
  for (let r = 0; r < 11; r++) {
    drawPrintedLine(twoCol, 60, 140 + r * 66, 24, 15, 22, false);
    drawPrintedLine(twoCol, 590, 140 + r * 66, 24, 15, 22, false);
  }
  const r2 = det.detectPage({ gray: twoCol.g, width: twoCol.w, height: twoCol.h });
  check('printed 2-column article page: pageKind=printed, hasHandwriting=false', r2.hasHandwriting === false && r2.pageKind === 'printed' && r2.printedBoxes.length >= 14 && r2.handwritingBoxes.length === 0, JSON.stringify({ kind: r2.pageKind, hw: r2.handwritingBoxes.length, pr: r2.printedBoxes.length }));

  // Dense printed page with slight horizontal ink bleed between adjacent letters on 2 lines -> still printed
  const bled = makeCanvas(950, 1200, 250);
  for (let r = 0; r < 16; r++) drawPrintedLine(bled, 80, 110 + r * 58, 38, 14, 20, false, r === 4 || r === 9 ? 0.66 : 1.0);
  const rBled = det.detectPage({ gray: bled.g, width: bled.w, height: bled.h });
  check('dense printed page with ink-bled lines: pageKind=printed, hasHandwriting=false', rBled.hasHandwriting === false && rBled.pageKind === 'printed' && rBled.printedBoxes.length >= 12, JSON.stringify({ kind: rBled.pageKind, hw: rBled.handwritingBoxes.length, pr: rBled.printedBoxes.length }));
}

// ---------------------------------------------------------------------------
// 5. Mixed pages: printed letterhead + faint ballpoint, filled form, maskBoxes
// ---------------------------------------------------------------------------
{
  // All-caps jet-black printed letterhead + faint thin ballpoint cursive receipt below
  const rcpt = makeCanvas(1000, 1300, 248);
  drawPrintedLine(rcpt, 160, 130, 16, 28, 12, true, 1.05);
  drawPrintedLine(rcpt, 240, 195, 22, 14, 15, true, 1.05);
  drawPrintedLine(rcpt, 200, 255, 20, 16, 15, true, 1.25);
  // Faint ballpoint cursive (intensity ~175 on 248 paper)
  for (let r = 0; r < 5; r++) drawCursiveLine(rcpt, 130, 560 + r * 120, [130, 100, 150, 95], 24, 178, 1);

  const rr = det.detectPage({ gray: rcpt.g, width: rcpt.w, height: rcpt.h });
  check('mixed letterhead + faint ballpoint: pageKind=mixed, separates print & handwriting', rr.hasHandwriting === true && rr.pageKind === 'mixed' && rr.printedBoxes.length >= 2 && rr.handwritingBoxes.length >= 4, JSON.stringify({ kind: rr.pageKind, pr: rr.printedBoxes.length, hw: rr.handwritingBoxes.length }));

  // Same page through page-prep.js: adaptive rescue finds faint ballpoint AND print-detect drops printed letterhead!
  const pl = prep.plan(rcpt.g, rcpt.w, rcpt.h);
  const hwLines = pl.lines.filter((l) => l.box.y > 450);
  const leakedHeader = pl.lines.filter((l) => l.box.y + l.box.h <= 450);
  check('page-prep + print-detect: rescues faint ballpoint & drops all-caps letterhead', pl.printed === false && pl.letterhead.length >= 1 && leakedHeader.length === 0 && hwLines.length >= 5, JSON.stringify({ printed: pl.printed, lh: pl.letterhead.length, leaked: leakedHeader.length, total: pl.lines.length, hwLines: hwLines.length }));

  // Filled worksheet / form: printed prompts interleaved with handwritten cursive entries
  const form = makeCanvas(1000, 1100, 250);
  for (let r = 0; r < 4; r++) {
    const y = 160 + r * 210;
    drawPrintedLine(form, 60, y, 28, 15, 25, false);
    drawCursiveLine(form, 110, y + 80, [130, 110, 140], 22, 55, 1);
  }
  const rf = det.detectPage({ gray: form.g, width: form.w, height: form.h });
  check('filled form: pageKind=mixed with both printed and handwritten boxes', rf.hasHandwriting === true && rf.pageKind === 'mixed' && rf.printedBoxes.length >= 3 && rf.handwritingBoxes.length >= 3, JSON.stringify({ kind: rf.pageKind, pr: rf.printedBoxes.length, hw: rf.handwritingBoxes.length }));

  // Selectable PDF text-layer maskBoxes: masking typed lines leaves ONLY the handwritten margin note
  const slide = makeCanvas(1000, 750, 250);
  const textMasks = [];
  for (let r = 0; r < 5; r++) {
    const y = 130 + r * 85;
    drawPrintedLine(slide, 60, y, 26, 16, 20, false);
    textMasks.push({ x: 52, y: y - 30, w: 430, h: 36 });
  }
  const maskedClean = det.detectPage({ gray: slide.g, width: slide.w, height: slide.h, maskBoxes: textMasks });
  check('maskBoxes on typed-only slide: suppresses all text-layer pixels -> blank', maskedClean.hasHandwriting === false && maskedClean.pageKind === 'blank', JSON.stringify({ kind: maskedClean.pageKind, hw: maskedClean.handwritingBoxes.length }));

  // Add handwritten margin notes to the right of masked typed text
  drawCursiveLine(slide, 560, 220, [120, 110], 22, 40, 1);
  drawCursiveLine(slide, 560, 320, [130, 95], 22, 40, 1);
  const maskedAnnot = det.detectPage({ gray: slide.g, width: slide.w, height: slide.h, maskBoxes: textMasks });
  check('maskBoxes on annotated slide: detects only unmasked margin handwriting', maskedAnnot.hasHandwriting === true && maskedAnnot.handwritingBoxes.length >= 2 && maskedAnnot.handwritingBoxes.every((b) => b.x > 480), JSON.stringify(maskedAnnot.handwritingBoxes));
}

// ---------------------------------------------------------------------------
// 6. Continuous-tone photos, smooth gradients, solid banners, geometric diagrams
// ---------------------------------------------------------------------------
{
  // Smooth continuous-tone gradient + shaded sphere (photo/illustration)
  const photo = makeCanvas(800, 600, 128);
  for (let y = 0; y < photo.h; y++) {
    for (let x = 0; x < photo.w; x++) {
      const grad = 45 + Math.round((150 * x) / photo.w) + Math.round(35 * Math.sin((y / photo.h) * Math.PI));
      const d = Math.hypot(x - 420, y - 300);
      const sphere = d < 160 ? Math.round(50 * Math.cos((d / 160) * Math.PI * 0.5)) : 0;
      photo.g[y * photo.w + x] = Math.max(0, Math.min(255, grad - sphere));
    }
  }
  const rp = det.detectPage({ gray: photo.g, width: photo.w, height: photo.h });
  check('continuous-tone photo/gradient: rejected as diagram/photo, never handwriting', rp.hasHandwriting === false && rp.pageKind === 'diagram' && rp.metrics.isPhoto === true, JSON.stringify(rp.metrics));

  // Solid banners & shaded rectangles
  const banner = makeCanvas(800, 600, 245);
  fillRect(banner, 80, 80, 640, 160, 45);
  fillRect(banner, 120, 300, 560, 180, 110);
  const rban = det.detectPage({ gray: banner.g, width: banner.w, height: banner.h });
  check('solid banners: never classified as handwriting', rban.hasHandwriting === false && rban.handwritingBoxes.length === 0, JSON.stringify({ kind: rban.pageKind, hw: rban.handwritingBoxes.length, dg: rban.diagramBoxes.length }));

  // Geometric diagrams: circle, hollow box, triangle
  const diag = makeCanvas(900, 700, 250);
  drawCircle(diag, 220, 240, 95, 2, 30);
  fillRect(diag, 450, 150, 240, 4, 30);
  fillRect(diag, 450, 330, 240, 4, 30);
  fillRect(diag, 450, 150, 4, 184, 30);
  fillRect(diag, 686, 150, 4, 184, 30);
  drawSeg(diag, 300, 560, 450, 420, 2, 30);
  drawSeg(diag, 450, 420, 600, 560, 2, 30);
  drawSeg(diag, 300, 560, 600, 560, 2, 30);
  const rd = det.detectPage({ gray: diag.g, width: diag.w, height: diag.h });
  check('geometric diagrams (circle, box, triangle): rejected as diagram', rd.hasHandwriting === false && rd.pageKind === 'diagram' && rd.diagramBoxes.length >= 1, JSON.stringify({ kind: rd.pageKind, hw: rd.handwritingBoxes.length, dg: rd.diagramBoxes.length }));
}

// ---------------------------------------------------------------------------
// 7. Blank ruled, grid, and dotted paper templates -> blank, NEVER handwriting
// ---------------------------------------------------------------------------
{
  const ruled = makeCanvas(900, 1100, 250);
  for (let y = 100; y < 1020; y += 55) fillRect(ruled, 40, y, 820, 2, 175);
  fillRect(ruled, 120, 40, 2, 1020, 175);
  const rr = det.detectPage({ gray: ruled.g, width: ruled.w, height: ruled.h });
  check('blank ruled paper: pageKind=blank, hasHandwriting=false', rr.hasHandwriting === false && rr.pageKind === 'blank', JSON.stringify({ kind: rr.pageKind, hw: rr.handwritingBoxes.length }));

  const grid = makeCanvas(900, 1100, 250);
  for (let y = 60; y < 1040; y += 45) fillRect(grid, 40, y, 820, 2, 180);
  for (let x = 60; x < 840; x += 45) fillRect(grid, x, 40, 2, 1020, 180);
  const rg = det.detectPage({ gray: grid.g, width: grid.w, height: grid.h });
  check('blank grid paper: pageKind=blank, hasHandwriting=false', rg.hasHandwriting === false && rg.pageKind === 'blank', JSON.stringify({ kind: rg.pageKind, hw: rg.handwritingBoxes.length }));

  const dotted = makeCanvas(900, 1100, 250);
  for (let y = 80; y < 1020; y += 45) {
    for (let x = 80; x < 820; x += 45) fillRect(dotted, x, y, 3, 3, 150);
  }
  const rdot = det.detectPage({ gray: dotted.g, width: dotted.w, height: dotted.h });
  check('blank dotted paper: pageKind=blank, hasHandwriting=false', rdot.hasHandwriting === false && rdot.pageKind === 'blank', JSON.stringify({ kind: rdot.pageKind, hw: rdot.handwritingBoxes.length }));

  // Handwriting ON ruled paper -> still detected as handwritten!
  for (let r = 0; r < 6; r++) drawCursiveLine(ruled, 145, 150 + r * 110, [120, 95, 140, 85], 20, 45, 1);
  const rhw = det.detectPage({ gray: ruled.g, width: ruled.w, height: ruled.h });
  check('handwriting on ruled paper: detected as handwritten', rhw.hasHandwriting === true && rhw.pageKind === 'handwritten' && rhw.handwritingBoxes.length >= 5, JSON.stringify({ kind: rhw.pageKind, hw: rhw.handwritingBoxes.length }));
}

// ---------------------------------------------------------------------------
// 8. Mixed-contrast dark ink + faint pencil bands & dense narrow-pitch ledger
// ---------------------------------------------------------------------------
{
  const mixedInk = makeCanvas(1000, 1500, 248);
  // Top 4 lines in jet-black fountain pen
  for (let r = 0; r < 4; r++) drawCursiveLine(mixedInk, 100, 140 + r * 85, [130, 100, 140, 90], 22, 18, 2);
  // Bottom 6 lines in faint graphite pencil (intensity ~195 on 248 paper)
  for (let r = 0; r < 6; r++) drawCursiveLine(mixedInk, 100, 620 + r * 95, [130, 110, 130, 95], 22, 195, 1);
  const pl = prep.plan(mixedInk.g, mixedInk.w, mixedInk.h);
  const pencilLines = pl.lines.filter((l) => l.box.y > 540);
  check('page-prep adaptive rescue: recovers faint pencil lines below dark fountain pen', pencilLines.length >= 5, `found ${pencilLines.length}/6 pencil lines (total ${pl.lines.length})`);

  // Dense ledger: 24 tightly spaced cursive rows (pitch ~38px)
  const ledger = makeCanvas(900, 1200, 248);
  for (let r = 0; r < 24; r++) drawCursiveLine(ledger, 100, 110 + r * 40, [95, 85, 110, 80], 14, 55, 1);
  const lp = prep.plan(ledger.g, ledger.w, ledger.h);
  check('page-prep dense ledger: avoids harmonic pitch inflation and separates rows', lp.lines.length >= 18 && lp.medH <= 60, `lines=${lp.lines.length} medH=${lp.medH}`);
}

// ---------------------------------------------------------------------------
// 9. Direct classifyRegion feature checks (including multi-peak cursive & lone hand-printed title safety)
// ---------------------------------------------------------------------------
{
  const p = makeCanvas(700, 200, 250);
  drawCursiveLine(p, 40, 110, [140, 120, 130], 22, 35, 1);
  const cStrokes = [
    { x0: 38, y0: 72, x1: 185, y1: 128, keep: true },
    { x0: 205, y0: 74, x1: 332, y1: 126, keep: true },
    { x0: 350, y0: 70, x1: 486, y1: 130, keep: true },
  ];
  const clsC = det.classifyRegion(cStrokes, { data: p.g, w: p.w, h: p.h }, { x: 35, y: 68, w: 460, h: 66 });
  check('classifyRegion: cursive bitmap triggers multiPeakCount & ligatureRatio', clsC.kind === 'handwriting' && clsC.features.ligatureRatio > 0.25 && clsC.features.multiPeakShare > 0.7 && clsC.features.multiPeakCount >= 2, JSON.stringify(clsC.features));

  const pp = makeCanvas(700, 160, 250);
  drawPrintedLine(pp, 40, 100, 26, 18, 20, true, 1.1);
  const pStrokes = [];
  for (let k = 0; k < 26; k++) {
    if (k % 7 === 6) continue;
    const x0 = 40 + k * Math.round(18 * 0.92 * 1.1);
    pStrokes.push({ x0, y0: 100 - Math.round(18 * 1.25), x1: x0 + Math.round(18 * 0.56), y1: 100, keep: true });
  }
  const clsP = det.classifyRegion(pStrokes, { data: pp.g, w: pp.w, h: pp.h }, { x: 36, y: 74, w: 520, h: 30 });
  check('classifyRegion: all-caps typeset print has low strokeWidthCV & high topUnimodality', clsP.kind === 'print' && clsP.print === true && clsP.features.topUnimodality >= 0.9 && clsP.features.strokeWidthCV <= 0.25, JSON.stringify(clsP.features));

  // Lone print-like title without gray pixel confirmation stays kept in print-detect.js
  const mkRow = (x, base, n, xh) => Array.from({ length: n }, (_, k) => ({
    x0: x + k * Math.round(xh * 0.9),
    x1: x + k * Math.round(xh * 0.9) + Math.round(xh * 0.6),
    y0: base - (k % 3 === 0 ? Math.round(xh * 1.45) : xh),
    y1: base,
    keep: true,
  }));
  const mkCurs = (x, base, words, xh) => Array.from({ length: words }, (_, k) => ({
    x0: x + k * xh * 6,
    x1: x + k * xh * 6 + xh * 5,
    y0: base - xh - (k % 2) * 8,
    y1: base + [0, 6, -5, 8][k % 4],
    keep: true,
  }));
  const rows = [mkRow(280, 120, 16, 30)].concat(Array.from({ length: 7 }, (_, k) => mkCurs(120, 480 + k * 110, 6, 30)));
  const comps = []; const owner = []; const regionOf = new Map();
  const lines = rows.map((sts, i) => {
    const x = Math.min(...sts.map((s) => s.x0)); const y = Math.min(...sts.map((s) => s.y0));
    const b = { x, y, w: Math.max(...sts.map((s) => s.x1)) - x, h: Math.max(...sts.map((s) => s.y1)) - y };
    regionOf.set(`${b.x},${b.y},${b.w},${b.h}`, i);
    for (const s of sts) { comps.push(s); owner.push(i); }
    return { index: i, box: b, regions: [{ box: b }] };
  });
  const rev = pd.review(lines, { comps, owner: Int32Array.from(owner), regionOf, height: 1500 });
  check('print-detect: lone hand-printed title without small print is preserved', rev.letterhead.length === 0 && rev.lines.length === 8);
}

// ---------------------------------------------------------------------------
// 10. Wave 4 regressions: embedded slide photo vs yellow sticky note, 4-row merged serif print,
//     overlapping scatter markers, blank graph book on dark desk & CAD vertical rail label
// ---------------------------------------------------------------------------
{
  // (a) Embedded multi-hue photo/shaded figure on a white slide (with AND without readBoxes)
  const slideW = 1000;
  const slideH = 750;
  const slideRgba = new Uint8ClampedArray(slideW * slideH * 4).fill(255);
  const setPx = (buf, w, x, y, r, g, b) => {
    const p = (y * w + x) * 4;
    buf[p] = r; buf[p + 1] = g; buf[p + 2] = b; buf[p + 3] = 255;
  };
  const photoBox = { x: 520, y: 150, w: 380, h: 320 };
  for (let y = photoBox.y; y < photoBox.y + photoBox.h; y++) {
    for (let x = photoBox.x; x < photoBox.x + photoBox.w; x++) {
      const tx = (x - photoBox.x) / photoBox.w;
      const ty = (y - photoBox.y) / photoBox.h;
      // Multi-hue shaded figure (sky blue top, crimson/amber shaded cell/anatomy center, green base)
      const d = Math.hypot(tx - 0.5, ty - 0.5);
      let r = Math.round(45 + 165 * tx);
      let g = Math.round(90 + 130 * (1 - ty));
      let b = Math.round(180 - 120 * ty);
      if (d < 0.34) {
        const shade = Math.cos((d / 0.34) * Math.PI * 0.5);
        r = Math.round(115 + 125 * shade);
        g = Math.round(38 + 55 * shade);
        b = Math.round(42 + 35 * (1 - shade));
      } else if (ty > 0.72) {
        r = Math.round(35 + 40 * tx);
        g = Math.round(125 + 65 * (1 - tx));
        b = Math.round(50 + 30 * ty);
      }
      setPx(slideRgba, slideW, x, y, r, g, b);
    }
  }
  const rPhotoWithRb = det.detectPage({ rgba: slideRgba, width: slideW, height: slideH, readBoxes: [photoBox] }, { darkestChannel: false, readBoxes: [photoBox] });
  check('embedded slide photo (with readBoxes): rejected as diagram/photo, never handwriting', rPhotoWithRb.hasHandwriting === false && rPhotoWithRb.pageKind === 'diagram' && rPhotoWithRb.handwritingBoxes.length === 0 && rPhotoWithRb.diagramBoxes.length >= 1, JSON.stringify({ kind: rPhotoWithRb.pageKind, hw: rPhotoWithRb.handwritingBoxes.length, dg: rPhotoWithRb.diagramBoxes.length }));

  const rPhotoNoRb = det.detectPage({ rgba: slideRgba, width: slideW, height: slideH }, { darkestChannel: false });
  check('embedded slide photo (without readBoxes): rejected as diagram/photo, never handwriting', rPhotoNoRb.hasHandwriting === false && rPhotoNoRb.handwritingBoxes.length === 0, JSON.stringify({ kind: rPhotoNoRb.pageKind, hw: rPhotoNoRb.handwritingBoxes.length, dg: rPhotoNoRb.diagramBoxes.length }));

  // Positive control: single-hue yellow sticky note with cursive handwriting inside readBoxes -> DETECTED!
  const stickyRgba = new Uint8ClampedArray(slideW * slideH * 4).fill(255);
  const stickyBox = { x: 520, y: 150, w: 380, h: 320 };
  const stickyGray = makeCanvas(slideW, slideH, 255);
  for (let y = stickyBox.y; y < stickyBox.y + stickyBox.h; y++) {
    for (let x = stickyBox.x; x < stickyBox.x + stickyBox.w; x++) {
      setPx(stickyRgba, slideW, x, y, 252, 242, 165); // single-hue pale yellow sticky paper
      stickyGray.g[y * slideW + x] = 242;
    }
  }
  drawCursiveLine(stickyGray, 550, 235, [110, 95, 100], 20, 35, 1);
  drawCursiveLine(stickyGray, 550, 315, [120, 85, 105], 20, 35, 1);
  drawCursiveLine(stickyGray, 550, 395, [105, 115, 90], 20, 35, 1);
  for (let y = stickyBox.y; y < stickyBox.y + stickyBox.h; y++) {
    for (let x = stickyBox.x; x < stickyBox.x + stickyBox.w; x++) {
      const v = stickyGray.g[y * slideW + x];
      if (v < 150) setPx(stickyRgba, slideW, x, y, 25, 35, 120); // blue pen ink on yellow sticky
    }
  }
  const rSticky = det.detectPage({ rgba: stickyRgba, width: slideW, height: slideH, readBoxes: [stickyBox] }, { darkestChannel: false, readBoxes: [stickyBox] });
  check('yellow sticky note with cursive inside readBoxes: detected as handwriting', rSticky.hasHandwriting === true && rSticky.handwritingBoxes.length >= 2, JSON.stringify({ kind: rSticky.pageKind, hw: rSticky.handwritingBoxes.length, dg: rSticky.diagramBoxes.length }));

  // (b) 4-row tightly-leaded B&W serif printed paragraph (descenders + occasional touching letter pair) -> printed
  const multiRow = makeCanvas(900, 500, 250);
  const paraStrokes = [];
  for (let r = 0; r < 4; r++) {
    const baseY = 120 + r * 24; // tight leading (~1.7x x-height) so 4 rows form one cluster
    drawPrintedLine(multiRow, 80, baseY, 34, 14, 20, false, r === 1 ? 0.92 : 1.0);
    // Add occasional descender stem + one touching pair on row 2
    const step = Math.round(14 * 0.92 * (r === 1 ? 0.92 : 1.0));
    for (let k = 0; k < 34; k++) {
      if (k % 7 === 6) continue;
      const gx = 80 + k * step;
      const h = k % 3 === 0 ? Math.round(14 * 1.45) : 14;
      const gw = Math.max(4, Math.round(14 * 0.56));
      if (r === 2 && k === 10) {
        // One touching italic pair (wide component)
        fillRect(multiRow, gx + gw, baseY - 10, step - gw + 2, 3, 20);
        paraStrokes.push({ x0: gx, y0: baseY - h, x1: gx + step + gw, y1: baseY, keep: true });
        k++;
      } else {
        const desc = (k % 9 === 4) ? 5 : 0;
        if (desc) fillRect(multiRow, gx, baseY, 2, desc, 20);
        paraStrokes.push({ x0: gx, y0: baseY - h, x1: gx + gw, y1: baseY + desc, keep: true });
      }
    }
  }
  const clsMulti = det.classifyRegion(paraStrokes, { data: multiRow.g, w: multiRow.w, h: multiRow.h }, { x: 76, y: 96, w: 460, h: 112 });
  check('4-row merged B&W printed paragraph (classifyRegion): classified as print', clsMulti.kind === 'print' && clsMulti.print === true, JSON.stringify({ kind: clsMulti.kind, res: clsMulti.features.baselineResidual, top: clsMulti.features.topBimodality, lig: clsMulti.features.ligatureRatio, sw: clsMulti.features.strokeWidthCV }));
  const rMulti = det.detectPage({ gray: multiRow.g, width: multiRow.w, height: multiRow.h });
  check('4-row tightly-leaded B&W printed paragraph (detectPage): pageKind=printed, hasHandwriting=false', rMulti.hasHandwriting === false && rMulti.pageKind === 'printed' && rMulti.handwritingBoxes.length === 0, JSON.stringify({ kind: rMulti.pageKind, hw: rMulti.handwritingBoxes.length, pr: rMulti.printedBoxes.length }));

  // (c) Overlapping filled & hollow scatter-plot circle markers (inkFill > 0.36) -> diagram, never handwriting
  const scat = makeCanvas(800, 600, 250);
  // Axes
  fillRect(scat, 100, 80, 3, 420, 30);
  fillRect(scat, 100, 500, 580, 3, 30);
  const drawDisc = (p, cx, cy, rad, v) => {
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy <= rad * rad) fillRect(p, cx + dx, cy + dy, 1, 1, v);
      }
    }
  };
  // Tightly clustered overlapping filled discs & hollow circles along a scatter cloud
  const pts = [
    [220, 340, 8, true], [231, 336, 8, true], [242, 342, 7, false], [251, 333, 8, true], [262, 338, 7, true],
    [350, 260, 8, true], [360, 255, 8, false], [371, 261, 8, true], [382, 257, 7, true], [392, 263, 8, false],
    [480, 210, 9, true], [492, 206, 8, true], [503, 212, 8, false], [514, 208, 8, true],
  ];
  for (const [cx, cy, rad, filled] of pts) {
    if (filled) drawDisc(scat, cx, cy, rad, 30);
    else drawCircle(scat, cx, cy, rad, 2, 30);
  }
  const rScat = det.detectPage({ gray: scat.g, width: scat.w, height: scat.h });
  check('overlapping filled & hollow scatter-plot markers: rejected as diagram, hasHandwriting=false', rScat.hasHandwriting === false && rScat.handwritingBoxes.length === 0, JSON.stringify({ kind: rScat.pageKind, hw: rScat.handwritingBoxes.length, dg: rScat.diagramBoxes.length }));

  // (d) Blank graph notebook on dark desk border + CAD schematic with tiny rotated vertical rail label ("V+")
  const graphBook = makeCanvas(900, 1100, 40); // dark desk border
  fillRect(graphBook, 55, 65, 790, 970, 246); // open white graph sheet
  for (let y = 90; y < 1010; y += 28) fillRect(graphBook, 70, y, 760, 1, 165);
  for (let x = 80; x < 820; x += 28) fillRect(graphBook, x, 80, 1, 940, 165);
  // Subtle grid intersections/specks on paper
  for (let k = 0; k < 4; k++) fillRect(graphBook, 200 + k * 140, 200 + k * 170, 4, 4, 90);
  const rGraph = det.detectPage({ gray: graphBook.g, width: graphBook.w, height: graphBook.h });
  check('blank graph notebook on dark desk: hasHandwriting=false', rGraph.hasHandwriting === false && rGraph.handwritingBoxes.length === 0, JSON.stringify({ kind: rGraph.pageKind, hw: rGraph.handwritingBoxes.length, dg: rGraph.diagramBoxes.length }));

  const cad = makeCanvas(900, 700, 250);
  // Op-amp triangle + supply rails + resistor zigzags
  drawSeg(cad, 320, 220, 320, 420, 2, 25);
  drawSeg(cad, 320, 220, 500, 320, 2, 25);
  drawSeg(cad, 320, 420, 500, 320, 2, 25);
  fillRect(cad, 120, 270, 200, 3, 25);
  fillRect(cad, 120, 370, 200, 3, 25);
  fillRect(cad, 500, 320, 220, 3, 25);
  fillRect(cad, 400, 120, 3, 145, 25);
  fillRect(cad, 400, 375, 3, 145, 25);
  // Tiny vertical rotated rail label "V+" (24x37px, narrow vertical orientation w < h)
  drawSeg(cad, 412, 130, 424, 138, 1, 25);
  drawSeg(cad, 412, 146, 424, 138, 1, 25);
  fillRect(cad, 415, 152, 8, 2, 25);
  fillRect(cad, 418, 149, 2, 8, 25);
  const rCad = det.detectPage({ gray: cad.g, width: cad.w, height: cad.h });
  check('CAD schematic with tiny vertical rail label V+: hasHandwriting=false', rCad.hasHandwriting === false && rCad.handwritingBoxes.length === 0, JSON.stringify({ kind: rCad.pageKind, hw: rCad.handwritingBoxes.length, dg: rCad.diagramBoxes.length }));
}

console.log(`handwriting_detect_fixtures: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
