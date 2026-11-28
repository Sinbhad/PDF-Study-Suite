#!/usr/bin/env node
/**
 * Real Handwriting Detection Benchmark Runner (offline, deterministic, zero npm dependencies).
 *
 * Evaluates BOTH PDF-level detection (inkGeometry + inkDetect + hwStrokeDetect) AND raster bitmap
 * detection (hwDetect + hwPagePrep + hwPrintDetect) across three benchmark tracks:
 *   1. Real open-licensed image corpus (`vendor/hw/detect-corpus/GROUND_TRUTH.json`, train & eval)
 *   2. Real manuscript line-detection corpus (`vendor/hw/corpus-en/`, 27 pages, train & eval)
 *   3. Vector, annotation-ink, composite & clean digital PDFs (`vendor/hw/detect-corpus/pdfs/` +
 *      `samples/*.pdf` + optional `--include-local-negatives` read-only from `tests/corpus/local/`)
 *
 * Usage:
 *   node tools/eval-hw-detect.js [--split=train|eval|all] [--only=sub] [--out=report.json]
 *                                [--include-local-negatives] [--skip-corpus-en] [--skip-pdfs]
 *                                [--skip-images] [--verbose]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { findBrowser, openApp } = require('./eval-browser.js');

const ROOT = path.resolve(__dirname, '..');
const DETECT_DIR = path.join(ROOT, 'vendor', 'hw', 'detect-corpus');
const CORPUS_EN_DIR = path.join(ROOT, 'vendor', 'hw', 'corpus-en');

const args = process.argv.slice(2);
const flags = Object.fromEntries(
  args
    .filter((a) => a.startsWith('--'))
    .map((a) => {
      const i = a.indexOf('=');
      return i < 0 ? [a.slice(2), true] : [a.slice(2, i), a.slice(i + 1)];
    })
);
const splitFilter = flags.split && flags.split !== 'all' ? String(flags.split).toLowerCase() : null;
if (splitFilter && splitFilter !== 'train' && splitFilter !== 'eval') {
  console.error(`Invalid --split=${flags.split}; expected train, eval, or all`);
  process.exit(2);
}

// Load PDF.js + app modules into global PDFStudy namespace (classic dual-export pattern)
globalThis.window = globalThis;
globalThis.pdfjsLib = require(path.join(ROOT, 'vendor', 'pdf.min.js'));
globalThis.pdfjsWorker = require(path.join(ROOT, 'vendor', 'pdf.worker.min.js'));

function loadModules() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const loaded = new Set();
  for (const m of html.matchAll(/<script\s+src="([^"?]+)/g)) {
    const rel = m[1];
    if (rel.startsWith('src/pdf/') || rel.startsWith('src/hw/')) {
      require(path.join(ROOT, rel));
      loaded.add(rel);
    }
  }
  // Load worker-only and newly added classical raster detection modules when present
  const extras = [
    'src/hw/raster.js',
    'src/hw/page-flatten.js',
    'src/hw/rule-strip.js',
    'src/hw/clean.js',
    'src/hw/line-split.js',
    'src/hw/islands.js',
    'src/hw/slant-split.js',
    'src/hw/columns.js',
    'src/hw/hw-detect-prep.js',
    'src/hw/hw-detect-features.js',
    'src/hw/handwriting-detect.js',
    'src/hw/stroke-detect.js',
    'src/hw/print-detect.js',
    'src/hw/page-prep.js',
  ];
  for (const rel of extras) {
    const full = path.join(ROOT, rel);
    if (!loaded.has(rel) && fs.existsSync(full)) {
      require(full);
      loaded.add(rel);
    }
  }
  return globalThis.PDFStudy;
}

const P = loadModules();

/** Decode any JPEG/PNG image via Python Pillow into { rgba, gray, width, height, origW, origH }. */
const PY_DECODE = `
import sys, struct
from PIL import Image, ImageOps
p = sys.argv[1]
max_dim = int(sys.argv[2])
im = ImageOps.exif_transpose(Image.open(p)).convert("RGBA")
ow, oh = im.size
if max_dim > 0 and max(ow, oh) > max_dim:
    sc = max_dim / float(max(ow, oh))
    im = im.resize((max(1, int(round(ow * sc))), max(1, int(round(oh * sc)))), Image.LANCZOS)
w, h = im.size
sys.stdout.buffer.write(struct.pack("<IIII", w, h, ow, oh))
sys.stdout.buffer.write(im.tobytes())
`;

function decodeImage(imgPath, maxDim = 1400) {
  const buf = execFileSync('python', ['-c', PY_DECODE, imgPath, String(maxDim)], {
    maxBuffer: 64 * 1024 * 1024,
  });
  const width = buf.readUInt32LE(0);
  const height = buf.readUInt32LE(4);
  const origW = buf.readUInt32LE(8);
  const origH = buf.readUInt32LE(12);
  const rgba = new Uint8Array(buf.buffer, buf.byteOffset + 16, width * height * 4);
  const gray = P.hwRaster && P.hwRaster.inkGray ? P.hwRaster.inkGray(rgba, width, height) : P.hwRaster.toGray(rgba, width, height);
  return { rgba, gray, width, height, origW, origH };
}

/**
 * Shared headless browser runner for Track C PDF pages that require real raster canvas inspection
 * (`no-text` image pages or `mixed: 'image'` pages). Evaluates them through the exact production
 * `PDFStudy.pdfLoader` + `PDFStudy.hwPipeline.surveyPages` path (real canvas RGBA + maskBoxes +
 * readBoxes) so JPEG/DCTDecode/XObject pages are never left uninspected.
 */
function createBrowserSurveyor() {
  let app = null;
  let initPromise = null;

  async function ensureOpen() {
    if (app) return app;
    if (!initPromise) {
      initPromise = (async () => {
        const exe = findBrowser(flags.browser);
        if (!exe) {
          throw new Error('No Edge/Chrome found for PDF raster survey; pass --browser=<path>');
        }
        app = await openApp({ exe, timeoutMs: 120000, captureEvents: false });
        return app;
      })();
    }
    return initPromise;
  }

  function toServerUrlPath(pdfPath) {
    const abs = path.resolve(pdfPath);
    const rel = path.relative(ROOT, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return '/' + rel.split(path.sep).map(encodeURIComponent).join('/');
  }

  /**
   * Run production `PDFStudy.pdfLoader.loadPdfDocument` + `ensurePagesLoaded` +
   * `PDFStudy.hwPipeline.surveyPages` in headless Chromium/Edge for `pageNums` of `pdfPath`.
   * Returns Map<pageNumber, inkSummary>.
   */
  async function surveyPdfPages(pdfPath, pageNums) {
    const uniq = Array.from(new Set(pageNums)).sort((a, b) => a - b);
    if (!uniq.length) return new Map();
    const client = await ensureOpen();
    const minP = uniq[0];
    const maxP = uniq[uniq.length - 1];
    const urlPath = toServerUrlPath(pdfPath);
    const b64 = urlPath ? null : fs.readFileSync(pdfPath).toString('base64');
    const script = `(async () => {
      let buf;
      const urlPath = ${JSON.stringify(urlPath)};
      if (urlPath) {
        const resp = await fetch(urlPath, { cache: 'no-store' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status + ' fetching ' + urlPath);
        buf = await resp.arrayBuffer();
      } else {
        const raw = atob(${JSON.stringify(b64 || '')});
        const u8 = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) u8[i] = raw.charCodeAt(i);
        buf = u8.buffer;
      }
      const parsed = await PDFStudy.pdfLoader.loadPdfDocument(buf, () => {});
      try {
        if (typeof PDFStudy.pdfLoader.ensurePagesLoaded === 'function') {
          await PDFStudy.pdfLoader.ensurePagesLoaded(parsed, ${minP}, ${maxP}, () => {});
        }
        await PDFStudy.hwPipeline.surveyPages(parsed, ${minP}, ${maxP}, { maxPages: ${maxP - minP + 1} });
        const wanted = ${JSON.stringify(uniq)};
        const out = [];
        for (const pno of wanted) {
          const pg = parsed.pageCache && parsed.pageCache.get(pno);
          const ink = (pg && pg.ink) || null;
          out.push({
            pageNumber: pno,
            hwSurveyed: Boolean(ink && ink.hwSurveyed),
            hasHandwriting: Boolean(ink && ink.hasHandwriting),
            inkKind: (ink && ink.inkKind) || null,
            handwritingConfidence: (ink && ink.handwritingConfidence) || 0,
            handwritingSource: (ink && ink.handwritingSource) || null,
            handwritingBoxes: (ink && ink.handwritingBoxes) || [],
            reason: (ink && ink.reason) || null,
            mixed: (ink && ink.mixed) || null,
            imageOps: (ink && ink.imageOps) || 0,
          });
        }
        return JSON.stringify(out);
      } finally {
        if (parsed && parsed.pdfDoc && typeof parsed.pdfDoc.destroy === 'function') {
          await parsed.pdfDoc.destroy();
        }
        if (parsed && parsed.fastPdfDoc && parsed.fastPdfDoc !== parsed.pdfDoc && typeof parsed.fastPdfDoc.destroy === 'function') {
          await parsed.fastPdfDoc.destroy();
        }
      }
    })()`;
    const rows = JSON.parse(await client.evalJs(script));
    const map = new Map();
    for (const r of rows) map.set(r.pageNumber, r);
    return map;
  }

  function close() {
    if (app) {
      app.close();
      app = null;
    }
    initPromise = null;
  }

  return { surveyPdfPages, close };
}

function boxOverlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Compute share of ground-truth regions hit by >= 1 detected box (overlap >= 15% of smaller box or >= 10% of GT box). */
function regionRecall(gtBoxes, predBoxes, scaleX = 1, scaleY = 1) {
  if (!gtBoxes || !gtBoxes.length) return null;
  const scaledPred = (predBoxes || []).map((b) => ({
    x: b.x * scaleX,
    y: b.y * scaleY,
    w: b.w * scaleX,
    h: b.h * scaleY,
  }));
  let hits = 0;
  for (const g of gtBoxes) {
    const gArea = Math.max(1, g.w * g.h);
    let covered = 0;
    let directHit = false;
    for (const p of scaledPred) {
      const ov = boxOverlap(g, p);
      if (ov <= 0) continue;
      covered += ov;
      const pArea = Math.max(1, p.w * p.h);
      if (ov / Math.min(gArea, pArea) >= 0.25) directHit = true;
    }
    if (directHit || covered / gArea >= 0.10) hits++;
  }
  return { hits, total: gtBoxes.length, pct: hits / gtBoxes.length };
}

/** Run classical raster handwriting detector on a decoded scan/photo image (`darkestChannel: false` matches `hwPipeline.surveyPages`). */
function detectRaster(img, opts) {
  if (P.hwDetect && typeof P.hwDetect.detectPage === 'function') {
    const darkestChannel = Boolean(opts && opts.darkestChannel);
    return P.hwDetect.detectPage({ rgba: img.rgba, width: img.width, height: img.height }, { darkestChannel });
  }
  // Fallback using hwPagePrep + hwPrintDetect when hwDetect module is absent
  const plan = P.hwPagePrep.plan(img.gray, img.width, img.height);
  const hwBoxes = [];
  for (const line of plan.lines || []) {
    if (line.box) hwBoxes.push(line.box);
  }
  const hasHandwriting = !plan.printed && hwBoxes.length > 0;
  return {
    hasHandwriting,
    confidence: hasHandwriting ? 0.7 : 0.1,
    pageKind: plan.printed ? 'printed' : hwBoxes.length ? 'handwritten' : 'blank',
    handwritingBoxes: hasHandwriting ? hwBoxes : [],
    printedBoxes: plan.printed ? hwBoxes : [],
    diagramBoxes: [],
  };
}

function scoreBinary(rows) {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const r of rows) {
    if (r.gt && r.pred) tp++;
    else if (!r.gt && r.pred) fp++;
    else if (!r.gt && !r.pred) tn++;
    else fn++;
  }
  const precision = tp + fp ? tp / (tp + fp) : 1;
  const recall = tp + fn ? tp / (tp + fn) : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const fpr = fp + tn ? fp / (fp + tn) : 0;
  return { n: rows.length, tp, fp, tn, fn, precision, recall, f1, fpr };
}

const pct = (v) => (v == null ? '  n/a ' : `${(v * 100).toFixed(1)}%`.padStart(6));

function printMetricsRow(label, m, extra = '') {
  console.log(
    `  ${label.padEnd(26)} n=${String(m.n).padStart(3)}  TP=${String(m.tp).padStart(2)} FP=${String(m.fp).padStart(2)} TN=${String(m.tn).padStart(2)} FN=${String(m.fn).padStart(2)}  ` +
      `P=${pct(m.precision)}  R=${pct(m.recall)}  F1=${pct(m.f1)}  FPR=${pct(m.fpr)}${extra}`
  );
}

// =========================================================================
// Track A: Real-world Open-Licensed Image Detection Corpus
// =========================================================================
function evalRealImages() {
  const gtPath = path.join(DETECT_DIR, 'GROUND_TRUTH.json');
  if (!fs.existsSync(gtPath)) {
    console.log('[Track A] Skipped: vendor/hw/detect-corpus/GROUND_TRUTH.json not found.');
    return null;
  }
  const gt = JSON.parse(fs.readFileSync(gtPath, 'utf8'));
  const items = (gt.images || []).filter((it) => {
    if (splitFilter && it.split !== splitFilter) return false;
    if (flags.only && !it.file.includes(flags.only)) return false;
    return true;
  });

  const results = [];
  for (const it of items) {
    const imgPath = path.join(DETECT_DIR, it.path);
    if (!fs.existsSync(imgPath)) {
      console.log(`  MISSING: ${it.file}`);
      continue;
    }
    const img = decodeImage(imgPath, 1400);
    const det = detectRaster(img);
    const sx = img.origW / img.width;
    const sy = img.origH / img.height;
    const rr = it.hasHandwriting ? regionRecall(it.regionBoxesPx, det.handwritingBoxes, sx, sy) : null;
    results.push({
      file: it.file,
      split: it.split,
      pageClass: it.pageClass,
      gt: !!it.hasHandwriting,
      pred: !!det.hasHandwriting,
      pageKind: det.pageKind || 'unknown',
      confidence: Number((det.confidence || 0).toFixed(3)),
      hwBoxes: (det.handwritingBoxes || []).length,
      printBoxes: (det.printedBoxes || []).length,
      diagBoxes: (det.diagramBoxes || []).length,
      regionRecall: rr,
    });
  }

  console.log('\n=== Track A: Real Open-Licensed Images (vendor/hw/detect-corpus/images) ===');
  for (const sp of ['train', 'eval', 'all']) {
    if (splitFilter && sp !== splitFilter) continue;
    const sub = sp === 'all' ? results : results.filter((r) => r.split === sp);
    if (!sub.length) continue;
    const m = scoreBinary(sub);
    const regSub = sub.filter((r) => r.regionRecall);
    const regHits = regSub.reduce((s, r) => s + r.regionRecall.hits, 0);
    const regTot = regSub.reduce((s, r) => s + r.regionRecall.total, 0);
    const regStr = regTot ? `  RegRec=${pct(regHits / regTot)} (${regHits}/${regTot})` : '';
    printMetricsRow(`Real Images [${sp}]`, m, regStr);
  }
  console.log('  By class:');
  for (const cls of ['handwritten', 'mixed', 'printed', 'negative']) {
    const sub = results.filter((r) => r.pageClass === cls);
    if (!sub.length) continue;
    const ok = sub.filter((r) => r.gt === r.pred).length;
    const evSub = sub.filter((r) => r.split === 'eval');
    const evOk = evSub.filter((r) => r.gt === r.pred).length;
    const metricName = cls === 'handwritten' || cls === 'mixed' ? 'Recall' : 'Spec';
    console.log(
      `    ${cls.padEnd(14)} total=${ok}/${sub.length} (${pct(ok / sub.length).trim()} ${metricName})` +
        (evSub.length ? `  |  eval=${evOk}/${evSub.length} (${pct(evOk / evSub.length).trim()})` : '')
    );
  }

  const misses = results.filter((r) => r.gt !== r.pred);
  if (misses.length || flags.verbose) {
    console.log(flags.verbose ? '  Per-image details:' : '  Misclassifications:');
    for (const r of flags.verbose ? results : misses) {
      const tag = r.gt === r.pred ? 'OK ' : r.pred ? 'FP!' : 'FN!';
      console.log(
        `    [${tag}] ${r.split.padEnd(5)} ${r.pageClass.padEnd(11)} ${r.file.padEnd(38)} ` +
          `kind=${String(r.pageKind).padEnd(12)} conf=${r.confidence.toFixed(2)} hw=${r.hwBoxes} prt=${r.printBoxes} diag=${r.diagBoxes}`
      );
    }
  }
  return results;
}

// =========================================================================
// Track B: Real Manuscript Corpus (vendor/hw/corpus-en/, 27 pages)
// =========================================================================
function evalCorpusEn() {
  const trPath = path.join(CORPUS_EN_DIR, 'TRANSCRIPTS.json');
  const mfPath = path.join(CORPUS_EN_DIR, 'MANIFEST.json');
  if (!fs.existsSync(trPath) || !fs.existsSync(mfPath)) {
    console.log('\n[Track B] Skipped: vendor/hw/corpus-en/ not found.');
    return null;
  }
  const transcripts = JSON.parse(fs.readFileSync(trPath, 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
  const entries = (manifest.entries || []).filter((e) => {
    if (splitFilter && e.split !== splitFilter) return false;
    if (flags.only && !e.file.includes(flags.only)) return false;
    return true;
  });

  const rows = [];
  for (const e of entries) {
    const imgPath = path.join(CORPUS_EN_DIR, e.file);
    if (!fs.existsSync(imgPath)) continue;
    const img = decodeImage(imgPath, 1600);
    const det = detectRaster(img);
    const plan = P.hwPagePrep.plan(img.gray, img.width, img.height);
    const tr = transcripts[e.file] || {};
    const refLines = Array.isArray(tr.lines) ? tr.lines.length : 0;
    const refBoxes = Array.isArray(tr.lineBoxes)
      ? tr.lineBoxes.map((b) => ({ x: b[0], y: b[1], w: b[2], h: b[3] }))
      : [];
    const planBoxes = (plan.lines || []).map((l) => l.box).filter(Boolean);
    const sx = img.origW / img.width;
    const sy = img.origH / img.height;
    const lr = refBoxes.length ? regionRecall(refBoxes, planBoxes, sx, sy) : null;
    rows.push({
      file: e.file,
      domain: e.domain,
      split: e.split,
      gt: true,
      pred: !!det.hasHandwriting,
      pageKind: det.pageKind,
      confidence: Number((det.confidence || 0).toFixed(3)),
      refLines,
      planLines: (plan.lines || []).length,
      letterheadDropped: (plan.letterhead || []).length,
      planPrinted: !!plan.printed,
      lineBoxRecall: lr,
    });
  }

  console.log('\n=== Track B: Real Historical Manuscripts (vendor/hw/corpus-en/, 27 pages) ===');
  for (const sp of ['train', 'eval', 'all']) {
    if (splitFilter && sp !== splitFilter) continue;
    const sub = sp === 'all' ? rows : rows.filter((r) => r.split === sp);
    if (!sub.length) continue;
    const detOk = sub.filter((r) => r.pred).length;
    const refSum = sub.reduce((s, r) => s + r.refLines, 0);
    const planSum = sub.reduce((s, r) => s + r.planLines, 0);
    const boxHits = sub.reduce((s, r) => s + (r.lineBoxRecall ? r.lineBoxRecall.hits : 0), 0);
    const boxTot = sub.reduce((s, r) => s + (r.lineBoxRecall ? r.lineBoxRecall.total : 0), 0);
    console.log(
      `  Corpus-EN [${sp.padEnd(5)}] pages=${String(sub.length).padStart(2)}  HW-Detect=${detOk}/${sub.length} (${pct(detOk / sub.length).trim()})  ` +
        `PlanLines=${planSum}/${refSum}  LineBoxRecall=${pct(boxTot ? boxHits / boxTot : null)} (${boxHits}/${boxTot})`
    );
  }
  const notable = rows.filter((r) => !r.pred || r.planPrinted || (r.lineBoxRecall && r.lineBoxRecall.pct < 0.75) || flags.verbose);
  if (notable.length) {
    console.log('  Low line-box recall or missed pages:');
    for (const r of notable) {
      const lrStr = r.lineBoxRecall ? `${r.lineBoxRecall.hits}/${r.lineBoxRecall.total} (${pct(r.lineBoxRecall.pct).trim()})` : 'n/a';
      console.log(
        `    ${r.split.padEnd(5)} ${r.file.padEnd(44)} hw=${String(r.pred).padEnd(5)} kind=${String(r.pageKind).padEnd(11)} ` +
          `plan=${String(r.planLines).padStart(2)}/${String(r.refLines).padStart(2)} lhDrop=${r.letterheadDropped} boxRec=${lrStr}`
      );
    }
  }
  return rows;
}

// =========================================================================
// Track C: PDF-Level Vector, Annotation-Ink, Composite & Clean Digital PDFs
// =========================================================================
async function assessPdfPageFull(pdfPath, modeHint, pageRange, surveyor) {
  const buf = fs.readFileSync(pdfPath);
  const u8 = new Uint8Array(buf);
  const parsed = await P.pdfLoader.loadPdfDocument(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), () => {});
  let startP = 1;
  let endP = parsed.numPages;
  if (Array.isArray(pageRange) && pageRange.length >= 2) {
    startP = Math.max(1, Number(pageRange[0]) || 1);
    endP = Math.min(parsed.numPages, Number(pageRange[1]) || parsed.numPages);
  }
  if (typeof P.pdfLoader.ensurePagesLoaded === 'function') {
    await P.pdfLoader.ensurePagesLoaded(parsed, startP, endP, () => {});
  }
  // Also inspect full operator list via PDF.js without maxImageSize stripping for mixed-image diagnostics
  const doc = await globalThis.pdfjsLib.getDocument({ data: u8 }).promise;
  const pageReports = [];
  const needBrowserSurvey = [];
  for (let pno = startP; pno <= endP; pno++) {
    const pg = parsed.pageCache && parsed.pageCache.get(pno);
    if (!pg) continue;
    const fullPage = await doc.getPage(pno);
    const vp = fullPage.getViewport({ scale: 1 });
    const opList = await fullPage.getOperatorList();
    let annots = [];
    try { annots = await fullPage.getAnnotations(); } catch (_e) { annots = []; }
    const geo = P.inkGeometry.measure(opList, globalThis.pdfjsLib.OPS, vp.transform);
    const annInk = P.inkGeometry.inkAnnotations(annots, vp.transform);
    const stats = P.inkDetect.opStats(opList, globalThis.pdfjsLib.OPS);
    const isSlides = modeHint === 'slides' || vp.width / Math.max(1, vp.height) > P.inkDetect.SLIDE_MIN_ASPECT;
    const fullInk = P.inkDetect.assess(pg, stats, { annotationInk: annInk, geometry: geo, slides: isSlides }, { slides: isSlides });

    let predHw = false;
    let source = 'none';
    let boxes = fullInk.handwritingBoxes || fullInk.readBoxes || [];
    let needsRaster = false;
    if (fullInk.hasHandwriting === true) {
      predHw = true;
      source = fullInk.handwritingSource || fullInk.mixed || 'vector';
    } else if (fullInk.reason === 'mixed' && (fullInk.mixed === 'paths' || fullInk.mixed === 'annotation-ink')) {
      predHw = true;
      source = fullInk.mixed;
    } else if (fullInk.reason === 'no-text' && fullInk.needsRecognition) {
      if (geo.pathsMeasured && geo.paths.length && !fullInk.imageOps && P.hwStrokeDetect && P.hwStrokeDetect.clusterHandwritingPaths) {
        const cl = P.hwStrokeDetect.clusterHandwritingPaths(geo.paths, [], { width: vp.width, height: vp.height });
        predHw = !!(cl && cl.triggered);
        source = predHw ? 'vector-only' : 'vector-diagram';
        if (cl && cl.readBoxes) boxes = cl.readBoxes;
      } else {
        needsRaster = true;
      }
    } else if (fullInk.reason === 'mixed' && fullInk.mixed === 'image') {
      needsRaster = true;
    }

    const rep = {
      pageNumber: pno,
      loaderInk: pg.ink,
      fullInk,
      predHw,
      source,
      boxes,
      needsRaster,
    };
    if (needsRaster) needBrowserSurvey.push(rep);
    pageReports.push(rep);
    if (fullPage.cleanup) fullPage.cleanup();
  }
  if (doc.destroy) await doc.destroy();

  if (needBrowserSurvey.length && surveyor) {
    const browserMap = await surveyor.surveyPdfPages(pdfPath, needBrowserSurvey.map((r) => r.pageNumber));
    for (const rep of needBrowserSurvey) {
      const b = browserMap.get(rep.pageNumber);
      if (!b) {
        throw new Error(`Browser survey returned no result for ${path.basename(pdfPath)}#p${rep.pageNumber}`);
      }
      rep.predHw = Boolean(b.hasHandwriting);
      rep.source = b.hwSurveyed
        ? `browser-survey:${b.inkKind || (b.hasHandwriting ? 'handwriting' : 'non-hw')}`
        : `browser-loader:${b.reason || 'none'}${b.mixed ? '/' + b.mixed : ''}`;
      if (Array.isArray(b.handwritingBoxes) && b.handwritingBoxes.length) {
        rep.boxes = b.handwritingBoxes;
      }
      rep.browserSurvey = b;
    }
  }
  return pageReports;
}

async function evalPdfs() {
  const pdfDir = path.join(DETECT_DIR, 'pdfs');
  const mfPath = path.join(pdfDir, 'MANIFEST.json');
  const results = [];
  const publicNegs = [];
  const localNegs = [];
  const surveyor = createBrowserSurveyor();

  try {
    if (fs.existsSync(mfPath)) {
      const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
      const entries = (mf.entries || []).filter((e) => {
        if (splitFilter && e.split !== splitFilter) return false;
        if (flags.only && !e.id.includes(flags.only) && !e.file.includes(flags.only)) return false;
        return true;
      });
      for (const e of entries) {
        const fullPath = path.join(pdfDir, e.file);
        if (!fs.existsSync(fullPath)) continue;
        const pages = await assessPdfPageFull(fullPath, e.mode, null, surveyor);
        const p1 = pages[0];
        const rr = e.hasHandwriting && e.expectedBoxes && e.expectedBoxes.length
          ? regionRecall(e.expectedBoxes, p1.boxes, 1, 1)
          : null;
        const fastLaneLostImg = e.detectionChannel === 'raster-in-pdf' && p1.loaderInk.imageOps === 0 && p1.fullInk.imageOps > 0;
        results.push({
          id: e.id,
          split: e.split,
          pageClass: e.pageClass,
          channel: e.detectionChannel,
          gt: !!e.hasHandwriting,
          pred: !!p1.predHw,
          source: p1.source,
          loaderReason: p1.loaderInk.reason + (p1.loaderInk.mixed ? '/' + p1.loaderInk.mixed : ''),
          fullReason: p1.fullInk.reason + (p1.fullInk.mixed ? '/' + p1.fullInk.mixed : ''),
          fastLaneLostImg,
          regionRecall: rr,
        });
      }
    } else {
      console.log('\n[Track C] Note: vendor/hw/detect-corpus/pdfs/MANIFEST.json not found (run python tools/make-hw-detect-fixtures.py).');
    }

    // Evaluate clean digital public sample PDFs as hard negatives (eval split)
    const sampleFiles = [
      { id: 'sample_class_slides.pdf', path: path.join(ROOT, 'samples', 'sample_class_slides.pdf'), mode: 'slides' },
      { id: 'sample_textbook_chapters.pdf', path: path.join(ROOT, 'samples', 'sample_textbook_chapters.pdf'), mode: 'book' },
    ];
    for (const sf of sampleFiles) {
      if (!fs.existsSync(sf.path)) continue;
      if (flags.only && !sf.id.includes(flags.only)) continue;
      const pages = await assessPdfPageFull(sf.path, sf.mode, null, surveyor);
      for (const p of pages) {
        publicNegs.push({
          id: `${sf.id}#p${p.pageNumber}`,
          split: 'eval',
          pageClass: 'clean-public-pdf',
          gt: false,
          pred: !!p.predHw,
          source: p.source,
          fullReason: p.fullInk.reason + (p.fullInk.mixed ? '/' + p.fullInk.mixed : ''),
        });
      }
    }

    // Optional read-only check on private local digital PDFs (never prints private text or paths)
    if (flags['include-local-negatives']) {
      const localMfPath = path.join(ROOT, 'tests', 'corpus', 'local', 'manifest.json');
      if (fs.existsSync(localMfPath)) {
        const localMf = JSON.parse(fs.readFileSync(localMfPath, 'utf8'));
        let docIdx = 0;
        for (const entry of localMf.entries || []) {
          if (entry.kind !== 'pdf' || !entry.path) continue;
          const pfull = path.resolve(ROOT, entry.path);
          if (!fs.existsSync(pfull)) continue;
          docIdx++;
          const range = Array.isArray(entry.pages) && entry.pages.length >= 2 ? entry.pages : [1, 8];
          const pages = await assessPdfPageFull(pfull, entry.mode || 'book', range, surveyor);
          for (const p of pages) {
            localNegs.push({
              id: `local-doc-${docIdx}#p${p.pageNumber}`,
              split: 'eval',
              pageClass: 'clean-local-pdf',
              gt: false,
              pred: !!p.predHw,
              source: p.source,
              fullReason: p.fullInk.reason + (p.fullInk.mixed ? '/' + p.fullInk.mixed : ''),
            });
          }
        }
      }
    }
  } finally {
    surveyor.close();
  }

  console.log('\n=== Track C: PDF Vector, Annotation-Ink, Composite & Clean Digital PDFs ===');
  for (const sp of ['train', 'eval', 'all']) {
    if (splitFilter && sp !== splitFilter) continue;
    const sub = sp === 'all' ? results : results.filter((r) => r.split === sp);
    if (!sub.length) continue;
    const m = scoreBinary(sub);
    const regSub = sub.filter((r) => r.regionRecall);
    const regHits = regSub.reduce((s, r) => s + r.regionRecall.hits, 0);
    const regTot = regSub.reduce((s, r) => s + r.regionRecall.total, 0);
    const regStr = regTot ? `  RegRec=${pct(regHits / regTot)} (${regHits}/${regTot})` : '';
    printMetricsRow(`PDF Fixtures [${sp}]`, m, regStr);
  }
  if (publicNegs.length) {
    printMetricsRow('Public Digital PDFs [neg]', scoreBinary(publicNegs));
  }
  if (localNegs.length) {
    printMetricsRow('Local Digital PDFs  [neg]', scoreBinary(localNegs));
  }

  const pdfMisses = [...results, ...publicNegs, ...localNegs].filter((r) => r.gt !== r.pred);
  if (pdfMisses.length || flags.verbose) {
    console.log(flags.verbose ? '  Per-PDF details:' : '  PDF Misclassifications:');
    for (const r of flags.verbose ? [...results, ...publicNegs] : pdfMisses) {
      const tag = r.gt === r.pred ? 'OK ' : r.pred ? 'FP!' : 'FN!';
      console.log(
        `    [${tag}] ${String(r.split).padEnd(5)} ${r.id.padEnd(36)} gt=${r.gt ? 'HW ' : 'NEG'} ` +
          `full=${String(r.fullReason || '').padEnd(18)} src=${r.source}`
      );
    }
  }
  const fastLaneIssues = results.filter((r) => r.fastLaneLostImg);
  if (fastLaneIssues.length) {
    console.log(`  [Diagnostic] pdf-loader fast-lane (maxImageSize:1) stripped slide images on ${fastLaneIssues.length} fixture(s): ${fastLaneIssues.map((r) => r.id).join(', ')}`);
  }

  return { fixtures: results, publicNegatives: publicNegs, localNegatives: localNegs };
}

(async () => {
  const report = {
    hasHwDetectModule: Boolean(P.hwDetect && typeof P.hwDetect.detectPage === 'function'),
    trackA: flags['skip-images'] ? null : evalRealImages(),
    trackB: flags['skip-corpus-en'] ? null : evalCorpusEn(),
    trackC: flags['skip-pdfs'] ? null : await evalPdfs(),
  };

  // Combined headline summary on real images + PDF fixtures
  const combined = [
    ...(report.trackA || []),
    ...((report.trackC && report.trackC.fixtures) || []),
    ...((report.trackC && report.trackC.publicNegatives) || []),
  ];
  if (combined.length) {
    console.log('\n=== Combined Detection Summary (Real Images + PDF Fixtures + Public Digital PDFs) ===');
    for (const sp of ['train', 'eval', 'all']) {
      if (splitFilter && sp !== splitFilter) continue;
      const sub = sp === 'all' ? combined : combined.filter((r) => r.split === sp);
      if (sub.length) printMetricsRow(`Combined [${sp}]`, scoreBinary(sub));
    }
  }

  if (flags.out && typeof flags.out === 'string') {
    fs.writeFileSync(flags.out, JSON.stringify(report, null, 2) + '\n', 'utf8');
    console.log(`\nWrote JSON report: ${flags.out}`);
  }
})().catch((err) => {
  console.error(err && err.stack ? err.stack : String(err));
  process.exit(1);
});
