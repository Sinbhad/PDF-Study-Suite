/**
 * PDF Spatial & Text Loader with Instant Lazy Page Loading (100% Offline, Non-AI)
 * Parses outlines & 12 sample pages immediately (<1s), then lazily parses active sections on demand.
 * Line reconstruction (glyph decoding, 2D formulas, columns) lives in line-builder.js.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const mod = (key, file) => PDFStudy[key] || (typeof require === 'function' ? require(file) : null);
  const lineBuilder = () => mod('lineBuilder', './line-builder.js');

  function configureWorker() {
    if (root.pdfjsLib) {
      root.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js?v=20261024b';
    }
  }

  /** Re-export (Strangler Fig): callers and fixtures keep using pdfLoader.reconstructLines. */
  function reconstructLines(items, styles, pageWidth, pageHeight, opts = {}) {
    return lineBuilder().reconstructLines(items, styles, pageWidth, pageHeight, opts);
  }

  async function parseSinglePage(pdfDoc, pageNum, fullPdfDoc) {
    const page = await pdfDoc.getPage(pageNum);
    const isFastLane = Boolean(fullPdfDoc && fullPdfDoc !== pdfDoc);
    try {
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent();
      // The operator list gives real font names + glyph codes (font objects) and fraction-bar strokes
      let opList = null;
      try {
        opList = await page.getOperatorList();
      } catch (_err) {
        opList = null;
      }
      const cache = (pdfDoc.__fontNameCache = pdfDoc.__fontNameCache || new Map());
      const fontNames = await mod('spanFormat', './span-format.js').resolveFontNames(page, textContent.items, cache);
      const lib = root.pdfjsLib || {};
      const fd = mod('fontDecoder', './font-decoder.js');
      const pr = mod('pageRules', './page-rules.js');
      const decoders = fd ? fd.buildDecoders(page, textContent.items, fontNames, opList, lib.OPS) : null;
      // Notes-app handwriting recognition is invisible text (render mode 3) over the pen strokes (invisible-text.js)
      const inv = mod('invisibleText', './invisible-text.js');
      const overlayHost = fullPdfDoc || pdfDoc;
      const overlayFamilies = (overlayHost.__overlayFamilies = overlayHost.__overlayFamilies || new Set());
      const marked = inv && opList ? inv.markItems(textContent.items, opList, lib.OPS, { fontNames, overlayFamilies }) : textContent.items;
      const allItems = fd && opList && fd.refineItems ? fd.refineItems(page, marked, opList, lib.OPS) : marked;
      const rules = pr && opList ? pr.extractRules(opList, lib.OPS, viewport.viewBox) : [];
      const lineOpts = { fontNames, decoders, rules, viewBox: viewport.viewBox };
      const isUnrecoverable = (it) => Boolean(it && !it.__recovered && decoders && decoders.get(it.fontName) && decoders.get(it.fontName).unrecoverable);
      const mainItems = allItems.filter((it) => !(it && it.isAnnotation));
      const readableItems = mainItems.filter((it) => !isUnrecoverable(it));
      const unreadableText = readableItems.length < mainItems.length;
      const lines = reconstructLines(readableItems, textContent.styles, viewport.width, viewport.height, lineOpts);
      const annotationItems = allItems.filter((it) => it && it.isAnnotation);
      const annotations = annotationItems.length
        ? annotationLines(reconstructLines(annotationItems, textContent.styles, viewport.width, viewport.height, lineOpts), pageNum)
        : [];
      const wordCount = lines.reduce((sum, l) => sum + l.wordCount, 0);
      const pageObj = {
        pageNumber: pageNum, width: viewport.width, height: viewport.height,
        aspectRatio: viewport.width / Math.max(1, viewport.height), lines, wordCount, annotations,
        ...(unreadableText ? { unreadableText: true } : {}),
      };
      // line.kind: caption / folio / url / objective / biography / code (line-kinds.js)
      const lk = mod('lineKinds', './line-kinds.js');
      if (lk) lk.tagPage(pageObj);
      const pk = mod('pageKind', './page-kind.js');
      if (pk) pageObj.kind = pk.classifyPage(pageObj);
      const ink = mod('inkDetect', './ink-detect.js');
      if (ink) {
        const nonMarginWords = lines.reduce((sum, l) => sum + (l.isMargin ? 0 : l.wordCount), 0);
        if (isFastLane && nonMarginWords <= ink.MIXED_MAX_WORDS) {
          // maxImageSize: 1 strips image ops from opList; re-assess ink on fullPdfDoc when low typed text can be mixed/image or no-text
          pageObj.ink = await reassessInkOnFullDoc(fullPdfDoc, pageNum, pageObj, viewport, null, opList, ink, lib.OPS);
        } else {
          const evidence = await inkEvidence(page, opList, viewport);
          pageObj.ink = ink.assess(pageObj, ink.opStats(opList, lib.OPS), evidence);
          if (isFastLane && pageObj.ink && pageObj.ink.needsRecognition) {
            pageObj.ink = await reassessInkOnFullDoc(fullPdfDoc, pageNum, pageObj, viewport, evidence && evidence.annotationInk, opList, ink, lib.OPS);
          }
        }
      }
      return pageObj;
    } finally {
      if (isFastLane && page && page.cleanup) page.cleanup();
    }
  }

  /** Re-assesses page ink using the full-image pdfDoc so imageOps and untexturedImages match non-fast parsing. */
  async function reassessInkOnFullDoc(fullPdfDoc, pageNum, pageObj, viewport, annotationInk, fallbackOpList, ink, OPS) {
    const fullPage = await fullPdfDoc.getPage(pageNum);
    try {
      let fullOpList = null;
      try {
        fullOpList = await fullPage.getOperatorList();
      } catch (_err) {
        fullOpList = fallbackOpList;
      }
      const geo = mod('inkGeometry', './ink-geometry.js');
      let annInk = annotationInk;
      if (!annInk && geo) {
        let annotations = [];
        try {
          annotations = typeof fullPage.getAnnotations === 'function' ? await fullPage.getAnnotations() : [];
        } catch (_err) {
          annotations = [];
        }
        annInk = geo.inkAnnotations(annotations, viewport.transform);
      }
      const extra = geo
        ? { annotationInk: annInk, geometry: geo.measure(fullOpList, OPS, viewport.transform) }
        : null;
      return ink.assess(pageObj, ink.opStats(fullOpList, OPS), extra);
    } finally {
      if (fullPage && fullPage.cleanup) fullPage.cleanup();
    }
  }

  /**
   * page.annotations: the reader's own notes (notes-app handwriting recognition), never slide or book content.
   * [{ text, pageNumber, x0, x1, topY, bottomY, fontSize, isAnnotation: true }] in viewport points, top-left origin.
   */
  function annotationLines(lines, pageNumber) {
    return lines.map((l) => ({
      text: l.text, pageNumber, x0: l.x0, x1: l.x1, topY: l.topY, bottomY: l.bottomY, fontSize: l.fontSize, isAnnotation: true,
    }));
  }

  /** Where the page's pictures, strokes and freehand annotations are (ink-geometry.js), for ink-detect's assess. */
  async function inkEvidence(page, opList, viewport) {
    const geo = mod('inkGeometry', './ink-geometry.js');
    if (!geo) return null;
    const lib = root.pdfjsLib || {};
    // Ink drawn as annotations (pencil markup) is not in the content stream; listing annotations is cheap
    let annotations = [];
    try {
      annotations = typeof page.getAnnotations === 'function' ? await page.getAnnotations() : [];
    } catch (_err) {
      annotations = [];
    }
    return {
      annotationInk: geo.inkAnnotations(annotations, viewport.transform),
      geometry: geo.measure(opList, lib.OPS, viewport.transform),
    };
  }

  async function extractOutline(pdfDoc) {
    const rawOutline = await pdfDoc.getOutline();
    if (!rawOutline || !rawOutline.length) return [];

    async function resolveItems(items, level) {
      const nodes = [];
      for (const item of items) {
        let pageNumber = 1;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') dest = await pdfDoc.getDestination(dest);
          if (Array.isArray(dest) && dest[0] !== undefined) {
            const pageIndex =
              typeof dest[0] === 'number' ? dest[0] : await pdfDoc.getPageIndex(dest[0]);
            pageNumber = pageIndex + 1;
          }
        } catch (_err) {
          // Ignore malformed PDF outline destinations
        }
        const children =
          item.items && item.items.length ? await resolveItems(item.items, level + 1) : [];
        nodes.push({
          level,
          title: (item.title || 'Untitled').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim() || 'Untitled',
          startPage: pageNumber,
          children,
        });
      }
      return nodes;
    }
    return resolveItems(rawOutline, 1);
  }

  /**
   * Starts parsing `numbers` (when, where and whether a page is parsed again: page-scheduler.js) and returns
   * a Map from page number to the promise of its page.
   */
  function startParsing(pdfDoc, numbers) {
    const scheduler = mod('pageScheduler', './page-scheduler.js');
    const pending = scheduler.schedule(pdfDoc, numbers, (laneDoc, pageNum) =>
      parseSinglePage(laneDoc, pageNum, pdfDoc)
    );
    return new Map(numbers.map((n, i) => [n, pending[i]]));
  }

  const nextTask = () => mod('pageScheduler', './page-scheduler.js').nextTask();

  async function ensurePagesLoaded(parsedPdf, startPage, endPage, onProgress) {
    if (!parsedPdf || !parsedPdf.pdfDoc) return parsedPdf.pages || [];
    const s = Math.max(1, startPage);
    const e = Math.min(parsedPdf.numPages, endPage);
    const total = e - s + 1;
    const result = [];
    const missing = [];
    for (let p = s; p <= e; p++) if (!parsedPdf.pageCache.has(p)) missing.push(p);
    const parsing = startParsing(parsedPdf.pdfDoc, missing);

    // Pages go into the cache in page order, whatever order they were parsed in
    for (let p = s; p <= e; p++) {
      if (!parsedPdf.pageCache.has(p)) {
        if (onProgress) onProgress(p - s + 1, total, p);
        const pageData = await parsing.get(p);
        if (!parsedPdf.pageCache.has(p)) parsedPdf.pageCache.set(p, pageData);
        await nextTask();
      }
      result.push(parsedPdf.pageCache.get(p));
    }
    return result;
  }

  async function loadPdfDocument(arrayBuffer, onProgress) {
    configureWorker();
    const scheduler = mod('pageScheduler', './page-scheduler.js');
    const schedulerToken = scheduler.begin(arrayBuffer); // before PDF.js takes the bytes
    // fontExtraProperties exposes glyph names / encodings so math fonts can be decoded correctly
    const loadingTask = root.pdfjsLib.getDocument({ data: arrayBuffer, fontExtraProperties: true });
    const pdfDoc = await loadingTask.promise;
    scheduler.attach(pdfDoc, schedulerToken);
    const numPages = pdfDoc.numPages;
    const pageCache = new Map();
    const outline = await extractOutline(pdfDoc);

    // If small document (<= 35 pages, e.g. class slides), parse all pages immediately;
    // If large book (> 35 pages), parse 12 evenly-spaced sample pages in <300ms!
    const isSmallDoc = numPages <= 35;
    const pagesToInitialParse = isSmallDoc
      ? Array.from({ length: numPages }, (_, i) => i + 1)
      : Array.from({ length: 12 }, (_, i) =>
          Math.max(1, Math.min(numPages, Math.floor(((i + 0.5) * numPages) / 12)))
        );

    const pages = [];
    const parsing = startParsing(pdfDoc, Array.from(new Set(pagesToInitialParse)));
    for (let i = 0; i < pagesToInitialParse.length; i++) {
      const pNum = pagesToInitialParse[i];
      if (onProgress) onProgress(i + 1, pagesToInitialParse.length, pNum);
      if (!pageCache.has(pNum)) {
        pageCache.set(pNum, await parsing.get(pNum));
        await nextTask();
      }
      pages.push(pageCache.get(pNum));
    }

    // The page numbers printed in the book, when the PDF records them (printed-pages.js)
    const pp = mod('printedPages', './printed-pages.js');
    const pageLabels = pp ? await pp.labelsOf(pdfDoc) : null;
    const parsed = { pdfDoc, numPages, pages, pageCache, outline, isLazy: !isSmallDoc, pageLabels };
    // parsed.inkSummary: typed / needs reading / empty page counts, recounted as pages load (ink-summary.js)
    const summary = mod('inkSummary', './ink-summary.js');
    if (summary) {
      summary.attach(parsed);
      await summary.surveyIfTextless(parsed, (root.pdfjsLib || {}).OPS);
    }
    return parsed;
  }

  const activeRenderTasks = new WeakMap();
  const renderSequences = new WeakMap();

  /** Renders one PDF page into a canvas, cancelling any overlapping render on that canvas. */
  async function renderPageToCanvas(pdfDoc, pageNumber, canvas, scale = 1.35) {
    if (!pdfDoc || !canvas) return;
    const seq = (renderSequences.get(canvas) || 0) + 1;
    renderSequences.set(canvas, seq);
    const prev = activeRenderTasks.get(canvas);
    if (prev && typeof prev.cancel === 'function') {
      activeRenderTasks.delete(canvas);
      try { prev.cancel(); } catch (_err) {}
    }
    const page = await pdfDoc.getPage(pageNumber);
    if (renderSequences.get(canvas) !== seq) return;
    const viewport = page.getViewport({ scale });
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    const task = page.render({ canvasContext: ctx, viewport });
    activeRenderTasks.set(canvas, task);
    try {
      await task.promise;
    } catch (err) {
      if (!err || err.name !== 'RenderingCancelledException') throw err;
    } finally {
      if (activeRenderTasks.get(canvas) === task) activeRenderTasks.delete(canvas);
    }
  }

  PDFStudy.pdfLoader = {
    loadPdfDocument,
    ensurePagesLoaded,
    parseSinglePage,
    parsePage: parseSinglePage,
    reconstructLines,
    renderPageToCanvas,
    get BULLET_RE() {
      return lineBuilder().BULLET_RE;
    },
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.pdfLoader;
  }
})(typeof window !== 'undefined' ? window : globalThis);
