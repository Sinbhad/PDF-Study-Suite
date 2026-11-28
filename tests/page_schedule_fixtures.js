/**
 * When pages are parsed (Node, no PDF.js): src/pdf/page-scheduler.js and src/pdf/parsed-page-cache.js.
 * Pages come back in the order asked for, a page asked for twice while it is parsed is parsed once, a
 * remembered page is not parsed at all, a remembered page is a private copy, a parse error reaches the caller,
 * and without a store or a fingerprint nothing is cached. In Node there are no helper workers: pages are
 * parsed one at a time in page order, exactly as before.
 * Run: node tests/page_schedule_fixtures.js
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const src = (...p) => require(path.join(ROOT, 'src', ...p));

let failed = 0;
let passed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; return; }
  failed++;
  console.log(`FAIL ${name}${detail ? `\n     ${detail}` : ''}`);
}

const store = src('ui', 'doc-store.js');
src('nlp', 'study-keys.js');
const cache = src('pdf', 'parsed-page-cache.js');
const scheduler = src('pdf', 'page-scheduler.js');
const P = globalThis.PDFStudy;
store.configure({ memoryOnly: true });

const tick = () => new Promise((r) => setTimeout(r, 1));
const fakeDoc = (print, numPages) => ({ numPages, fingerprints: [print, null] });

function loadPdfModules() {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  for (const m of html.matchAll(/<script\s+src="([^"?]+)/g)) {
    if (m[1].startsWith('src/pdf/')) require(path.join(ROOT, m[1]));
  }
}

function buildSyntheticPdfWithImages() {
  const objs = [];
  const add = (s) => objs.push(s) && objs.length;
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /AAAAAJ+.SFUI-Regular_wdth_opsz2B9AF4 >>');
  // 2x2 uncompressed RGB Image XObject (h * u = 4 > maxImageSize: 1)
  const img = add(`<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 12 >>\nstream\n${Array(12).fill('A').join('')}\nendstream`);
  const textOp = (font, size, x, y, str, mode = 0) => `BT ${mode ? `${mode} Tr ` : ''}/${font} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${str}) Tj ET`;
  const typedText = 'Typed slide bullet covering cellular transport and membrane gradients across epithelial layers today.';
  const p1 = [
    textOp('F1', 18, 72, 480, typedText),
    textOp('F1', 14, 72, 420, 'Secondary line with plenty of words to stay above mixed threshold.'),
    'q 100 0 0 80 700 400 cm /Im1 Do Q',
    'BT 3 Tr /F2 28 Tf 1 0 0 1 300 320 Tm (handwritten overlay note) Tj ET',
  ].join('\n');
  const p2 = 'q 600 0 0 400 100 70 cm /Im1 Do Q';
  const p3 = [
    textOp('F1', 20, 72, 480, 'Interscalene block landmarks and anatomy'),
    'q 680 0 0 380 100 50 cm /Im1 Do Q',
  ].join('\n');
  const strokes = Array.from({ length: 165 }, (_, i) => `${440 + (i % 15) * 14} ${120 + Math.floor(i / 15) * 16} m ${450 + (i % 15) * 14} ${128 + Math.floor(i / 15) * 16} l S`).join('\n');
  const p4 = [
    textOp('F1', 14, 72, 480, 'Long typed prose block about nerve conduction velocity and myelinated axon saltatory propagation.'),
    textOp('F1', 14, 72, 440, 'Additional typed sentence ensuring word count clearly exceeds fifteen words on this slide.'),
    strokes,
    'q 80 0 0 60 720 400 cm /Im1 Do Q',
  ].join('\n');
  const kids = [];
  for (const ops of [p1, p2, p3, p4]) {
    const c = add(`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> /XObject << /Im1 ${img} 0 R >> >> /Contents ${c} 0 R >>`));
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
}

async function fastLaneTests() {
  loadPdfModules();
  const OPS = {
    save: 1, restore: 2, transform: 3, constructPath: 4, stroke: 5,
    paintImageXObject: 6, setTextRenderingMode: 7, showText: 8, setFont: 9, beginText: 10, setTextMatrix: 11,
  };
  const makePageSpec = (words, hasImg, looseCount) => {
    const text = Array.from({ length: words }, (_, i) => `word${i}`).join(' ');
    const items = words ? [{ str: text, transform: [14, 0, 0, 14, 72, 480], width: words * 40, height: 14, fontName: 'F1' }] : [];
    const fnFast = [];
    const argFast = [];
    for (let i = 0; i < looseCount; i++) {
      const x = 420 + (i % 15) * 14;
      const y = 80 + Math.floor(i / 15) * 14;
      fnFast.push(OPS.constructPath, OPS.stroke);
      argFast.push([[], [], [x, x + 8, y, y + 8]], []);
    }
    const fnFull = fnFast.slice();
    const argFull = argFast.slice();
    if (hasImg) {
      fnFull.push(OPS.save, OPS.transform, OPS.paintImageXObject, OPS.restore);
      argFull.push([], [680, 0, 0, 380, 100, 60], ['Im1', 680, 380], []);
    }
    return { items, fastOps: { fnArray: fnFast, argsArray: argFast }, fullOps: { fnArray: fnFull, argsArray: argFull } };
  };
  const specs = {
    1: makePageSpec(20, true, 0),    // > MIXED_MAX_WORDS typed + image -> fast lane only, no full fallback
    2: makePageSpec(2, true, 0),     // < MIN_WORDS + image -> low words triggers full fallback -> no-text
    3: makePageSpec(6, true, 0),     // <= MIXED_MAX_WORDS + large image -> low words triggers full fallback -> mixed/image
    4: makePageSpec(20, true, 160),  // > MIXED_MAX_WORDS + loose strokes + image -> needsRecognition triggers full fallback
  };

  const docCalls = [];
  const fullOpCalls = [];
  const fastOpCalls = [];
  let fastDestroyed = 0;
  let fastCleanups = 0;
  let fullCleanups = 0;
  let failFastOpen = false;

  const makeFakePdfDoc = (isFast) => ({
    numPages: 4,
    fingerprints: ['fake-fast-lane', null],
    async getOutline() { return []; },
    async getPageLabels() { return null; },
    async getPage(n) {
      const s = specs[n];
      return {
        pageNumber: n,
        commonObjs: { has: () => true, get: () => ({ name: 'Helvetica' }) },
        getViewport: ({ scale }) => ({ width: 960 * scale, height: 540 * scale, viewBox: [0, 0, 960, 540], transform: [1, 0, 0, -1, 0, 540] }),
        getTextContent: async () => ({ items: s.items, styles: {} }),
        getOperatorList: async () => {
          (isFast ? fastOpCalls : fullOpCalls).push(n);
          return isFast ? s.fastOps : s.fullOps;
        },
        getAnnotations: async () => [],
        cleanup() { if (isFast) fastCleanups++; else fullCleanups++; },
      };
    },
    destroy() { if (isFast) fastDestroyed++; },
  });

  const prevLib = globalThis.pdfjsLib;
  const prevStore = P.docStore;
  P.docStore = null;
  globalThis.pdfjsLib = {
    OPS,
    GlobalWorkerOptions: {},
    getDocument(opts) {
      docCalls.push({ maxImageSize: opts.maxImageSize, verbosity: opts.verbosity, fontExtraProperties: opts.fontExtraProperties });
      if (opts.maxImageSize === 1 && failFastOpen) return { promise: Promise.reject(new Error('fast open failed')) };
      return { promise: Promise.resolve(makeFakePdfDoc(opts.maxImageSize === 1)) };
    },
  };

  try {
    const buf = new ArrayBuffer(32);
    const parsed = await P.pdfLoader.loadPdfDocument(buf, () => {});
    const [p1, p2, p3, p4] = parsed.pages;
    check('fast lane opens parse-only doc with maxImageSize: 1 and verbosity: 0',
      docCalls.some((c) => c.maxImageSize === 1 && c.verbosity === 0 && c.fontExtraProperties === true), JSON.stringify(docCalls));
    check('fast lane parses all 4 pages on fastDoc first', fastOpCalls.join() === '1,2,3,4', fastOpCalls.join());
    check('high-word typed page skips fullDoc fallback', !fullOpCalls.includes(1) && p1.wordCount === 20 && p1.ink.needsRecognition === false && p1.ink.reason === 'has-text');
    check('low-word picture page triggers fullDoc fallback for imageOps/no-text', fullOpCalls.includes(2) && p2.ink.needsRecognition === true && p2.ink.reason === 'no-text' && p2.ink.imageOps === 1, JSON.stringify(p2.ink));
    check('low-word mixed/image page triggers fullDoc fallback for readBoxes', fullOpCalls.includes(3) && p3.ink.needsRecognition === true && p3.ink.reason === 'mixed' && p3.ink.mixed === 'image' && p3.ink.readBoxes.length === 1, JSON.stringify(p3.ink));
    check('needsRecognition page with >15 words triggers fullDoc fallback for imageOps', fullOpCalls.includes(4) && p4.ink.needsRecognition === true && p4.ink.mixed === 'paths' && p4.ink.imageOps === 1, JSON.stringify(p4.ink));
    check('fast and fallback pages clean up after parsing', fastCleanups === 4 && fullCleanups === 3, `${fastCleanups}/${fullCleanups}`);

    await parsed.pdfDoc.destroy();
    check('destroying parsed.pdfDoc also destroys the fast parse-only helper doc', fastDestroyed === 1, String(fastDestroyed));

    // If fast lane fails to open, scheduler cleanly falls back to full pdfDoc
    fullOpCalls.length = 0;
    fastOpCalls.length = 0;
    failFastOpen = true;
    const parsedFallback = await P.pdfLoader.loadPdfDocument(new ArrayBuffer(32), () => {});
    check('fast lane open failure falls back cleanly to main pdfDoc',
      parsedFallback.pages.length === 4 && fullOpCalls.join() === '1,2,3,4' && parsedFallback.pages[1].ink.reason === 'no-text');
    await parsedFallback.pdfDoc.destroy();
  } finally {
    globalThis.pdfjsLib = prevLib;
    P.docStore = prevStore;
  }
}

async function realPdfParityTests() {
  const prevWin = globalThis.window;
  const prevLib = globalThis.pdfjsLib;
  const prevWorker = globalThis.pdfjsWorker;
  const prevStore = P.docStore;
  globalThis.window = globalThis;
  globalThis.pdfjsLib = require(path.join(ROOT, 'vendor/pdf.min.js'));
  globalThis.pdfjsWorker = require(path.join(ROOT, 'vendor/pdf.worker.min.js'));
  loadPdfModules();
  P.docStore = null;

  const pdfBuf = buildSyntheticPdfWithImages();
  const abFast = pdfBuf.buffer.slice(pdfBuf.byteOffset, pdfBuf.byteOffset + pdfBuf.byteLength);
  const abFull = abFast.slice(0);
  let parsedFast = null;
  let fullDoc = null;
  try {
    parsedFast = await P.pdfLoader.loadPdfDocument(abFast, () => {});
    await P.pdfLoader.ensurePagesLoaded(parsedFast, 1, parsedFast.numPages, () => {});
    fullDoc = await globalThis.pdfjsLib.getDocument({ data: abFull, fontExtraProperties: true, verbosity: 0 }).promise;
    for (let n = 1; n <= fullDoc.numPages; n++) {
      const fastPage = parsedFast.pageCache.get(n);
      const fullPage = await P.pdfLoader.parseSinglePage(fullDoc, n);
      check(`real PDF parity p${n}: lines match`, JSON.stringify(fastPage.lines) === JSON.stringify(fullPage.lines));
      check(`real PDF parity p${n}: annotations match`, JSON.stringify(fastPage.annotations) === JSON.stringify(fullPage.annotations));
      check(`real PDF parity p${n}: wordCount and kind match`, fastPage.wordCount === fullPage.wordCount && fastPage.kind === fullPage.kind);
      check(`real PDF parity p${n}: ink decision fields match`,
        fastPage.ink.needsRecognition === fullPage.ink.needsRecognition &&
        fastPage.ink.reason === fullPage.ink.reason &&
        fastPage.ink.mixed === fullPage.ink.mixed &&
        JSON.stringify(fastPage.ink.readBoxes) === JSON.stringify(fullPage.ink.readBoxes) &&
        fastPage.ink.pathOps === fullPage.ink.pathOps &&
        fastPage.ink.annotationStrokes === fullPage.ink.annotationStrokes,
        JSON.stringify([fastPage.ink, fullPage.ink]));
      if (n >= 2) {
        check(`real PDF parity p${n}: fallback preserves imageOps (${fullPage.ink.imageOps})`,
          fastPage.ink.imageOps === fullPage.ink.imageOps && fastPage.ink.imageOps === 1, JSON.stringify(fastPage.ink));
      }
    }
    check('real PDF parity: p1 keeps invisible overlay in annotations; p2 no-text, p3 mixed/image, p4 mixed/paths',
      parsedFast.pageCache.get(1).annotations.length === 1 &&
      parsedFast.pageCache.get(2).ink.reason === 'no-text' &&
      parsedFast.pageCache.get(3).ink.mixed === 'image' &&
      parsedFast.pageCache.get(4).ink.mixed === 'paths');
  } finally {
    if (parsedFast && parsedFast.pdfDoc && parsedFast.pdfDoc.destroy) await parsedFast.pdfDoc.destroy();
    if (fullDoc && fullDoc.destroy) await fullDoc.destroy();
    P.docStore = prevStore;
    globalThis.pdfjsLib = prevLib;
    globalThis.pdfjsWorker = prevWorker;
    globalThis.window = prevWin;
  }
}

/** A parser that records the order it was called in and takes a little while per page. */
function parser(log) {
  return async (doc, n) => {
    log.push(n);
    await tick();
    if (n === 13) throw new Error('page 13 cannot be parsed');
    return { pageNumber: n, lines: [{ text: `line on page ${n}` }], wordCount: 4, ink: { reason: 'typed' } };
  };
}

async function renderCancellationTests() {
  loadPdfModules();
  const canvas = { width: 0, height: 0, getContext: () => ({}) };
  let cancelCount = 0;
  const rendered = [];
  let rejectFirst = null;
  let resolveSecond = null;
  const mockDoc = {
    async getPage(n) {
      return {
        getViewport: ({ scale }) => ({ width: 100 * scale, height: 200 * scale }),
        render() {
          rendered.push(n);
          if (n === 1) {
            return {
              promise: new Promise((_res, rej) => { rejectFirst = rej; }),
              cancel() {
                cancelCount++;
                const err = new Error('cancelled');
                err.name = 'RenderingCancelledException';
                rejectFirst(err);
              },
            };
          }
          return {
            promise: new Promise((res) => { resolveSecond = res; }),
            cancel() { cancelCount++; },
          };
        },
      };
    },
  };
  const p1 = P.pdfLoader.renderPageToCanvas(mockDoc, 1, canvas, 1);
  await Promise.resolve();
  const p2 = P.pdfLoader.renderPageToCanvas(mockDoc, 2, canvas, 1);
  await Promise.resolve();
  if (resolveSecond) resolveSecond();
  await Promise.all([p1, p2]);
  check('renderPageToCanvas cancels overlapping render and swallows RenderingCancelledException',
    cancelCount === 1 && rendered.join(',') === '1,2', `${cancelCount}:${rendered.join(',')}`);

  // Stale call superseded while getPage() is still pending skips page.render()
  let releaseSlowGetPage = null;
  const rendered2 = [];
  const docSlow = {
    getPage(n) {
      const pageObj = {
        getViewport: () => ({ width: 50, height: 50 }),
        render() {
          rendered2.push(n);
          return { promise: Promise.resolve(), cancel() {} };
        },
      };
      if (n === 1) return new Promise((res) => { releaseSlowGetPage = () => res(pageObj); });
      return Promise.resolve(pageObj);
    },
  };
  const slow1 = P.pdfLoader.renderPageToCanvas(docSlow, 1, canvas, 1);
  const fast2 = P.pdfLoader.renderPageToCanvas(docSlow, 2, canvas, 1);
  await fast2;
  releaseSlowGetPage();
  await slow1;
  check('renderPageToCanvas skips rendering stale page superseded during getPage()',
    rendered2.join(',') === '2', rendered2.join(','));

  // Destroyed document during render resolves cleanly (no unhandled rejection)
  const destroyedDoc = {
    _transport: { destroyed: true },
    async getPage() { throw new Error('Transport destroyed'); },
  };
  let destroyThrew = false;
  try {
    await P.pdfLoader.renderPageToCanvas(destroyedDoc, 1, canvas, 1);
  } catch (_e) {
    destroyThrew = true;
  }
  check('renderPageToCanvas swallows destroyed-transport errors cleanly', !destroyThrew);
}

async function reliabilityAndCancelTests() {
  loadPdfModules();
  const prevLib = globalThis.pdfjsLib;
  const prevNav = globalThis.navigator;
  const prevStore = P.docStore;
  P.docStore = null;

  try {
    // 1. 80 MB MAX_HELPER_BYTES cap, OOM fallback, and low-RAM guard in scheduler.begin()
    globalThis.pdfjsLib = { OPS: {}, GlobalWorkerOptions: {}, getDocument: () => ({ promise: Promise.resolve(null) }) };
    let slicedOverCap = false;
    const overCapBuf = {
      byteLength: scheduler.MAX_HELPER_BYTES + 1,
      slice() { slicedOverCap = true; return new ArrayBuffer(0); },
    };
    const tokOver = scheduler.begin(overCapBuf);
    check('begin() skips spare copy above 80 MB MAX_HELPER_BYTES without slicing',
      tokOver.spare === null && tokOver.byteLength === scheduler.MAX_HELPER_BYTES + 1 && !slicedOverCap);

    const oomBuf = {
      byteLength: 70 * 1024 * 1024,
      slice() { throw new RangeError('Array buffer allocation failed'); },
    };
    const tokOom = scheduler.begin(oomBuf);
    check('begin() degrades gracefully to spare: null on RangeError OOM copy',
      tokOom.spare === null && tokOom.byteLength === 70 * 1024 * 1024);

    // Low-RAM (<4 GB) skips spare copy for >25 MB files
    Object.defineProperty(globalThis, 'navigator', { value: { deviceMemory: 2, hardwareConcurrency: 4 }, configurable: true });
    let slicedLowRam = false;
    const tokLowRam = scheduler.begin({
      byteLength: 65 * 1024 * 1024,
      slice() { slicedLowRam = true; return new ArrayBuffer(0); },
    });
    check('begin() skips spare copy for 65 MB file on <4 GB RAM device', tokLowRam.spare === null && !slicedLowRam);
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });

    // 70 MB textbook stays within 160 MB HELPER_BYTES_BUDGET (spare + fastDoc = 140 MB -> 0 extra helpers)
    const affordable70MB = Math.max(0, Math.floor(scheduler.HELPER_BYTES_BUDGET / (70 * 1024 * 1024)) - 2);
    check('70 MB textbook budgets 0 extra helpers beyond spare + fastDoc (<=160 MB)', affordable70MB === 0);

    // 2. Destroying main pdfDoc immediately destroys a still-pending helper PDFDocumentLoadingTask
    let helperTaskDestroyed = 0;
    let releaseHelper = null;
    globalThis.pdfjsLib = {
      OPS: {},
      GlobalWorkerOptions: {},
      getDocument() {
        return {
          promise: new Promise((res) => { releaseHelper = res; }),
          destroy() { helperTaskDestroyed++; },
        };
      },
    };
    const mainDoc = { numPages: 10, fingerprints: ['pending-helper', null], destroy() {} };
    scheduler.attach(mainDoc, scheduler.begin(new ArrayBuffer(16)));
    const pendingPage = scheduler.schedule(mainDoc, [1], async () => ({ pageNumber: 1, lines: [], wordCount: 0 }));
    await tick();
    await tick();
    mainDoc.destroy();
    const pendingOutcome = await pendingPage[0].then(() => 'ok', (e) => e && e.name);
    if (releaseHelper) releaseHelper(null);
    check('pdfDoc.destroy() immediately destroys in-flight helper loadingTask and settles queued waiter',
      helperTaskDestroyed === 1 && pendingOutcome === 'AbortError', `${helperTaskDestroyed}:${pendingOutcome}`);

    // 3. schedule(..., { signal }) dequeues unstarted pages without breaking a shared active waiter
    globalThis.pdfjsLib = { OPS: {}, GlobalWorkerOptions: {} }; // main doc only, deterministic 1-by-1 queue
    const cancelDoc = { numPages: 10, fingerprints: ['cancel-q', null], destroy() {} };
    scheduler.attach(cancelDoc, { byteLength: 16, spare: null });
    const parsedLog = [];
    let releaseP1 = null;
    const slowParser = async (_d, n) => {
      parsedLog.push(n);
      if (n === 1) await new Promise((r) => { releaseP1 = r; });
      return { pageNumber: n, lines: [{ text: `p${n}` }], wordCount: 1 };
    };
    const ctrlA = new AbortController();
    const ctrlB = new AbortController();
    const batchA = scheduler.schedule(cancelDoc, [1, 2, 3, 4], slowParser, { signal: ctrlA.signal });
    const batchB = scheduler.schedule(cancelDoc, [2], slowParser, { signal: ctrlB.signal });
    await tick();
    await tick();
    ctrlA.abort();
    if (releaseP1) releaseP1();
    const outcomesA = await Promise.all(batchA.map((p) => p.then(() => 'ok', (e) => e && e.name)));
    const page2FromB = await batchB[0];
    check('schedule() abort rejects caller A with AbortError, skips unshared pages 3 & 4, and keeps shared page 2 for caller B',
      outcomesA.every((o) => o === 'AbortError') &&
      page2FromB && page2FromB.pageNumber === 2 &&
      !parsedLog.includes(3) && !parsedLog.includes(4) &&
      parsedLog.filter((n) => n === 2).length === 1,
      `outcomes=${outcomesA.join(',')} log=${parsedLog.join(',')}`);

    // 4. loadPdfDocument(..., { signal }) aborts loadingTask mid-open and clears spare copy
    let loadTaskDestroyed = 0;
    let sawUseWorkerFetchFalse = false;
    let rejectLoad = null;
    globalThis.pdfjsLib = {
      OPS: {},
      GlobalWorkerOptions: {},
      getDocument(opts) {
        if (opts && opts.useWorkerFetch === false) sawUseWorkerFetchFalse = true;
        return {
          promise: new Promise((_res, rej) => { rejectLoad = rej; }),
          destroy() {
            loadTaskDestroyed++;
            if (rejectLoad) rejectLoad(new Error('Loading aborted'));
          },
        };
      },
    };
    const openCtrl = new AbortController();
    const openPromise = P.pdfLoader.loadPdfDocument(new ArrayBuffer(32), () => {}, { signal: openCtrl.signal });
    openCtrl.abort();
    const openErr = await openPromise.then(() => null, (e) => e);
    check('loadPdfDocument() passes useWorkerFetch: false and aborts loadingTask immediately on signal',
      sawUseWorkerFetchFalse && loadTaskDestroyed === 1 && openErr && openErr.name === 'AbortError',
      `${sawUseWorkerFetchFalse}:${loadTaskDestroyed}:${openErr && openErr.name}`);

    // 5. Large lazy textbook (>35 pages): 12 samples, main-doc page.cleanup(), mid-open cancel destroys pdfDoc,
    //    and ensurePagesLoaded(..., { signal }) cancels mid-scope cleanly
    let bookDestroyed = 0;
    let bookCleanups = 0;
    const bookPagesRead = [];
    const makeLazyBookDoc = (numPages, slowPage) => ({
      numPages,
      fingerprints: ['lazy-book-60', null],
      async getOutline() { return []; },
      async getPageLabels() { return null; },
      async getPage(n) {
        bookPagesRead.push(n);
        if (slowPage && n === slowPage) await tick();
        return {
          pageNumber: n,
          commonObjs: { has: () => true, get: () => ({ name: 'Helvetica' }) },
          getViewport: ({ scale }) => ({ width: 612 * scale, height: 792 * scale, viewBox: [0, 0, 612, 792], transform: [1, 0, 0, -1, 0, 792] }),
          getTextContent: async () => ({ items: [{ str: 'Calculus theorem definition limit continuous function derivative integral proof example', transform: [12, 0, 0, 12, 72, 700], width: 300, height: 12, fontName: 'F1' }], styles: {} }),
          getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
          getAnnotations: async () => [],
          cleanup() { bookCleanups++; },
        };
      },
      destroy() { bookDestroyed++; },
    });
    globalThis.pdfjsLib = {
      OPS: {},
      GlobalWorkerOptions: {},
      getDocument(opts) {
        if (opts && opts.maxImageSize === 1) return { promise: Promise.reject(new Error('force main doc')) };
        return { promise: Promise.resolve(makeLazyBookDoc(60, 0)) };
      },
    };
    const parsedBook = await P.pdfLoader.loadPdfDocument(new ArrayBuffer(64), () => {});
    check('lazy textbook (>35 pages) parses 12 samples, records byteLength, and cleans up main-doc pages',
      parsedBook.isLazy === true && parsedBook.pages.length === 12 && parsedBook.byteLength === 64 && bookCleanups === 12,
      `lazy=${parsedBook.isLazy} samples=${parsedBook.pages.length} bytes=${parsedBook.byteLength} cleanups=${bookCleanups}`);

    // ensurePagesLoaded mid-scope cancel
    const scopeCtrl = new AbortController();
    const seenScopeProgress = [];
    const scopeLoad = P.pdfLoader.ensurePagesLoaded(parsedBook, 1, 10, (_cur, _tot, pNum) => {
      seenScopeProgress.push(pNum);
      if (seenScopeProgress.length === 2) scopeCtrl.abort();
    }, { signal: scopeCtrl.signal });
    const scopeErr = await scopeLoad.then(() => null, (e) => e);
    check('ensurePagesLoaded() stops immediately on signal abort without parsing remaining pages',
      scopeErr && scopeErr.name === 'AbortError' && seenScopeProgress.length <= 2 && !parsedBook.pageCache.has(10),
      `${scopeErr && scopeErr.name}:${seenScopeProgress.join(',')}`);
    await parsedBook.pdfDoc.destroy();
    check('destroying parsedBook.pdfDoc calls underlying destroy()', bookDestroyed === 1);

    // Mid-open cancel during sample parsing destroys the newly resolved pdfDoc
    bookDestroyed = 0;
    const midOpenCtrl = new AbortController();
    const midOpen = P.pdfLoader.loadPdfDocument(new ArrayBuffer(64), (cur) => {
      if (cur === 2) midOpenCtrl.abort();
    }, { signal: midOpenCtrl.signal });
    const midErr = await midOpen.then(() => null, (e) => e);
    check('cancelling loadPdfDocument() during sample parsing destroys pdfDoc and rejects with AbortError',
      midErr && midErr.name === 'AbortError' && bookDestroyed === 1, `${midErr && midErr.name}:${bookDestroyed}`);

    // 6. studyPipeline.buildMaterials caps book-mode ensurePagesLoaded at 25 pages (not full 60-page chapter)
    const pipeline = src('ui', 'study-pipeline.js');
    const prevLoader = P.pdfLoader;
    const prevInputs = P.studyInputs;
    const prevReading = P.studyReading;
    const prevBh = P.bookHierarchy;
    const prevSum = P.summarizer;
    const prevFc = P.flashcardEngine;
    const prevQuiz = P.quizEngine;
    const prevTest = P.testEngine;
    const ensureRanges = [];
    P.pdfLoader = {
      ensurePagesLoaded: async (_parsed, s, e) => { ensureRanges.push([s, e]); return []; },
    };
    P.studyInputs = { loadFlags: async () => {}, bookCardBlocks: () => [], excludedSources: () => [] };
    P.studyReading = { read: async () => ({ changed: false, pending: [] }) };
    P.bookHierarchy = {
      extractScopeTextAsync: async (_parsed, s, e) => ({
        text: 'A limit describes the value a function approaches.',
        didacticBlocks: [],
        blocks: [],
        tables: [],
        lines: [],
        startPage: s,
        endPage: Math.min(e, s + 24),
      }),
    };
    P.summarizer = { summarizeText: () => ({ sentences: [], keyTerms: [], definitions: [] }) };
    P.flashcardEngine = { extractBookFlashcards: () => [] };
    P.quizEngine = { generateQuiz: () => [] };
    P.testEngine = { generateTest: () => ({ sections: [], questions: [], total: 0 }) };
    try {
      const bookState = {
        parsedPdf: { isLazy: true, numPages: 120, pageCache: new Map(), pages: [] },
        activeMode: 'book',
        selectedScope: { id: 'ch-1', title: 'Chapter 1', startPage: 1, endPage: 60 },
        quizCount: 10,
        quizSeed: 0,
        generated: {},
      };
      await pipeline.buildMaterials(bookState, 1, 60, () => {}, {});
      check('studyPipeline.buildMaterials caps lazy book ensurePagesLoaded to 25-page window (1..25, not 1..60)',
        ensureRanges.length === 1 && ensureRanges[0][0] === 1 && ensureRanges[0][1] === 25,
        JSON.stringify(ensureRanges));
    } finally {
      P.pdfLoader = prevLoader;
      P.studyInputs = prevInputs;
      P.studyReading = prevReading;
      P.bookHierarchy = prevBh;
      P.summarizer = prevSum;
      P.flashcardEngine = prevFc;
      P.quizEngine = prevQuiz;
      P.testEngine = prevTest;
    }
  } finally {
    globalThis.pdfjsLib = prevLib;
    Object.defineProperty(globalThis, 'navigator', { value: prevNav, configurable: true });
    P.docStore = prevStore;
  }
}

async function main() {
  // Without a store: one at a time, in page order, nothing remembered
  const realStore = P.docStore;
  P.docStore = null;
  let log = [];
  const doc = fakeDoc('print-a', 20);
  scheduler.attach(doc, scheduler.begin(new ArrayBuffer(8)));
  const pages = await Promise.all(scheduler.schedule(doc, [3, 1, 2], parser(log)));
  check('pages come back in the order asked for', pages.map((p) => p.pageNumber).join() === '3,1,2');
  check('Node: parsed one at a time in the order asked for', log.join() === '3,1,2', log.join());

  // The same page asked for twice while it is parsed: parsed once, both get the same page
  log = [];
  const first = scheduler.schedule(doc, [4, 5], parser(log));
  const second = scheduler.schedule(doc, [5, 6], parser(log));
  const [a5, b5] = await Promise.all([first[1], second[0]]);
  await Promise.all(second);
  check('a page in flight is not parsed twice', log.filter((n) => n === 5).length === 1 && a5 === b5, log.join());

  // A failure reaches the caller; the pages after it are still parsed
  log = [];
  const withError = scheduler.schedule(doc, [12, 13, 14], parser(log));
  const outcome = await Promise.all(withError.map((p) => p.then(() => 'ok', (e) => e.message)));
  check('a parse error rejects that page only', outcome.join('|') === 'ok|page 13 cannot be parsed|ok', outcome.join('|'));
  P.docStore = realStore;

  // With a store, a fingerprint and a parser version: parsed pages are remembered for the next opening
  cache.useVersion('v1');
  log = [];
  const docB = fakeDoc('print-b', 20);
  scheduler.attach(docB, scheduler.begin(new ArrayBuffer(8)));
  await Promise.all(scheduler.schedule(docB, [1, 2, 3], parser(log)));
  await tick();
  const again = fakeDoc('print-b', 20); // the same file opened again
  scheduler.attach(again, scheduler.begin(new ArrayBuffer(8)));
  log = [];
  const back = await Promise.all(scheduler.schedule(again, [1, 2, 3, 4], parser(log)));
  check('reopened: remembered pages are not parsed again', log.join() === '4', log.join());
  check('reopened: the remembered pages are the pages', back.map((p) => p.lines[0].text).join('|') === 'line on page 1|line on page 2|line on page 3|line on page 4');
  back[0].lines.push({ text: 'added later, as reading a picture does' });
  const third = fakeDoc('print-b', 20);
  scheduler.attach(third, scheduler.begin(new ArrayBuffer(8)));
  const fresh = await scheduler.schedule(third, [1], parser([]))[0];
  check('a remembered page is a private copy: later changes are not remembered', fresh.lines.length === 1);

  // A new parser version, another file with the same fingerprint, or no fingerprint: nothing is found
  cache.useVersion('v2');
  log = [];
  const docC = fakeDoc('print-b', 20);
  scheduler.attach(docC, scheduler.begin(new ArrayBuffer(8)));
  await Promise.all(scheduler.schedule(docC, [1], parser(log)));
  check('a new parser version parses afresh', log.join() === '1');
  cache.useVersion('v1');
  log = [];
  const sameId = fakeDoc('print-b', 21); // same fingerprint, another page count: another file
  scheduler.attach(sameId, scheduler.begin(new ArrayBuffer(8)));
  await Promise.all(scheduler.schedule(sameId, [1], parser(log)));
  check('another file with the same fingerprint is not served these pages', log.join() === '1');
  check('no fingerprint: no cache', (await cache.forDocument({ numPages: 3, fingerprints: [null] }, 8)) === null);
  check('too many pages to keep: no cache', (await cache.forDocument(fakeDoc('print-big', cache.MAX_PAGES + 1), 8)) === null);
  cache.useVersion(null);
  check('parser version unknown: no cache', (await cache.forDocument(fakeDoc('print-b', 20), 8)) === null);

  check('Node: nextTask resolves at once', (await Promise.race([scheduler.nextTask().then(() => true), tick().then(() => false)])) === true);

  await fastLaneTests();
  await realPdfParityTests();
  await renderCancellationTests();
  await reliabilityAndCancelTests();

  console.log(`page_schedule_fixtures: ${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
