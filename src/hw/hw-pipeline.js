/**
 * Orchestrates handwriting recognition for a parsed PDF: finds pages needing it, renders each one, sends it to
 * the worker and applies the result to the page lines. An ordinary page goes as one gray bitmap and is read line
 * by line. A canvas page (tiny writing in separate islands, canvas-plan.js) is rendered again enlarged, tile by
 * tile, and read by the tile reader; so is a page the line reader gives up on for having too many pieces.
 * A photographed or scanned page that lies crooked is measured here once (skew-angle.js) and both readers
 * straighten it by that angle; the line reader also reads two columns one after the other (columns.js), so an
 * ordinary page in columns stays with it.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const LOW_CONFIDENCE = 0.6;
  const mod = (key, file) => PDFStudy[key] || (typeof require === 'function' ? require(file) : null);
  const optional = (key, file) => {
    try { return mod(key, file); } catch (_err) { return null; }
  };
  const IDLE_MS = 90000;
  /**
   * Names the reader as a whole: the models, the page preparation and the reading rules in src/hw/. Results
   * remembered between sessions (ui/ocr-cache.js) are kept under it, so change it whenever a page could read
   * differently, and every remembered page is read afresh.
   */
  const READER_VERSION = 'ppocr-v5.2026-11-28';
  const MIXED_MASK_MAX_SHARE = 0.55;
  const SURVEY_WIDTH = 1000;
  const MAX_SURVEY_PAGES = 25;
  const MIXED_IMAGE_MIN_CONF = 0.65;
  const yieldTick = () => new Promise((res) => (typeof setTimeout === 'function' ? setTimeout(res, 0) : res()));
  let sharedClient = null;
  let idleTimer = null;
  let lastRun = Promise.resolve();

  /** Module-level shared client (created lazily; no worker starts until init()). */
  function getClient() {
    if (!sharedClient) sharedClient = mod('hwClient', './hw-client.js').create({});
    return sharedClient;
  }

  function clearIdle() {
    if (idleTimer !== null && typeof clearTimeout === 'function') clearTimeout(idleTimer);
    idleTimer = null;
  }

  /** Release the shared worker after IDLE_MS without another call (never keeps Node alive). */
  function scheduleIdle() {
    clearIdle();
    if (typeof setTimeout !== 'function') return;
    idleTimer = setTimeout(() => { idleTimer = null; dispose(); }, IDLE_MS);
    if (idleTimer && idleTimer.unref) idleTimer.unref();
  }

  /** Release the shared worker. */
  function dispose() {
    clearIdle();
    if (sharedClient) sharedClient.dispose();
    sharedClient = null;
  }

  /**
   * Render a PDF.js page to an RGBA bitmap about `targetWidth` px wide (scale capped at 3).
   * @returns {Promise<{rgba:Uint8ClampedArray,width:number,height:number,scale:number}>}
   */
  async function renderPageBitmap(pdfDoc, pageNumber, targetWidth) {
    const page = await pdfDoc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(3, (targetWidth || 1650) / base.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      return { rgba: img.data, width: canvas.width, height: canvas.height, scale };
    } finally {
      canvas.width = 0;
      canvas.height = 0;
      if (page.cleanup) page.cleanup();
    }
  }

  /**
   * Render a PDF.js page to a gray bitmap about `targetWidth` px wide (scale capped at 3).
   * @returns {Promise<{gray:Uint8Array,width:number,height:number,scale:number}>}
   */
  async function renderPageGray(pdfDoc, pageNumber, targetWidth) {
    const { rgba, width, height, scale } = await renderPageBitmap(pdfDoc, pageNumber, targetWidth);
    const gray = mod('hwRaster', './raster.js').toGray(rgba, width, height);
    return { gray, width, height, scale };
  }

  const getPage = (parsed, n) => (parsed.pageCache && parsed.pageCache.get(n)) || (parsed.pages || []).find((p) => p && p.pageNumber === n);

  const hasText = (result) => result.lines.some((l) => l.regions.some((r) => r.text));

  function loadedPages(parsed) {
    if (!parsed) return [];
    const cache = parsed.pageCache;
    return cache && cache.size ? Array.from(cache.values()) : (parsed.pages || []);
  }

  /** Selectable PDF text lines scaled into survey bitmap pixels so hwDetect ignores typed prose on mixed pages. */
  function typedMaskBoxes(pageObj, scale, width, height) {
    const pad = Math.max(2, Math.round(3 * scale));
    const out = [];
    for (const l of (pageObj && pageObj.lines) || []) {
      if (!l || l.ocr) continue;
      const x0 = Math.max(0, Math.floor((l.x0 || 0) * scale) - pad);
      const y0 = Math.max(0, Math.floor((l.topY || 0) * scale) - pad);
      const x1 = Math.min(width, Math.ceil((l.x1 || 0) * scale) + pad);
      const y1 = Math.min(height, Math.ceil((l.bottomY || 0) * scale) + pad);
      if (x1 > x0 && y1 > y0) out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    return out;
  }

  /** Scale PDF-point ink.readBoxes into survey bitmap pixels for mixed-image photo/figure inspection. */
  function scaleReadBoxes(pageObj, scale, width, height) {
    const boxes = pageObj && pageObj.ink && Array.isArray(pageObj.ink.readBoxes) ? pageObj.ink.readBoxes : [];
    const out = [];
    for (const b of boxes) {
      if (!b || !(b.w > 0) || !(b.h > 0)) continue;
      const x0 = Math.max(0, Math.floor(b.x * scale));
      const y0 = Math.max(0, Math.floor(b.y * scale));
      const x1 = Math.min(width, Math.ceil((b.x + b.w) * scale));
      const y1 = Math.min(height, Math.ceil((b.y + b.h) * scale));
      if (x1 > x0 && y1 > y0) out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
    return out.length ? out : undefined;
  }

  /** Optional hints forwarded from page.ink to hwClient.recognisePage -> hwWorkerCore. */
  function workerHint(pageObj, forceHandwriting) {
    const ink = pageObj && pageObj.ink;
    const out = {};
    if (ink && ink.inkKind) out.inkKind = ink.inkKind;
    if (forceHandwriting) out.forceHandwriting = true;
    if (ink && Array.isArray(ink.handwritingBoxes) && ink.handwritingBoxes.length) {
      out.handwritingBoxes = ink.handwritingBoxes;
      out.boxesInPixels = false;
    }
    return out;
  }

  /** Convert detected bitmap boxes into top-left PDF points, matching ink.readBoxes and vector-detector boxes. */
  function toPdfBoxes(boxes, scale, pageObj, imgW, imgH) {
    const s = scale > 0 ? scale : 1;
    const pageW = (pageObj && pageObj.width > 0) ? pageObj.width : imgW / s;
    const pageH = (pageObj && pageObj.height > 0) ? pageObj.height : imgH / s;
    const out = [];
    for (const b of boxes || []) {
      if (!b || !(b.w > 0) || !(b.h > 0)) continue;
      const x = Math.max(0, Math.min(pageW, b.x / s));
      const y = Math.max(0, Math.min(pageH, b.y / s));
      const w = Math.max(1, Math.min(pageW - x, b.w / s));
      const h = Math.max(1, Math.min(pageH - y, b.h / s));
      const box = { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, w: Math.round(w * 10) / 10, h: Math.round(h * 10) / 10 };
      if (typeof b.confidence === 'number') box.confidence = b.confidence;
      out.push(box);
    }
    return out.sort((a, b) => a.y - b.y || a.x - b.x);
  }

  /** Map hwDetect.detectPage pageKind onto page.ink.inkKind ('handwriting' | 'printed-scan' | 'diagram'). */
  function mapInkKind(det, ink) {
    if ((ink && ink.hasHandwriting) || (det && (det.hasHandwriting || det.pageKind === 'handwritten' || det.pageKind === 'mixed'))) {
      return 'handwriting';
    }
    if (det && det.pageKind === 'printed') return 'printed-scan';
    return 'diagram';
  }

  /**
   * Zero-model classical handwriting survey over untexted or mixed-image pages in [startPage, endPage].
   * Runs purely on-device via PDFStudy.hwDetect.detectPage on a modest (~1000px) canvas render (no worker
   * or ONNX models), yielding between pages and caching results on page.ink (hwSurveyed = true) so each
   * page is inspected at most once.
   */
  async function surveyPages(parsedPdf, startPage, endPage, opts) {
    const o = opts || {};
    const out = { surveyed: 0, handwriting: 0, printed: 0, diagram: 0, cancelled: false };
    const detect = optional('hwDetect', './handwriting-detect.js');
    if (!parsedPdf || !detect || typeof detect.detectPage !== 'function') return out;
    if (!parsedPdf.pdfDoc && typeof o.renderPage !== 'function') return out;
    const signal = o.signal;
    const current = () => !(signal && signal.aborted) && (typeof o.isCurrent !== 'function' || o.isCurrent());
    if (!current()) { out.cancelled = true; return out; }

    const cap = o.maxPages > 0 ? o.maxPages : MAX_SURVEY_PAGES;
    const candidates = loadedPages(parsedPdf)
      .filter((p) => {
        if (!p || !p.ink || p.pageNumber < startPage || p.pageNumber > endPage) return false;
        if (p.ink.hwSurveyed || p.ink.recognised) return false;
        return p.ink.reason === 'no-text' || (p.ink.reason === 'mixed' && p.ink.mixed === 'image');
      })
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .slice(0, cap);

    if (!candidates.length) return out;
    const render = o.renderPage || ((doc, n) => renderPageBitmap(doc, n, SURVEY_WIDTH));

    for (let i = 0; i < candidates.length; i++) {
      if (!current()) { out.cancelled = true; break; }
      const pageObj = candidates[i];
      try {
        const img = await render(parsedPdf.pdfDoc, pageObj.pageNumber, SURVEY_WIDTH);
        if (!current()) { out.cancelled = true; break; }
        if (!img || !(img.width > 0) || !(img.height > 0)) {
          pageObj.ink.hwSurveyed = true;
          continue;
        }
        const scale = img.scale > 0 ? img.scale : (pageObj.width > 0 ? img.width / pageObj.width : 1);
        const isMixed = pageObj.ink.reason === 'mixed';
        const isMixedImage = isMixed && pageObj.ink.mixed === 'image';
        const maskBoxes = isMixed ? typedMaskBoxes(pageObj, scale, img.width, img.height) : undefined;
        const readBoxes = isMixed ? scaleReadBoxes(pageObj, scale, img.width, img.height) : undefined;
        const darkestChannel = !(pageObj.ink && pageObj.ink.imageOps > 0);
        // Prefer rgba over gray so hwDetectPrep computes color saturation and honors darkestChannel
        const detInput = img.rgba
          ? { rgba: img.rgba, width: img.width, height: img.height, maskBoxes, readBoxes }
          : { gray: img.gray, width: img.width, height: img.height, maskBoxes, readBoxes };
        const det = detect.detectPage(detInput, { darkestChannel, readBoxes });
        const ink = pageObj.ink;
        ink.hwSurveyed = true;
        const hadVectorHw = Boolean(ink.hasHandwriting);
        const pdfBoxes = toPdfBoxes(det && det.handwritingBoxes, scale, pageObj, img.width, img.height);
        const detConf = det && typeof det.confidence === 'number' ? det.confidence : 0;
        const rasterHw = Boolean(det && det.hasHandwriting) && (!isMixedImage || (detConf >= MIXED_IMAGE_MIN_CONF && pdfBoxes.length > 0));
        ink.hasHandwriting = Boolean(hadVectorHw || rasterHw);
        if (det && typeof det.confidence === 'number') {
          ink.handwritingConfidence = Math.max(ink.handwritingConfidence || 0, rasterHw || !isMixedImage ? detConf : 0);
        }
        const kind = ink.hasHandwriting
          ? 'handwriting'
          : (det && det.pageKind === 'printed' ? 'printed-scan' : (isMixedImage ? 'diagram' : mapInkKind(det, ink)));
        ink.inkKind = kind;
        if (rasterHw && pdfBoxes.length && !(hadVectorHw && Array.isArray(ink.handwritingBoxes) && ink.handwritingBoxes.length)) {
          ink.handwritingBoxes = pdfBoxes;
        }
        if (ink.hasHandwriting && !ink.handwritingSource) ink.handwritingSource = 'raster';
        out.surveyed += 1;
        if (kind === 'handwriting') out.handwriting += 1;
        else if (kind === 'printed-scan') out.printed += 1;
        else out.diagram += 1;
      } catch (_err) {
        if (!current()) { out.cancelled = true; break; }
      }
      if (i + 1 < candidates.length) await yieldTick();
    }
    return out;
  }

  /** Fallback box union area when ink-geometry.js is not loaded. */
  function fallbackUnionArea(boxes, pageW, pageH) {
    let area = 0;
    for (const b of boxes) {
      if (!b) continue;
      const x0 = Math.max(0, b.x);
      const y0 = Math.max(0, b.y);
      const x1 = Math.min(pageW, b.x + Math.max(0, b.w));
      const y1 = Math.min(pageH, b.y + Math.max(0, b.h));
      if (x1 > x0 && y1 > y0) area += (x1 - x0) * (y1 - y0);
    }
    return Math.min(pageW * pageH, area);
  }

  /**
   * On mixed pages where readBoxes cover < 55% of the page area, mask out pixels outside the
   * expanded readBoxes so typed bullets are never redundantly segmented or OCR'd.
   */
  function maskMixedBitmap(pageObj, width, height, scale, gray, rgba) {
    const ink = pageObj && pageObj.ink;
    const boxes = ink && ink.reason === 'mixed' && Array.isArray(ink.readBoxes) ? ink.readBoxes : null;
    if (!boxes || !boxes.length || !(width > 0) || !(height > 0)) return { gray, rgba, masked: false };
    const pageW = pageObj.width > 0 ? pageObj.width : (scale > 0 ? width / scale : width);
    const pageH = pageObj.height > 0 ? pageObj.height : (scale > 0 ? height / scale : height);
    const pageArea = pageW * pageH;
    if (!(pageArea > 0)) return { gray, rgba, masked: false };

    const geo = optional('inkGeometry', '../pdf/ink-geometry.js');
    const covered = geo && geo.unionArea ? geo.unionArea(boxes, { width: pageW, height: pageH }) : fallbackUnionArea(boxes, pageW, pageH);
    if (!(covered > 0) || covered / pageArea >= MIXED_MASK_MAX_SHARE) return { gray, rgba, masked: false };

    const pad = Math.max(6, Math.min(12, Math.round(0.015 * Math.min(pageW, pageH))));
    const sx = width / pageW;
    const sy = height / pageH;
    const keep = new Uint8Array(width * height);
    for (const b of boxes) {
      if (!b) continue;
      const eb = geo && geo.expandBox
        ? geo.expandBox(b, pad, { width: pageW, height: pageH })
        : {
          x: Math.max(0, b.x - pad),
          y: Math.max(0, b.y - pad),
          w: Math.min(pageW, b.x + b.w + pad) - Math.max(0, b.x - pad),
          h: Math.min(pageH, b.y + b.h + pad) - Math.max(0, b.y - pad),
        };
      const x0 = Math.max(0, Math.floor(eb.x * sx));
      const y0 = Math.max(0, Math.floor(eb.y * sy));
      const x1 = Math.min(width, Math.ceil((eb.x + eb.w) * sx));
      const y1 = Math.min(height, Math.ceil((eb.y + eb.h) * sy));
      for (let y = y0; y < y1; y++) keep.fill(1, y * width + x0, y * width + x1);
    }

    const flatten = optional('hwFlatten', './page-flatten.js');
    const isDark = !!(gray && flatten && flatten.isDarkPage && flatten.isDarkPage(gray));
    const fillVal = isDark ? 0 : 255;

    let outGray = gray;
    if (gray) {
      outGray = new Uint8Array(gray.length).fill(fillVal);
      for (let i = 0; i < keep.length; i++) if (keep[i]) outGray[i] = gray[i];
    }
    let outRgba = rgba;
    if (rgba) {
      outRgba = new Uint8ClampedArray(rgba.length);
      for (let i = 0, j = 0; i < keep.length; i++, j += 4) {
        if (keep[i]) {
          outRgba[j] = rgba[j];
          outRgba[j + 1] = rgba[j + 1];
          outRgba[j + 2] = rgba[j + 2];
          outRgba[j + 3] = rgba[j + 3];
        } else {
          outRgba[j] = fillVal;
          outRgba[j + 1] = fillVal;
          outRgba[j + 2] = fillVal;
          outRgba[j + 3] = 255;
        }
      }
    }
    return { gray: outGray, rgba: outRgba, masked: true };
  }

  /**
   * Read the pages of [startPage, endPage] that need it. A page that was being read when the reading was cut
   * short keeps the lines already read (err.partial) but stays unread, so it is read again in full later.
   * Pages not read to the end because the student stopped get ink.skipped and are ignored until retrySkipped.
   * A run that was only replaced by a newer one (isCurrent() false) leaves them unread instead.
   * @param {object} parsedPdf
   * @param {number} startPage
   * @param {number} endPage
   * @param {{onProgress?:function, onPageLoad?:function, onResult?:function, signal?:AbortSignal, isCurrent?:function, renderPage?:function, client?:object, retrySkipped?:boolean}} [opts]
   *   onPageLoad(cur, total, pageNumber) keeps the ordinary page-reading progress alive for lazy documents.
   *   onResult(pageNumber, result) is called once a page's result has been applied to the page.
   * @returns {Promise<{pages:number,regions:number,low:number,skipped:number,cancelled:boolean,engine:?object,errors?:object[]}>}
   *   regions and low count the pieces kept on the pages (picture noise is not counted: pdf/ocr-noise.js)
   */
  function ensureRecognised(parsedPdf, startPage, endPage, opts) {
    if (opts && opts.client) return readRange(parsedPdf, startPage, endPage, opts);
    // one reading at a time on the shared worker: a run that replaces another waits until that one has let
    // go of the page it was on (a stopped run ends at its next piece)
    const run = lastRun.then(() => readRange(parsedPdf, startPage, endPage, opts));
    lastRun = run.catch(() => {});
    return run;
  }

  async function readRange(parsedPdf, startPage, endPage, opts) {
    const o = opts || {};
    const out = { pages: 0, regions: 0, low: 0, skipped: 0, cancelled: false, engine: null };
    const loader = optional('pdfLoader', '../pdf/pdf-loader.js');
    if (parsedPdf.pdfDoc && loader && loader.ensurePagesLoaded) await loader.ensurePagesLoaded(parsedPdf, startPage, endPage, o.onPageLoad);
    const detect = optional('inkDetect', '../pdf/ink-detect.js');
    const lines = optional('ocrLines', '../pdf/ocr-lines.js');
    if (!detect || !lines || !detect.pagesNeeding) return out;
    const all = detect.pagesNeeding(parsedPdf, startPage, endPage);
    const isSkipped = (n) => { const p = getPage(parsedPdf, n); return !!(p && p.ink && p.ink.skipped); };
    const isConfirmedDiagram = (n) => {
      if (o.forceHandwriting) return false;
      const p = getPage(parsedPdf, n);
      return Boolean(p && p.ink && p.ink.hwSurveyed && p.ink.inkKind === 'diagram' && !p.ink.hasHandwriting);
    };
    if (o.retrySkipped === true) for (const n of all) if (isSkipped(n)) getPage(parsedPdf, n).ink.skipped = false;
    const needed = all.filter((n) => !isSkipped(n) && !isConfirmedDiagram(n));
    out.skipped = all.filter(isSkipped).length;
    if (!needed.length) return out;

    const signal = o.signal;
    const client = o.client || getClient();
    const canvas = o.renderPage ? null : optional('hwCanvasRead', './canvas-read.js');
    const planner = optional('hwCanvasPlan', './canvas-plan.js');
    const tiled = !!(canvas && planner && client.readTile && parsedPdf.pdfDoc); // enlarged tile reading is possible
    const render = o.renderPage || ((doc, n) => renderPageGray(doc, n, 1650));
    const progress = (p) => { if (o.onProgress) o.onProgress(p); };
    let wake = null;
    const aborted = new Promise((res) => { wake = res; });
    const onAbort = () => { out.cancelled = true; client.cancel(); wake(null); };
    if (signal) {
      if (signal.aborted) { out.cancelled = true; return out; }
      signal.addEventListener('abort', onAbort);
    }
    clearIdle();
    const prevHook = client.onModelProgress;
    client.onModelProgress = (m) => progress({ phase: 'model', pageNumber: needed[0], pageIndex: 0, pageCount: needed.length, done: m.loaded, total: m.total });
    const errors = [];
    const count = (result) => {
      const page = getPage(parsedPdf, result.pageNumber);
      lines.applyToPage(page, result);
      out.pages++;
      const kept = (page && page.ink && page.ink.result) || result;
      for (const l of kept.lines) {
        for (const r of l.regions) {
          out.regions++;
          if (r.confidence < LOW_CONFIDENCE) out.low++;
        }
      }
      if (o.onResult) o.onResult(result.pageNumber, result);
    };
    const note = (info) => { if (info && !(out.engine && out.engine.available)) out.engine = info; };
    let lineReader = null;
    /** Load the line reader once (a document of canvas pages never needs it). */
    const startLines = () => {
      if (!lineReader) {
        lineReader = Promise.race([client.init(), aborted]).then((info) => {
          if (!info) client.dispose(); // cancelled while the model was loading
          note(info);
        });
      }
      return lineReader;
    };
    /** Overview first; then the tile reader for a canvas page, else the line reader (tiles if it gives up). */
    const readSurveyed = async (n, pageObj, onPage) => {
      const t0 = Date.now();
      const shot = await canvas.renderOverview(parsedPdf.pdfDoc, n, 1650);
      const t1 = Date.now();
      try {
        if (out.cancelled) return null;
        const raster = mod('hwRaster', './raster.js');
        const drawn = !!(pageObj.ink && !pageObj.ink.imageOps);
        // drawn ink on a white page keeps its pen colours' contrast; a photo or scan is grayed by brightness
        const rawGray = (drawn ? raster.inkGray : raster.toGray)(shot.rgba, shot.width, shot.height);
        const masked = maskMixedBitmap(pageObj, shot.width, shot.height, shot.scale, rawGray, shot.rgba);
        const gray = masked.gray;
        const surveyShot = masked.masked ? Object.assign({}, shot, { rgba: masked.rgba }) : shot;
        const survey = planner.survey(surveyShot.rgba, surveyShot.width, surveyShot.height);
        // a photo or scan can lie crooked: its angle is measured once and both readers straighten by it;
        // a drawn page is exported level
        const skew = optional('hwSkewAngle', './skew-angle.js');
        const angle = skew && !drawn ? skew.estimate(gray, shot.width, shot.height).angle : 0;
        const readTiles = async () => {
          const info = await Promise.race([client.initCanvas(), aborted]);
          note(info);
          if (!info || !info.available) return null;
          const r = await canvas.readPage(surveyShot, survey, { pageNumber: n, client, angle, onProgress: onPage, isCancelled: () => out.cancelled });
          return r.lines.length ? r : null;
        };
        if (survey.dense) {
          const r = await readTiles();
          if (r || out.cancelled) return r;
        }
        await startLines();
        if (out.cancelled) return null;
        const t2 = Date.now();
        // a page that also holds typed text is the right way up: no lines need reading to find that out
        const upright = !!(pageObj.ink && pageObj.ink.reason === 'mixed');
        const result = await client.recognisePage(
          Object.assign({ pageNumber: n, gray, width: shot.width, height: shot.height, scale: shot.scale, angle, upright }, workerHint(pageObj, !!o.forceHandwriting)),
          onPage
        );
        // main-thread share of the page (ms): drawing it, then the survey, graying and angle
        if (result.timing) Object.assign(result.timing, { render: t1 - t0, survey: t2 - t1, worker: Date.now() - t2 });
        return (result.skippedReason === 'too-many-regions' && (await readTiles())) || result;
      } finally {
        canvas.release(shot.page);
      }
    };
    try {
      if (!tiled) await startLines();
      for (let i = 0; i < needed.length && !out.cancelled; i++) {
        const n = needed[i];
        const pageObj = getPage(parsedPdf, n);
        if (!pageObj) continue;
        const onPage = (p) => progress({ phase: 'page', pageNumber: n, pageIndex: i, pageCount: needed.length, done: p.done, total: p.total });
        try {
          let result = null;
          if (tiled) result = await readSurveyed(n, pageObj, onPage);
          else {
            const img = await render(parsedPdf.pdfDoc, n);
            if (out.cancelled) break;
            const masked = maskMixedBitmap(pageObj, img.width, img.height, img.scale, img.gray, null);
            result = await client.recognisePage(
              Object.assign({ pageNumber: n, ...img, gray: masked.gray }, workerHint(pageObj, !!o.forceHandwriting)),
              onPage
            );
          }
          if (result) count(result);
        } catch (err) {
          if (err && err.name === 'AbortError') {
            out.cancelled = true;
            if (err.partial && hasText(err.partial)) count(err.partial);
          } else errors.push({ pageNumber: n, message: String((err && err.message) || err) });
        }
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort);
      client.onModelProgress = prevHook;
    }
    const replaced = typeof o.isCurrent === 'function' && !o.isCurrent();
    if (out.cancelled && !replaced) {
      for (const n of needed) {
        const p = getPage(parsedPdf, n);
        if (p && p.ink && !p.ink.recognised) p.ink.skipped = true;
      }
    }
    out.skipped = all.filter(isSkipped).length;
    if (errors.length) out.errors = errors;
    if (!o.client) scheduleIdle();
    return out;
  }

  PDFStudy.hwPipeline = {
    ensureRecognised, surveyPages, renderPageGray, renderPageBitmap, getClient, dispose, maskMixedBitmap,
    READER_VERSION, MIXED_MASK_MAX_SHARE, SURVEY_WIDTH, MAX_SURVEY_PAGES, MIXED_IMAGE_MIN_CONF,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwPipeline;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
