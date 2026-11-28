/**
 * Classical raster/bitmap handwriting detector facade (zero neural/ONNX models, DOM-free, deterministic).
 * Composes `PDFStudy.hwDetectPrep` (downsampling, photo rejector, flattening, adaptive binarization, grouping)
 * and `PDFStudy.hwDetectFeatures` (multi-feature region classifier) with PDF text-layer `maskBoxes` handling
 * and page-level print-vs-handwriting consensus.
 *
 * Public API (`PDFStudy.hwDetect` + `module.exports`):
 *   detectPage(img, opts)                    -> { hasHandwriting, confidence, pageKind, handwritingBoxes, printedBoxes, diagramBoxes, regions, metrics }
 *   classifyRegion(strokes, gray, box, opts) -> delegated to `hwDetectFeatures.classifyRegion`
 *   isPhotoOrGraphic(gray, w, h, opts)       -> delegated to `hwDetectPrep.isPhotoOrGraphic`
 *   bandThresholds(flat, w, h, thr, weak)    -> delegated to `hwDetectPrep.bandThresholds`
 *   fitLine(pts, minDx)                      -> delegated to `hwDetectFeatures.fitLine`
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const need = (ns, file) => PDFStudy[ns] || (typeof require === 'function' ? require(file) : null);

  const DEFAULT_MAX_DIM = 1200;
  const clamp01 = (v) => (v <= 0 ? 0 : v >= 1 ? 1 : v);

  function median(arr) {
    if (!arr || !arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  }

  function meanOf(arr) {
    if (!arr || !arr.length) return 0;
    let s = 0;
    for (let i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  /** Normalize a maskBox from {x,y,w,h} or PDF lineObj {x0,topY,x1,bottomY} into pixel box. */
  function normBox(b, coordScale) {
    if (!b) return null;
    const s = coordScale > 0 ? coordScale : 1;
    if (typeof b.w === 'number' && typeof b.h === 'number') {
      return { x: b.x * s, y: b.y * s, w: b.w * s, h: b.h * s };
    }
    if (typeof b.x0 === 'number' && typeof b.x1 === 'number' && typeof b.topY === 'number' && typeof b.bottomY === 'number') {
      return { x: b.x0 * s, y: b.topY * s, w: b.x1 - b.x0 > 0 ? (b.x1 - b.x0) * s : 0, h: (b.bottomY - b.topY) * s };
    }
    return null;
  }

  /** Paint selectable PDF text-layer boxes with local paper level and return masked pixel bitmap. */
  function applyMaskBoxes(gray, w, h, maskBoxes, sx, sy, coordScale) {
    if (!maskBoxes || !maskBoxes.length) return { gray, masked: null };
    const out = gray.slice();
    const masked = new Uint8Array(w * h);
    const pad = 2;
    const hist = new Uint32Array(256);
    for (let i = 0; i < out.length; i += 7) hist[out[i]]++;
    let pageBg = 255;
    let bestBin = 0;
    for (let v = 0; v < 256; v++) {
      if (hist[v] > bestBin) { bestBin = hist[v]; pageBg = v; }
    }
    for (const raw of maskBoxes) {
      const nb = normBox(raw, coordScale);
      if (!nb || !(nb.w > 0) || !(nb.h > 0)) continue;
      const x0 = Math.max(0, Math.floor(nb.x / sx) - pad);
      const y0 = Math.max(0, Math.floor(nb.y / sy) - pad);
      const x1 = Math.min(w, Math.ceil((nb.x + nb.w) / sx) + pad);
      const y1 = Math.min(h, Math.ceil((nb.y + nb.h) / sy) + pad);
      if (x1 <= x0 || y1 <= y0) continue;
      const rim = [];
      const rx0 = Math.max(0, x0 - 2);
      const rx1 = Math.min(w - 1, x1 + 1);
      const ry0 = Math.max(0, y0 - 2);
      const ry1 = Math.min(h - 1, y1 + 1);
      for (let x = rx0; x <= rx1; x += 2) rim.push(gray[ry0 * w + x], gray[ry1 * w + x]);
      const fill = rim.length >= 4 ? median(rim) : pageBg;
      for (let y = y0; y < y1; y++) {
        const o = y * w;
        out.fill(fill, o + x0, o + x1);
        masked.fill(1, o + x0, o + x1);
      }
    }
    return { gray: out, masked };
  }

  /** Scale a box from downsampled detection coords back to input bitmap pixel coords. */
  function scaleBox(b, sx, sy, maxW, maxH) {
    const x = Math.max(0, Math.round(b.x * sx));
    const y = Math.max(0, Math.round(b.y * sy));
    const x1 = Math.min(maxW, Math.round((b.x + b.w) * sx));
    const y1 = Math.min(maxH, Math.round((b.y + b.h) * sy));
    return { x, y, w: Math.max(1, x1 - x), h: Math.max(1, y1 - y) };
  }

  /** True when a region carries genuine organic cursive strokes (not thick blobs, axis lines, or tiny specks). */
  function hasOrganicCursive(r) {
    const f = r.features;
    if (r.size < 6 && r.box.h < 14) return false;
    // Reject dense filled blobs/overlapping scatter markers lacking thin pen-stroke proportions
    if ((f.inkFill || 0) > 0.38 && (f.meanStrokeWidth || 0) >= 0.30 * Math.max(6, r.size)) return false;
    const organic = (f.axisDominance || 0) < 0.54 && (f.meanCrossings === null || f.meanCrossings >= 3.2);
    return organic && (
      (f.multiPeakCount >= 1 && (f.multiPeakShare >= 0.18 || f.ligatureRatio > 0.14)) ||
      (f.ligatureRatio > 0.22 && (f.meanCrossings === null || f.meanCrossings >= 3.5)) ||
      (r.glyphs <= 3 && r.box.w >= 65 && r.box.h >= 40 && (f.inkFill || 0) >= 0.10 && (f.inkFill || 0) <= 0.34 && f.meanCrossings !== null && f.meanCrossings >= 4.0 && (f.axisDominance || 0) < 0.30)
    );
  }

  /**
   * True when a horizontal multi-glyph region shows genuine non-typeset hand-printing morphology.
   * Rejects tiny CAD/grid fragments (`size < 7`), narrow vertical rail labels (`w < 1.8 * h`), and filled blobs.
   */
  function hasHandPrintCues(r) {
    const f = r.features;
    const minSizeOk = r.size >= 7 || (r.size >= 6 && r.glyphs >= 8 && r.box.w >= 3.0 * r.box.h);
    if (!minSizeOk || r.glyphs < 5 || r.box.w < 1.8 * r.box.h) return false;
    if ((f.inkFill !== null && f.inkFill > 0.34) || (f.axisDominance || 0) >= 0.58) return false;
    // Require genuine non-typeset irregularity (wandering baseline, scattered tops, or stroke/slant jitter)
    const baselineWander = f.baselineResidual > 0.020 && (f.topBimodality < 0.88 || (f.onBaselineShare || 0) < 0.72);
    const topScatter = f.topBimodality < 0.74 && (f.glyphHeightCV >= 0.16 || f.strokeWidthCV >= 0.30 || f.slantDispersion >= 0.22);
    const strokeJitter = f.strokeWidthCV >= 0.32 && f.slantDispersion >= 0.22;
    return baselineWander || topScatter || strokeJitter;
  }

  /**
   * Filter candidate handwriting boxes using POSITIVE handwriting evidence plus page-level print,
   * diagram, edge, and photo consensus. Never defaults ambiguous `!print && !diagram` boxes to handwriting.
   */
  function filterPageHandwriting(rawHw, rawPrint, rawDiag, regions, origW, origH, rawStats) {
    let strongHw = rawHw.filter((r) => {
      const f = r.features;
      if ((f.axisDominance || 0) >= 0.58) return false;
      // Reject tiny scale fragments (e.g. 4-6px CAD rail labels or grid ticks) without cursive ligatures or long line span
      if (r.size < 7 && f.multiPeakCount === 0 && (f.ligatureRatio || 0) <= 0.14 && !(r.size >= 6 && r.glyphs >= 8 && r.box.w >= 3.0 * r.box.h)) return false;
      const substantial = r.glyphs >= 3 || r.box.w >= Math.max(45, 2.0 * r.size);
      const hasTextCrossings = f.meanCrossings === null || f.meanCrossings >= 2.2;
      if (!substantial || !hasTextCrossings) return false;
      return hasOrganicCursive(r) || hasHandPrintCues(r);
    });

    const bodyRegions = regions.filter((r) => r.box.y + r.box.h > origH * 0.10 && r.box.y < origH * 0.90);
    if (!bodyRegions.length && strongHw.length > 0) {
      strongHw = strongHw.filter((r) => hasOrganicCursive(r) && (r.box.w * r.box.h) >= 0.005 * origW * origH);
    }
    // Reject a lone tiny single-component emblem/logo in the outer 4% border of an otherwise blank/grid page
    if (strongHw.length === 1 && rawPrint.length === 0) {
      const r = strongHw[0];
      const onBorder = r.box.y < origH * 0.04 || r.box.y + r.box.h > origH * 0.96 || r.box.x < origW * 0.04 || r.box.x + r.box.w > origW * 0.96;
      if (onBorder && r.glyphs <= 1 && r.box.w < 80 && (r.features.ligatureRatio || 0) < 0.15) strongHw = [];
    }

    if (rawPrint.length >= 6) {
      const printMedH = median(rawPrint.map((r) => r.box.h));
      const printMedSize = median(rawPrint.map((r) => r.size));
      const printDominated = rawPrint.length >= 8 && rawPrint.length >= 1.5 * strongHw.length;
      strongHw = strongHw.filter((r) => {
        const f = r.features;
        // Any multi-row merged printed block (2, 3, 4, 5+ rows) with ruler-straight print geometry is print
        const multiRowTypeset = r.glyphs >= 10 &&
          (f.ligatureRatio || 0) <= 0.16 &&
          f.baselineResidual <= 0.012 &&
          f.topBimodality >= 0.78 &&
          f.strokeWidthCV <= 0.28 &&
          f.slantDispersion <= 0.22;
        if (multiRowTypeset) return false;
        if (printDominated) {
          const singlePrintScale = r.box.h <= 1.9 * Math.max(14, printMedH) && r.size <= 2.0 * Math.max(10, printMedSize);
          // Multi-row stacked print blocks (2, 3, 4+ rows) keep printed glyph size, dense fill, and upright slant
          const stackedPrintBlock = r.size <= 1.5 * Math.max(10, printMedSize) &&
            r.glyphs >= 10 &&
            (f.inkFill || 0) >= 0.20 &&
            f.strokeWidthCV <= 0.28 &&
            f.slantDispersion <= 0.22;
          const straightTouchedPrint = (singlePrintScale || r.glyphs >= 20) &&
            f.baselineResidual <= 0.008 &&
            f.topBimodality >= 0.90 &&
            f.glyphHeightCV <= 0.10 &&
            f.strokeWidthCV <= 0.28 &&
            (f.ligatureRatio || 0) <= 0.16;
          const inkBledPrint = stackedPrintBlock || straightTouchedPrint || (singlePrintScale && (
            ((f.inkFill || 0) >= 0.21 && (f.strokeWidthCV <= 0.40 || r.size <= 10) && f.slantDispersion <= 0.36) ||
            (f.ligatureRatio <= 0.12 && f.baselineResidual <= 0.025 && f.topBimodality >= 0.72 && f.slantDispersion <= 0.25) ||
            (f.ligatureRatio === 0 && f.multiPeakCount === 0 && f.slantDispersion <= 0.25 && f.strokeWidthCV <= 0.28) ||
            (r.size <= 8 && (f.inkFill || 0) >= 0.22)
          ));
          if (inkBledPrint) return false;
        }
        if (hasOrganicCursive(r)) return true;
        return hasHandPrintCues(r) &&
          r.glyphs >= 6 &&
          f.baselineResidual > 0.04 &&
          f.topBimodality < 0.72 &&
          (f.slantDispersion >= 0.24 || (f.strokeWidthCV >= 0.34 && f.glyphRegularity < 0.65));
      });
    }

    // Overwhelmingly diagram/grid page (e.g. blank graph book with dozens/hundreds of grid boxes and a few tiny specks):
    // require genuine writing-scale lines (or at least 1 strong multi-peak cursive line) to override diagram verdict.
    if (rawDiag.length >= 12 && strongHw.length < 0.12 * rawDiag.length) {
      const clearWriting = strongHw.filter((r) => r.size >= 10 && r.box.w >= 2.2 * r.box.h && (r.features.multiPeakCount >= 1 || r.glyphs >= 6));
      const strongMultiPeak = strongHw.filter((r) => r.size >= 10 && r.box.w >= 2.5 * r.box.h && r.features.multiPeakCount >= 2 && (r.features.meanCrossings || 0) >= 6.0 && (r.features.axisDominance || 0) < 0.35);
      if (clearWriting.length < 2 && strongMultiPeak.length < 1) strongHw = [];
    } else if (rawDiag.length >= 4 && strongHw.length <= 2 && strongHw.every((r) => r.features.multiPeakCount === 0 && r.box.w <= 2.3 * r.box.h)) {
      strongHw = [];
    }
    if (rawStats.isPhoto && strongHw.filter(hasOrganicCursive).length < 2) {
      strongHw = [];
    }
    return strongHw;
  }

  /**
   * Inspect embedded `readBoxes` (e.g. raster image regions on a mixed slide or illustrated textbook page)
   * on raw luma + RGBA before binarization. Continuous-tone photos, shaded illustrations, and multi-hue
   * charts/screenshots are masked out and reported as `diagramBoxes` instead of binarized as handwriting.
   */
  function filterPhotoReadBoxes(prep, lumaGray, gray, rgbaDs, w, h, readBoxes, sx, sy, origW, origH, coordScale) {
    const rejectedDiag = [];
    if (!readBoxes || !readBoxes.length) return { gray, lumaGray, rejectedDiag };
    let outGray = null;
    let outLuma = null;
    for (const raw of readBoxes) {
      const nb = normBox(raw, coordScale);
      if (!nb || !(nb.w > 0) || !(nb.h > 0)) continue;
      const bx0 = Math.max(0, Math.floor(nb.x / sx));
      const by0 = Math.max(0, Math.floor(nb.y / sy));
      const bx1 = Math.min(w, Math.ceil((nb.x + nb.w) / sx));
      const by1 = Math.min(h, Math.ceil((nb.y + nb.h) / sy));
      const bw = bx1 - bx0;
      const bh = by1 - by0;
      if (bw < 32 || bh < 32) continue;
      const box = { x: bx0, y: by0, w: bw, h: bh };
      const ps = prep.isPhotoOrGraphic(lumaGray, w, h, { box, noMargin: true });
      const cs = rgbaDs && typeof prep.analyzeColorPatch === 'function'
        ? prep.analyzeColorPatch(rgbaDs, w, h, box)
        : { satShare: 0, multiHue: false, hueBuckets: 0 };
      // Continuous-tone photo, shaded illustration, colored chart, or solid graphic box (unlike white/yellow note paper)
      const isGraphicBox = ps.isPhoto ||
        (ps.bgModeShare < 0.54 && ps.nonBgShare >= 0.18 && ps.entropy >= 2.6) ||
        (ps.nonBgShare >= 0.16 && ps.smoothDarkShare >= 0.62 && ps.crispEdgeShare <= 0.32 && ps.entropy >= 2.2) ||
        (cs.multiHue && (ps.smoothDarkShare >= 0.25 || ps.bgModeShare < 0.78 || ps.entropy >= 2.0));
      if (!isGraphicBox) continue;
      if (!outGray) outGray = gray.slice();
      if (!outLuma) outLuma = lumaGray === gray ? outGray : lumaGray.slice();
      for (let y = by0; y < by1; y++) {
        const o = y * w;
        outGray.fill(255, o + bx0, o + bx1);
        if (outLuma !== outGray) outLuma.fill(255, o + bx0, o + bx1);
      }
      rejectedDiag.push(Object.assign(scaleBox(box, sx, sy, origW, origH), { kind: 'photo' }));
    }
    return { gray: outGray || gray, lumaGray: outLuma || lumaGray, rejectedDiag };
  }

  /**
   * Detect handwriting, typeset print, and diagrams/photos on a grayscale or RGBA page bitmap.
   * @param {{gray?:Uint8Array, rgba?:Uint8ClampedArray|Uint8Array, width:number, height:number, maskBoxes?:object[], readBoxes?:object[]}} img
   * @param {{maxDim?:number, maskBoxes?:object[], readBoxes?:object[], coordScale?:number, darkestChannel?:boolean}} [opts]
   */
  function detectPage(img, opts) {
    const prep = need('hwDetectPrep', './hw-detect-prep.js');
    const feat = need('hwDetectFeatures', './hw-detect-features.js');
    const o = opts || {};
    const { gray: rawIn, luma: lumaIn, width: origW, height: origH } = prep.toGrayInput(img, o);
    const emptyOut = {
      hasHandwriting: false,
      confidence: 0,
      pageKind: 'blank',
      handwritingBoxes: [],
      printedBoxes: [],
      diagramBoxes: [],
      regions: [],
      metrics: { width: origW, height: origH, inverted: false, isPhoto: false, inkShare: 0, bgModeShare: 1, smoothDarkShare: 0, totalRegions: 0, handwritingRegions: 0, printedRegions: 0, diagramRegions: 0 },
    };
    if (!origW || !origH || !rawIn.length) return emptyOut;

    const ds = prep.downsampleGray(rawIn, origW, origH, o.maxDim || DEFAULT_MAX_DIM);
    const lumaDs = lumaIn ? prep.downsampleGray(lumaIn, origW, origH, o.maxDim || DEFAULT_MAX_DIM) : null;
    const rawRgba = img && img.rgba && img.rgba.length >= origW * origH * 4 ? img.rgba : null;
    const rgbaDs = rawRgba && typeof prep.downsampleRgba === 'function'
      ? prep.downsampleRgba(rawRgba, origW, origH, ds.w, ds.h)
      : null;

    const maskBoxes = (img && img.maskBoxes) || o.maskBoxes || null;
    const readBoxes = (img && img.readBoxes) || o.readBoxes || null;
    const maskedRes = applyMaskBoxes(ds.gray, ds.w, ds.h, maskBoxes, ds.sx, ds.sy, o.coordScale);
    let gray = maskedRes.gray;
    const masked = maskedRes.masked;
    let lumaGray = lumaDs ? applyMaskBoxes(lumaDs.gray, lumaDs.w, lumaDs.h, maskBoxes, lumaDs.sx, lumaDs.sy, o.coordScale).gray : gray;

    // Stage 0: Per-readBox embedded photo / shaded-figure / multi-hue illustration rejection
    const rbRes = filterPhotoReadBoxes(prep, lumaGray, gray, rgbaDs, ds.w, ds.h, readBoxes, ds.sx, ds.sy, origW, origH, o.coordScale);
    gray = rbRes.gray;
    lumaGray = rbRes.lumaGray;
    const rejectedReadDiag = rbRes.rejectedDiag;

    // Stage 1: Blank & continuous-tone photo check (measured on true luma)
    const rawStats = prep.isPhotoOrGraphic(lumaGray, ds.w, ds.h, { masked });
    const grayBlank = lumaGray === gray ? rawStats.isBlank : prep.isPhotoOrGraphic(gray, ds.w, ds.h, { masked }).isBlank;
    if (rawStats.isBlank && grayBlank) {
      if (rejectedReadDiag.length) {
        return {
          hasHandwriting: false, confidence: 0, pageKind: 'diagram',
          handwritingBoxes: [], printedBoxes: [], diagramBoxes: rejectedReadDiag,
          regions: rejectedReadDiag.map((b) => ({ kind: 'photo', box: b, confidence: 0.9, glyphs: 0, size: 0, features: rawStats })),
          metrics: { width: origW, height: origH, inverted: false, isPhoto: true, inkShare: 0, bgModeShare: rawStats.bgModeShare, smoothDarkShare: rawStats.smoothDarkShare, totalRegions: rejectedReadDiag.length, handwritingRegions: 0, printedRegions: 0, diagramRegions: rejectedReadDiag.length },
        };
      }
      emptyOut.metrics.bgModeShare = rawStats.bgModeShare;
      return emptyOut;
    }

    const fullBleedPhoto = rawStats.bgModeShare < 0.44 && (rawStats.entropy || 0) >= 3.9;

    // Stage 2: Illumination flattening & post-flatten photo check
    const { flat, inverted, thr, weak } = prep.flattenPage(gray, ds.w, ds.h);
    if (masked) {
      for (let i = 0; i < masked.length; i++) if (masked[i]) flat[i] = 255;
    }
    const flatStats = prep.isPhotoOrGraphic(flat, ds.w, ds.h, { masked });

    if (fullBleedPhoto || (rawStats.isPhoto && (flatStats.isBlank || flatStats.isPhoto || flatStats.crispEdgeShare < 0.25))) {
      const fullBox = { x: 0, y: 0, w: origW, h: origH, kind: 'photo' };
      return {
        hasHandwriting: false,
        confidence: 0.05,
        pageKind: 'diagram',
        handwritingBoxes: [],
        printedBoxes: [],
        diagramBoxes: [fullBox],
        regions: [{ kind: 'photo', box: fullBox, confidence: 0.9, glyphs: 0, size: 0, features: rawStats }],
        metrics: {
          width: origW, height: origH, inverted, isPhoto: true,
          inkShare: rawStats.nonBgShare, bgModeShare: rawStats.bgModeShare, smoothDarkShare: rawStats.smoothDarkShare,
          totalRegions: 1, handwritingRegions: 0, printedRegions: 0, diagramRegions: 1,
        },
      };
    }

    // Stage 3: Adaptive thresholding, rule stripping, CC extraction, and candidate line grouping
    const ext = prep.extractComponents(flat, ds.w, ds.h, thr, weak);
    let inkPixels = 0;
    for (let i = 0; i < ext.bin.data.length; i++) inkPixels += ext.bin.data[i];
    const inkShare = inkPixels / (ds.w * ds.h);

    const grouped = prep.groupRegions(ext.comps, ext.charH, ds.w, ds.h);
    if (!grouped.length) {
      const isGradPhoto = rejectedReadDiag.length > 0 || (rawStats.dynRange >= 45 && rawStats.smoothDarkShare >= 0.75 && rawStats.nonBgShare >= 0.2);
      const dBoxes = rejectedReadDiag.length ? rejectedReadDiag : (isGradPhoto ? [{ x: 0, y: 0, w: origW, h: origH, kind: 'photo' }] : []);
      return {
        hasHandwriting: false,
        confidence: 0,
        pageKind: isGradPhoto ? 'diagram' : 'blank',
        handwritingBoxes: [],
        printedBoxes: [],
        diagramBoxes: dBoxes,
        regions: [],
        metrics: {
          width: origW, height: origH, inverted, isPhoto: isGradPhoto, inkShare,
          bgModeShare: rawStats.bgModeShare, smoothDarkShare: rawStats.smoothDarkShare,
          totalRegions: 0, handwritingRegions: 0, printedRegions: 0, diagramRegions: dBoxes.length,
        },
      };
    }

    // Stage 4: Classify each region with classical multi-feature classifier
    const grayWrap = { data: flat, w: ds.w, h: ds.h };
    const rawWrap = { data: lumaGray, w: ds.w, h: ds.h };
    const rgbaWrap = rgbaDs ? { data: rgbaDs, w: ds.w, h: ds.h } : null;
    const regions = [];
    const rawHw = [];
    const rawPrint = [];
    const rawDiag = [];

    for (const g of grouped) {
      const cls = feat.classifyRegion(g.strokes, grayWrap, g.box, { rawGray: rawWrap, rgba: rgbaWrap, inverted });
      const outBox = scaleBox(g.box, ds.sx, ds.sy, origW, origH);
      const entry = {
        kind: cls.kind,
        box: outBox,
        confidence: Number(cls.confidence.toFixed(3)),
        score: Number(cls.score.toFixed(3)),
        size: Math.round(cls.size * ds.sy),
        glyphs: cls.glyphs,
        ink: g.box.ink,
        features: cls.features,
      };
      regions.push(entry);
      if (cls.kind === 'handwriting') rawHw.push(entry);
      else if (cls.kind === 'print') rawPrint.push(entry);
      else rawDiag.push(entry);
    }

    // Stage 5: Page-level consensus & verdict aggregation
    const strongHw = filterPageHandwriting(rawHw, rawPrint, rawDiag, regions, origW, origH, rawStats);
    const totalText = strongHw.length + rawPrint.length;
    const printRatio = totalText ? rawPrint.length / totalText : 0;

    const handwritingBoxes = strongHw.map((r) => Object.assign({}, r.box, { confidence: r.confidence }));
    const printedBoxes = rawPrint.map((r) => Object.assign({}, r.box, { confidence: r.confidence }));
    const diagramBoxes = rejectedReadDiag.concat(rawDiag.map((r) => Object.assign({}, r.box, { kind: r.kind })));

    const hwInk = strongHw.reduce((s, r) => s + (r.ink || r.box.w * r.box.h * 0.1), 0);
    const prInk = rawPrint.reduce((s, r) => s + (r.ink || r.box.w * r.box.h * 0.1), 0);
    const strongCursiveCount = strongHw.filter(hasOrganicCursive).length;
    const hasHandwriting = handwritingBoxes.length > 0 && (
      (rawPrint.length >= 8
        ? (strongCursiveCount >= 2 || handwritingBoxes.length >= 3 || (strongCursiveCount === 1 && strongHw[0].box.w >= 90 && (strongHw[0].features.multiPeakCount >= 2 || (strongHw[0].glyphs >= 3 && strongHw[0].features.ligatureRatio >= 0.30) || (strongHw[0].box.h >= 40 && strongHw[0].features.meanCrossings >= 4.5))))
        : (strongCursiveCount >= 1 || handwritingBoxes.length >= 2 || (handwritingBoxes.length === 1 && (strongHw[0].glyphs >= 4 || strongHw[0].box.w >= 55))))
    );

    let pageKind = 'blank';
    if (hasHandwriting) {
      const meaningfulPrint = printedBoxes.length >= 2 || (printedBoxes.length === 1 && prInk >= 0.25 * hwInk && rawPrint[0].glyphs >= 6);
      pageKind = meaningfulPrint ? 'mixed' : 'handwritten';
    } else if (printedBoxes.length > 0) {
      pageKind = 'printed';
    } else if (diagramBoxes.length > 0) {
      pageKind = 'diagram';
    }

    let confidence = 0;
    if (hasHandwriting) {
      confidence = Number(clamp01(meanOf(strongHw.map((r) => r.confidence)) + Math.min(0.15, (strongHw.length - 1) * 0.03)).toFixed(3));
    } else if (pageKind === 'printed') {
      confidence = Number(clamp01(0.15 * (1 - printRatio)).toFixed(3));
    }

    return {
      hasHandwriting,
      confidence,
      pageKind,
      handwritingBoxes,
      printedBoxes,
      diagramBoxes,
      regions,
      metrics: {
        width: origW, height: origH, inverted, isPhoto: false,
        inkShare: Number(inkShare.toFixed(4)),
        bgModeShare: Number(rawStats.bgModeShare.toFixed(3)),
        smoothDarkShare: Number(rawStats.smoothDarkShare.toFixed(3)),
        totalRegions: regions.length,
        handwritingRegions: handwritingBoxes.length,
        printedRegions: printedBoxes.length,
        diagramRegions: diagramBoxes.length,
      },
    };
  }

  function classifyRegion(strokes, gray, box, opts) {
    return need('hwDetectFeatures', './hw-detect-features.js').classifyRegion(strokes, gray, box, opts);
  }

  function isPhotoOrGraphic(gray, w, h, opts) {
    return need('hwDetectPrep', './hw-detect-prep.js').isPhotoOrGraphic(gray, w, h, opts);
  }

  function bandThresholds(flat, w, h, thr, weak) {
    return need('hwDetectPrep', './hw-detect-prep.js').bandThresholds(flat, w, h, thr, weak);
  }

  function fitLine(pts, minDx) {
    return need('hwDetectFeatures', './hw-detect-features.js').fitLine(pts, minDx);
  }

  PDFStudy.hwDetect = {
    detectPage,
    classifyRegion,
    isPhotoOrGraphic,
    bandThresholds,
    fitLine,
    DEFAULT_MAX_DIM,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwDetect;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
