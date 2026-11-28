/**
 * Ink detection: decides, page by page, whether there is writing the text layer does not hold, so the
 * handwriting pipeline knows which pages to read. Three kinds of page need reading:
 *   - 'no-text': fewer than MIN_WORDS typed words but real ink (vector strokes, images or annotation ink);
 *   - 'mixed' / 'annotation-ink': typed text with freehand ink annotations on top;
 *   - 'mixed' / 'image' or 'paths': typed text next to a large picture or many loose strokes with no text
 *     layer of their own (a slide with a title and a photographed page).
 * selectForReading() then chooses among them for one selected page range. Pure functions, no DOM.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const mod = (key, file) => PDFStudy[key] || (typeof require === 'function' ? require(file) : null);
  const geometry = () => mod('inkGeometry', './ink-geometry.js');
  const strokeDetect = () => {
    try { return mod('hwStrokeDetect', '../hw/stroke-detect.js'); } catch (_err) { return null; }
  };

  const MIN_WORDS = 5;
  const MIN_PATH_OPS = 20;
  const MIN_IMAGE_OPS = 1;
  // Visible painted text-showing ops with no usable extracted text mean an unreadable custom font, not a blank page
  const MIN_UNREADABLE_TEXT_OPS = 5;
  // Freehand annotation strokes that make a page worth reading (a lone tick or underline is not writing)
  const MIN_ANNOTATION_STROKES = 4;
  // A picture next to typed text is read only on a page with few typed words (a title and a caption) ...
  const MIXED_MAX_WORDS = 15;
  // ... unless it is a landscape slide where an untexted picture sits beside typed bullets
  const SLIDE_MIXED_MAX_WORDS = 100;
  const SLIDE_MIN_ASPECT = 1.15;
  // ... when pictures with at most this many typed words over them ...
  const IMAGE_MAX_WORDS_OVER = 3;
  const SLIDE_IMAGE_MAX_WORDS_OVER = 2;
  // ... cover at least this share of the page (logos and icons stay well under it)
  const MIXED_IMAGE_SHARE = 0.25;
  const SLIDE_MIXED_IMAGE_SHARE = 0.22;
  // Painted paths away from every text line that mark handwriting drawn over a typed page
  const MIN_LOOSE_PATHS = 150;
  const LOOSE_MAX_SIDE = 0.3; // longer paths are frames, rules and backgrounds, not pen strokes
  // Book mode: text-less pages are read when they are this share of the selected range ...
  const RANGE_SHARE = 0.2;
  // ... or stand in a row this long (a scanned chapter inside a typed book)
  const RANGE_RUN = 3;
  // Minimum raster handwriting confidence required for a surveyed mixed/image figure to auto-trigger book-mode OCR
  const MIXED_IMAGE_MIN_CONF = 0.65;

  const PATH_NAMES = ['stroke', 'closeStroke', 'fill', 'eoFill', 'fillStroke', 'eoFillStroke', 'closeFillStroke', 'closeEOFillStroke'];
  const IMAGE_NAMES = [
    'paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintJpegXObject',
    'paintImageXObjectRepeat', 'paintImageMaskXObjectRepeat', 'paintInlineImageXObjectGroup', 'paintImageMaskXObjectGroup',
  ];
  const TEXT_NAMES = ['showText', 'showSpacedText', 'nextLineShowText', 'nextLineSetSpacingShowText'];

  const idSet = (OPS, names) => {
    const set = new Set();
    for (const n of names) if (OPS && typeof OPS[n] === 'number') set.add(OPS[n]);
    return set;
  };

  /**
   * Counts path-painting, image-painting and text-showing operators.
   * Old PDF.js: constructPath, then a separate paint op. Newer builds fold the paint op into
   * constructPath's first argument; both are counted once, never double.
   */
  function opStats(opList, OPS) {
    const stats = { pathOps: 0, imageOps: 0, textOps: 0, visibleTextOps: 0 };
    if (!opList || !Array.isArray(opList.fnArray) || !OPS) return stats;
    const paths = idSet(OPS, PATH_NAMES);
    const images = idSet(OPS, IMAGE_NAMES);
    const texts = idSet(OPS, TEXT_NAMES);
    const fns = opList.fnArray;
    const args = opList.argsArray || [];
    const modeStack = [];
    let renderMode = 0;
    for (let i = 0; i < fns.length; i++) {
      const fn = fns[i];
      if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) modeStack.push(renderMode);
      else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) renderMode = modeStack.length ? modeStack.pop() : 0;
      else if (fn === OPS.setTextRenderingMode) renderMode = (args[i] && args[i][0]) || 0;
      else if (fn === OPS.constructPath) {
        const first = args[i] && args[i][0];
        if (typeof first === 'number' && paths.has(first)) stats.pathOps += 1;
      } else if (paths.has(fn)) stats.pathOps += 1;
      else if (images.has(fn)) stats.imageOps += 1;
      else if (texts.has(fn)) {
        stats.textOps += 1;
        if (renderMode !== 3 && renderMode !== 7) stats.visibleTextOps += 1;
      }
    }
    return stats;
  }

  const textLines = (pageObj) => ((pageObj && pageObj.lines) || []).filter((l) => !l.isMargin);

  /** Pictures with (almost) no typed words over them, when together they cover enough of the page. */
  function untextedImages(pageObj, lines, images, minShare = MIXED_IMAGE_SHARE, maxWordsOver = IMAGE_MAX_WORDS_OVER) {
    const geo = geometry();
    const page = { x: 0, y: 0, w: pageObj.width || 0, h: pageObj.height || 0 };
    const pageArea = page.w * page.h;
    if (!pageArea) return [];
    const boxes = [];
    let covered = 0;
    for (const img of images) {
      const area = geo.overlap(img, page);
      if (!area) continue;
      const wordsOver = lines
        .filter((l) => {
          const cx = (l.x0 + l.x1) / 2;
          const cy = (l.topY + l.bottomY) / 2;
          return cx >= img.x && cx <= img.x + img.w && cy >= img.y && cy <= img.y + img.h;
        })
        .reduce((sum, l) => sum + (l.wordCount || 0), 0);
      if (wordsOver > maxWordsOver) continue;
      covered += area;
      boxes.push(img);
    }
    return covered / pageArea >= minShare ? boxes : [];
  }

  /** Painted paths that are stroke-sized and touch no text line (bullets and underlines sit on their line). */
  function loosePaths(pageObj, lines, paths) {
    const geo = geometry();
    const maxW = LOOSE_MAX_SIDE * (pageObj.width || 0);
    const maxH = LOOSE_MAX_SIDE * (pageObj.height || 0);
    const near = lines.map((l) => {
      const b = geo.lineBox(l);
      return { x: b.x - 40, y: b.y - 4, w: b.w + 80, h: b.h + 8 };
    });
    let count = 0;
    for (const p of paths) {
      if (p.w > maxW || p.h > maxH) continue;
      const box = { x: p.x, y: p.y, w: Math.max(p.w, 0.5), h: Math.max(p.h, 0.5) };
      if (!near.some((n) => geo.overlap(n, box) > 0)) count += 1;
    }
    return count;
  }

  const annotationConfidence = (strokes) => {
    if (!(strokes >= MIN_ANNOTATION_STROKES)) return 0;
    return Math.round(Math.min(0.98, 0.72 + Math.min(0.26, (strokes - MIN_ANNOTATION_STROKES) * 0.02)) * 1000) / 1000;
  };

  /** Runs vector handwriting stroke clustering when path geometry is available. */
  function detectVectorHandwriting(pageObj, lines, geo) {
    if (!geo || !geo.pathsMeasured) return null;
    const sd = strokeDetect();
    if (sd && typeof sd.clusterHandwritingPaths === 'function') {
      const clustered = sd.clusterHandwritingPaths(geo.paths || [], lines, { width: pageObj.width || 0, height: pageObj.height || 0 });
      if (clustered && clustered.triggered) {
        const conf = Number.isFinite(clustered.confidence) ? clustered.confidence : 0.75;
        return { boxes: clustered.readBoxes || [], confidence: conf, source: 'vector-strokes' };
      }
      return null;
    }
    if (lines.length && loosePaths(pageObj, lines, geo.paths || []) >= MIN_LOOSE_PATHS) {
      return { boxes: [], confidence: 0.65, source: 'vector-strokes' };
    }
    return null;
  }

  /** Why a page with typed text still has something to read: 'annotation-ink' | 'image' | 'paths' | null. */
  function mixedReason(pageObj, words, extra, opts) {
    const annot = (extra && extra.annotationInk) || null;
    if (annot && annot.strokes >= MIN_ANNOTATION_STROKES) {
      return {
        why: 'annotation-ink',
        boxes: annot.boxes || [],
        hasHandwriting: true,
        confidence: annotationConfidence(annot.strokes),
        source: 'annotation-ink',
      };
    }
    const geo = extra && extra.geometry;
    if (!geo || !geometry()) return null;
    const lines = textLines(pageObj);
    const aspect = (pageObj && pageObj.aspectRatio) || (pageObj && pageObj.width && pageObj.height ? pageObj.width / pageObj.height : 0);
    const isSlide = Boolean((opts && opts.slides) || (extra && extra.slides) || aspect > SLIDE_MIN_ASPECT);
    const vectorHw = detectVectorHandwriting(pageObj, lines, geo);
    if (vectorHw) {
      return {
        why: 'paths',
        boxes: vectorHw.boxes,
        hasHandwriting: true,
        confidence: vectorHw.confidence,
        source: vectorHw.source,
      };
    }
    if (words <= MIXED_MAX_WORDS) {
      const boxes = untextedImages(pageObj, lines, geo.images || []);
      if (boxes.length) return { why: 'image', boxes, hasHandwriting: false, confidence: 0, source: null };
    }
    if (isSlide && words <= SLIDE_MIXED_MAX_WORDS) {
      const slideBoxes = untextedImages(pageObj, lines, geo.images || [], SLIDE_MIXED_IMAGE_SHARE, SLIDE_IMAGE_MAX_WORDS_OVER);
      if (slideBoxes.length) return { why: 'image', boxes: slideBoxes, hasHandwriting: false, confidence: 0, source: null };
    }
    return null;
  }

  /**
   * extra (optional): { annotationInk: { strokes, boxes }, geometry: { images, paths, pathsMeasured }, slides?: boolean } from
   * ink-geometry.js. Without it only the operator counts decide, as before.
   * -> { needsRecognition, reason: 'has-text' | 'blank' | 'no-text' | 'mixed', mixed?, readBoxes?,
   *      pathOps, imageOps, annotationStrokes,
   *      hasHandwriting, handwritingConfidence, handwritingSource, handwritingBoxes }
   */
  function assess(pageObj, stats, extra, opts) {
    const pathOps = (stats && stats.pathOps) || 0;
    const imageOps = (stats && stats.imageOps) || 0;
    const visibleTextOps = (stats && stats.visibleTextOps) || 0;
    const annot = (extra && extra.annotationInk) || null;
    const annotationStrokes = (annot && annot.strokes) || 0;
    const words = textLines(pageObj).reduce((sum, l) => sum + (l.wordCount || 0), 0);
    const unreadableText = Boolean(pageObj && pageObj.unreadableText) || visibleTextOps >= MIN_UNREADABLE_TEXT_OPS;
    const out = {
      needsRecognition: false,
      reason: 'has-text',
      pathOps,
      imageOps,
      annotationStrokes,
      hasHandwriting: false,
      handwritingConfidence: 0,
      handwritingSource: null,
      handwritingBoxes: [],
    };
    if (words < MIN_WORDS) {
      let hwSource = null;
      let hwConf = 0;
      let hwBoxes = [];
      if (annotationStrokes >= MIN_ANNOTATION_STROKES) {
        hwSource = 'annotation-ink';
        hwConf = annotationConfidence(annotationStrokes);
        hwBoxes = (annot && annot.boxes) || [];
      } else {
        const vectorHw = detectVectorHandwriting(pageObj, [], extra && extra.geometry);
        if (vectorHw) {
          hwSource = vectorHw.source;
          hwConf = vectorHw.confidence;
          hwBoxes = vectorHw.boxes;
        }
      }
      const hasInk = pathOps >= MIN_PATH_OPS || imageOps >= MIN_IMAGE_OPS || annotationStrokes >= MIN_ANNOTATION_STROKES || unreadableText || Boolean(hwSource);
      out.reason = hasInk ? 'no-text' : 'blank';
      out.needsRecognition = hasInk;
      if (hasInk && unreadableText) out.unreadableText = true;
      if (hwSource) {
        out.hasHandwriting = true;
        out.handwritingConfidence = hwConf;
        out.handwritingSource = hwSource;
        out.handwritingBoxes = hwBoxes;
      }
      return out;
    }
    const mixed = mixedReason(pageObj, words, extra, opts);
    if (mixed) {
      Object.assign(out, {
        needsRecognition: true,
        reason: 'mixed',
        mixed: mixed.why,
        readBoxes: mixed.boxes,
        hasHandwriting: Boolean(mixed.hasHandwriting),
        handwritingConfidence: mixed.confidence || 0,
        handwritingSource: mixed.source || null,
        handwritingBoxes: mixed.hasHandwriting ? (mixed.boxes || []) : [],
      });
    }
    return out;
  }

  function loadedPages(parsedPdf) {
    if (!parsedPdf) return [];
    const cache = parsedPdf.pageCache;
    if (cache && typeof cache.values === 'function' && cache.size) return Array.from(cache.values());
    return Array.isArray(parsedPdf.pages) ? parsedPdf.pages : [];
  }

  const unread = (p) => Boolean(p && p.ink && p.ink.needsRecognition && !p.ink.recognised);

  /** Loaded pages in range that are to be read and have not been read yet (selectForReading may pass some over). */
  function pagesNeeding(parsedPdf, startPage, endPage) {
    const out = [];
    for (const p of loadedPages(parsedPdf)) {
      if (!p || p.pageNumber < startPage || p.pageNumber > endPage) continue;
      if (unread(p) && !p.ink.passedOver) out.push(p.pageNumber);
    }
    return out.sort((a, b) => a - b);
  }

  /** Longest row of consecutive page numbers in a sorted list. */
  function longestRun(numbers) {
    let best = 0;
    let run = 0;
    let prev = null;
    for (const n of numbers) {
      run = prev !== null && n === prev + 1 ? run + 1 : 1;
      best = Math.max(best, run);
      prev = n;
    }
    return best;
  }

  /**
   * Chooses the pages of the selected range to read, from the pages of that range only (never from the rest
   * of the document), and marks the others ink.passedOver so pagesNeeding() leaves them alone.
   *   - opts.force: every unread candidate.
   *   - Detected handwriting (annotation-ink, vector paths, or ink.hasHandwriting === true): always read,
   *     including in book mode.
   *   - opts.slides (slide deck): every candidate, so one picture-only slide in a typed deck is read.
   *   - Book: text-less pages only when they are RANGE_SHARE of the range or RANGE_RUN in a row; a lone
   *     full-page figure in a typed chapter and untagged mixed/image figures never start the reader.
   * -> sorted page numbers
   */
  function selectForReading(parsedPdf, startPage, endPage, opts) {
    const o = opts || {};
    const inRange = loadedPages(parsedPdf)
      .filter((p) => p && p.pageNumber >= startPage && p.pageNumber <= endPage)
      .sort((a, b) => a.pageNumber - b.pageNumber);
    const candidates = inRange.filter(unread);
    const textless = candidates.filter((p) => p.ink.reason !== 'mixed').map((p) => p.pageNumber);
    const bookReads = textless.length >= RANGE_SHARE * inRange.length || longestRun(textless) >= RANGE_RUN;
    const chosen = [];
    for (const p of candidates) {
      const mixed = p.ink.reason === 'mixed';
      const mixedImageHw = p.ink.mixed === 'image' && p.ink.hasHandwriting === true && (
        !p.ink.hwSurveyed || (
          (p.ink.handwritingConfidence || 0) >= MIXED_IMAGE_MIN_CONF &&
          Array.isArray(p.ink.handwritingBoxes) && p.ink.handwritingBoxes.length > 0
        )
      );
      const hasHw = p.ink.mixed === 'annotation-ink' || p.ink.mixed === 'paths' || mixedImageHw || (!mixed && p.ink.hasHandwriting === true);
      const take = Boolean(o.force || o.slides || hasHw || (!mixed && bookReads));
      p.ink.passedOver = !take;
      if (take) chosen.push(p.pageNumber);
    }
    return chosen;
  }

  /**
   * -> { loaded, needing, share } over loaded pages: needing = text-less ink pages still unread. Pages that
   * also hold typed text are not counted, so a typed deck with pictures is not taken for handwritten notes.
   */
  function summarise(parsedPdf) {
    const pages = loadedPages(parsedPdf);
    const needing = pages.filter((p) => unread(p) && p.ink.reason !== 'mixed').length;
    return { loaded: pages.length, needing, share: pages.length ? needing / pages.length : 0 };
  }

  PDFStudy.inkDetect = {
    opStats, assess, pagesNeeding, selectForReading, summarise, loadedPages,
    MIN_WORDS, MIN_PATH_OPS, MIN_IMAGE_OPS, MIN_ANNOTATION_STROKES, MIXED_MAX_WORDS, MIXED_IMAGE_SHARE, MIN_LOOSE_PATHS,
    SLIDE_MIXED_MAX_WORDS, SLIDE_MIXED_IMAGE_SHARE, SLIDE_IMAGE_MAX_WORDS_OVER, SLIDE_MIN_ASPECT,
    RANGE_SHARE, RANGE_RUN, MIXED_IMAGE_MIN_CONF,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.inkDetect;
  }
})(typeof window !== 'undefined' ? window : globalThis);
