/**
 * Classical region feature extraction & print-vs-handwriting-vs-diagram classifier (DOM-free, zero ML).
 * Measures perpendicular stroke-width CV, Sobel 12-bin edge orientation, Theil-Sen baseline & top bimodality,
 * glyph height/pitch regularity, cursive multi-peak contour oscillations, mid-band scanline crossings, and
 * enclosed Euler holes to classify each stroke region as 'handwriting', 'print', 'diagram', or 'photo'.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const need = (ns, file) => PDFStudy[ns] || (typeof require === 'function' ? require(file) : null);

  const MIN_PRINT_GLYPHS = 4;
  const WIDE_LIGATURE = 2.6;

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

  function stdOf(arr, mu) {
    if (!arr || arr.length < 2) return 0;
    const m = mu === undefined ? meanOf(arr) : mu;
    let acc = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - m;
      acc += d * d;
    }
    return Math.sqrt(acc / arr.length);
  }

  /** Robust Theil-Sen straight line y = m*x + c through (x, y) points. */
  function fitLine(pts, minDx) {
    if (!pts || !pts.length) return { m: 0, c: 0 };
    const slopes = [];
    const step = Math.max(1, pts.length >> 4);
    for (let a = 0; a < pts.length; a++) {
      for (let b = a + 1; b < pts.length; b += step) {
        const dx = pts[b][0] - pts[a][0];
        if (Math.abs(dx) > minDx) slopes.push((pts[b][1] - pts[a][1]) / dx);
      }
    }
    const m = median(slopes);
    return { m, c: median(pts.map((p) => p[1] - m * p[0])) };
  }

  /** Count prominent local peaks in a smoothed 1D contour profile (used for cursive multi-peak detection). */
  function countContourPeaks(arr, size) {
    const rad = Math.max(1, Math.round(size * 0.12));
    const sm = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      let acc = 0;
      let cnt = 0;
      for (let k = Math.max(0, i - rad); k <= Math.min(arr.length - 1, i + rad); k++) { acc += arr[k]; cnt++; }
      sm[i] = acc / (cnt || 1);
    }
    const prom = Math.max(2, 0.15 * size);
    const minDist = Math.max(3, Math.round(size * 0.35));
    let peaks = 0;
    let lastPeakX = -999;
    for (let i = 1; i < sm.length - 1; i++) {
      if (sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && sm[i] > prom && i - lastPeakX >= minDist) {
        let loL = sm[i];
        let loR = sm[i];
        for (let k = Math.max(0, i - minDist * 2); k < i; k++) if (sm[k] < loL) loL = sm[k];
        for (let k = i + 1; k <= Math.min(sm.length - 1, i + minDist * 2); k++) if (sm[k] < loR) loR = sm[k];
        if (Math.max(sm[i] - loL, sm[i] - loR) >= prom) {
          peaks++;
          lastPeakX = i;
        }
      }
    }
    return peaks;
  }

  /** Count enclosed background pockets inside a binary mask box (Euler hole structure). */
  function countEulerHoles(mask, bw, bh) {
    let eulerHoles = 0;
    let maxHoleShare = 0;
    if (bw * bh > 90000 || bw < 12 || bh < 12) return { eulerHoles, maxHoleShare };
    const vis = new Uint8Array(bw * bh);
    const q = new Int32Array(bw * bh);
    const floodBg = (start, markOnly) => {
      let head = 0; let tail = 0;
      vis[start] = 1; q[tail++] = start;
      let area = 0;
      while (head < tail) {
        const p = q[head++];
        area++;
        const x = p % bw; const y = (p - x) / bw;
        if (x > 0 && !mask[p - 1] && !vis[p - 1]) { vis[p - 1] = 1; q[tail++] = p - 1; }
        if (x + 1 < bw && !mask[p + 1] && !vis[p + 1]) { vis[p + 1] = 1; q[tail++] = p + 1; }
        if (y > 0 && !mask[p - bw] && !vis[p - bw]) { vis[p - bw] = 1; q[tail++] = p - bw; }
        if (y + 1 < bh && !mask[p + bw] && !vis[p + bw]) { vis[p + bw] = 1; q[tail++] = p + bw; }
      }
      return markOnly ? 0 : area;
    };
    for (let x = 0; x < bw; x++) {
      if (!mask[x] && !vis[x]) floodBg(x, true);
      const bi = (bh - 1) * bw + x;
      if (!mask[bi] && !vis[bi]) floodBg(bi, true);
    }
    for (let y = 0; y < bh; y++) {
      const li = y * bw;
      if (!mask[li] && !vis[li]) floodBg(li, true);
      const ri = li + bw - 1;
      if (!mask[ri] && !vis[ri]) floodBg(ri, true);
    }
    for (let i = 0; i < bw * bh; i++) {
      if (!mask[i] && !vis[i]) {
        const area = floodBg(i, false);
        if (area >= 6) {
          eulerHoles++;
          const sh = area / (bw * bh);
          if (sh > maxHoleShare) maxHoleShare = sh;
        }
      }
    }
    return { eulerHoles, maxHoleShare };
  }

  /**
   * Extract pixel-domain stroke features inside `box`: perpendicular stroke-width CV, Sobel 12-bin
   * edge orientation, slant dispersion, mid-band scanline crossings, multi-peak cursive contours,
   * Euler holes, and local photo/solid-graphic check.
   */
  function extractPixelFeatures(strokes, gray, box, size, opts) {
    const empty = {
      strokeWidthCV: 0,
      meanStrokeWidth: 0,
      slantDispersion: 0,
      verticalStemPeak: 0,
      axisDominance: 0,
      orientationEntropy: 0,
      inkFill: null,
      meanCrossings: null,
      multiPeakCount: 0,
      multiPeakShare: 0,
      eulerHoles: 0,
      maxHoleShare: 0,
      isPhoto: false,
      smoothDarkShare: 0,
      crispEdgeShare: 0,
    };
    if (!gray || !gray.data || !(gray.w > 0) || !(gray.h > 0)) return empty;
    const gw = gray.w;
    const gh = gray.h;
    const data = gray.data;
    const bx0 = Math.max(0, Math.floor(box.x));
    const by0 = Math.max(0, Math.floor(box.y));
    const bx1 = Math.min(gw, Math.ceil(box.x + box.w));
    const by1 = Math.min(gh, Math.ceil(box.y + box.h));
    const bw = bx1 - bx0;
    const bh = by1 - by0;
    if (bw < 2 || bh < 2) return empty;

    let boxMin = 255;
    let boxMax = 0;
    for (let y = by0; y < by1; y++) {
      const o = y * gw;
      for (let x = bx0; x < bx1; x++) {
        const v = data[o + x];
        if (v < boxMin) boxMin = v;
        if (v > boxMax) boxMax = v;
      }
    }
    const inkThr = (opts && opts.inkThr) || Math.min(220, Math.max(155, Math.round(boxMax - 0.35 * Math.max(20, boxMax - boxMin))));
    const mask = new Uint8Array(bw * bh);
    let boxInk = 0;
    for (let y = 0; y < bh; y++) {
      const o = (by0 + y) * gw + bx0;
      const mo = y * bw;
      for (let x = 0; x < bw; x++) {
        if (data[o + x] < inkThr) { mask[mo + x] = 1; boxInk++; }
      }
    }
    const inkFill = boxInk / (bw * bh);

    // 1. Mid-band horizontal scanline crossings
    const cy0 = Math.floor(bh * 0.2);
    const cy1 = Math.max(cy0 + 1, bh - Math.floor(bh * 0.2));
    let crossSum = 0;
    let crossRows = 0;
    for (let y = cy0; y < cy1; y++) {
      const mo = y * bw;
      let tr = 0; let prev = 0;
      for (let x = 0; x < bw; x++) {
        const cur = mask[mo + x];
        if (cur && !prev) tr++;
        prev = cur;
      }
      if (tr > 0) { crossSum += tr; crossRows++; }
    }
    const meanCrossings = crossRows ? crossSum / crossRows : 0;

    // 2. Perpendicular stroke width via min(horizRun, vertRun) in O(bw * bh)
    const hRun = new Uint16Array(bw * bh);
    for (let y = 0; y < bh; y++) {
      const mo = y * bw;
      for (let x = 0; x < bw;) {
        if (!mask[mo + x]) { x++; continue; }
        let e = x;
        while (e < bw && mask[mo + e]) e++;
        const len = e - x;
        for (let k = x; k < e; k++) hRun[mo + k] = len;
        x = e;
      }
    }
    const vRun = new Uint16Array(bw * bh);
    for (let x = 0; x < bw; x++) {
      for (let y = 0; y < bh;) {
        if (!mask[y * bw + x]) { y++; continue; }
        let e = y;
        while (e < bh && mask[e * bw + x]) e++;
        const len = e - y;
        for (let k = y; k < e; k++) vRun[k * bw + x] = len;
        y = e;
      }
    }

    // Per-stroke perpendicular thickness, slant, and multi-peak cursive contour oscillations
    const strokeWidths = [];
    const slants = [];
    let multiPeakCount = 0;
    let multiPeakSpan = 0;
    // Use true total stroke width sum (not 1-row box.w) so multi-row printed blocks never inflate multiPeakShare by 3-5x
    const strokeSpanSum = strokes.reduce((s, c) => s + Math.max(0, c.x1 - c.x0), 0);
    const totalStrokeSpan = Math.max(1, box.w || 0, strokeSpanSum);

    for (const s of strokes) {
      const sx0 = Math.max(bx0, Math.floor(s.x0)) - bx0;
      const sy0 = Math.max(by0, Math.floor(s.y0)) - by0;
      const sx1 = Math.min(bx1, Math.ceil(s.x1)) - bx0;
      const sy1 = Math.min(by1, Math.ceil(s.y1)) - by0;
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;
      if (sw < 2 || sh < 2) continue;

      const ws = [];
      let topSumX = 0; let topN = 0;
      let botSumX = 0; let botN = 0;
      const midY = sy0 + sh * 0.5;
      for (let y = sy0; y < sy1; y++) {
        const mo = y * bw;
        for (let x = sx0; x < sx1; x++) {
          if (!mask[mo + x]) continue;
          ws.push(Math.min(hRun[mo + x], vRun[mo + x]));
          if (y < midY) { topSumX += x; topN++; } else { botSumX += x; botN++; }
        }
      }
      if (ws.length >= 4) strokeWidths.push(median(ws));
      if (topN >= 2 && botN >= 2 && sh >= Math.max(6, 0.5 * size)) {
        slants.push((topSumX / topN - botSumX / botN) / Math.max(1, 0.5 * sh));
      }

      if (size >= 4 && sw >= 1.8 * size && sh >= Math.max(8, 0.45 * size)) {
        const cCy0 = sy0 + Math.floor(sh * 0.2);
        const cCy1 = Math.max(cCy0 + 1, sy1 - Math.floor(sh * 0.2));
        let cTrSum = 0; let cTrRows = 0;
        for (let y = cCy0; y < cCy1; y++) {
          const mo = y * bw;
          let tr = 0; let prev = 0;
          for (let x = sx0; x < sx1; x++) {
            const cur = mask[mo + x];
            if (cur && !prev) tr++;
            prev = cur;
          }
          if (tr > 0) { cTrSum += tr; cTrRows++; }
        }
        if ((cTrRows ? cTrSum / cTrRows : 0) < 3.0) continue;
        const upper = new Float32Array(sw);
        const lower = new Float32Array(sw);
        for (let cx = 0; cx < sw; cx++) {
          let topY = sy1;
          let botY = sy0 - 1;
          for (let y = sy0; y < sy1; y++) {
            if (mask[y * bw + sx0 + cx]) {
              if (y < topY) topY = y;
              if (y > botY) botY = y;
            }
          }
          upper[cx] = topY < sy1 ? (sy1 - topY) : 0;
          lower[cx] = botY >= sy0 ? (botY - sy0) : 0;
        }
        if (countContourPeaks(upper, size) >= 2 || countContourPeaks(lower, size) >= 2) {
          multiPeakCount++;
          multiPeakSpan += sw;
        }
      }
    }

    const meanStrokeWidth = meanOf(strokeWidths);
    const strokeWidthCV = strokeWidths.length >= 3 && meanStrokeWidth > 0 ? stdOf(strokeWidths, meanStrokeWidth) / meanStrokeWidth : 0;
    const slantDispersion = slants.length >= 3 ? stdOf(slants) : 0;
    const multiPeakShare = clamp01(multiPeakSpan / totalStrokeSpan);

    // 3. Sobel 3x3 edge orientation histogram (12 bins over [0, PI))
    const bins = new Float64Array(12);
    let edgeEnergy = 0;
    for (let y = Math.max(1, by0); y < Math.min(gh - 1, by1); y++) {
      const oPrev = (y - 1) * gw;
      const oCur = y * gw;
      const oNext = (y + 1) * gw;
      for (let x = Math.max(1, bx0); x < Math.min(gw - 1, bx1); x++) {
        const gx = -data[oPrev + x - 1] + data[oPrev + x + 1] - 2 * data[oCur + x - 1] + 2 * data[oCur + x + 1] - data[oNext + x - 1] + data[oNext + x + 1];
        const gy = -data[oPrev + x - 1] - 2 * data[oPrev + x] - data[oPrev + x + 1] + data[oNext + x - 1] + 2 * data[oNext + x] + data[oNext + x + 1];
        const mag = Math.abs(gx) + Math.abs(gy);
        if (mag < 60) continue;
        let theta = Math.atan2(gx, -gy);
        if (theta < 0) theta += Math.PI;
        const bi = Math.min(11, Math.floor(((theta + Math.PI / 24) % Math.PI) / (Math.PI / 12)));
        bins[bi] += mag;
        edgeEnergy += mag;
      }
    }
    const axisDominance = edgeEnergy > 0 ? (bins[0] + bins[6]) / edgeEnergy : 0;
    const verticalStemPeak = edgeEnergy > 0 ? bins[6] / edgeEnergy : 0;
    let orientationEntropy = 0;
    if (edgeEnergy > 0) {
      for (let i = 0; i < 12; i++) {
        if (bins[i] > 0) {
          const p = bins[i] / edgeEnergy;
          orientationEntropy -= p * Math.log2(p);
        }
      }
    }

    const { eulerHoles, maxHoleShare } = countEulerHoles(mask, bw, bh);

    // Local photo / shaded-figure / multi-hue graphic check on medium+ boxes (catches embedded figures on white slides)
    let isPhoto = false;
    let smoothDarkShare = 0;
    let crispEdgeShare = 0;
    if (bw >= 32 && bh >= 24) {
      const prep = need('hwDetectPrep', './hw-detect-prep.js');
      const pgSrc = (opts && opts.rawGray && opts.rawGray.data) ? opts.rawGray : gray;
      const padX = Math.min(8, Math.floor(bw * 0.1));
      const padY = Math.min(8, Math.floor(bh * 0.1));
      const pBox = {
        x: Math.max(0, bx0 - padX),
        y: Math.max(0, by0 - padY),
        w: Math.min(pgSrc.w, bx1 + padX) - Math.max(0, bx0 - padX),
        h: Math.min(pgSrc.h, by1 + padY) - Math.max(0, by0 - padY),
      };
      if (prep && typeof prep.isPhotoOrGraphic === 'function') {
        const ps = prep.isPhotoOrGraphic(pgSrc.data, pgSrc.w, pgSrc.h, { box: pBox, noMargin: true });
        smoothDarkShare = ps.smoothDarkShare;
        crispEdgeShare = ps.crispEdgeShare;
        const notTextLine = strokes.length <= 10 || meanCrossings < 6.0;
        const shadedFigureBg = notTextLine && ps.bgModeShare < 0.50 && ps.nonBgShare >= 0.22 && ps.smoothDarkShare >= 0.42 && ps.entropy >= 2.6;
        const smoothPatch = notTextLine && ps.nonBgShare >= 0.20 && ps.smoothDarkShare >= 0.68 && ps.crispEdgeShare <= 0.28 && ps.entropy >= 2.2;
        let colorGraphic = false;
        if (opts && opts.rgba && opts.rgba.data && typeof prep.analyzeColorPatch === 'function') {
          const cs = prep.analyzeColorPatch(opts.rgba.data, opts.rgba.w, opts.rgba.h, pBox);
          colorGraphic = cs.multiHue && (ps.smoothDarkShare >= 0.30 || ps.bgModeShare < 0.68 || ps.entropy >= 2.2);
        }
        isPhoto = (inkFill > 0.56 && meanCrossings < 2.2 && strokes.length <= 3) ||
          colorGraphic ||
          shadedFigureBg ||
          smoothPatch ||
          (ps.isPhoto && strokes.length <= 8 && meanCrossings < 3.5);
      } else {
        isPhoto = inkFill > 0.56 && meanCrossings < 2.2 && strokes.length <= 3;
      }
    }

    return {
      strokeWidthCV,
      meanStrokeWidth,
      slantDispersion,
      verticalStemPeak,
      axisDominance,
      orientationEntropy,
      inkFill,
      meanCrossings,
      multiPeakCount,
      multiPeakShare,
      eulerHoles,
      maxHoleShare,
      isPhoto,
      smoothDarkShare,
      crispEdgeShare,
    };
  }

  /** Detect hollow shapes, boxes, circles, curves, circuit wires, scatter clusters, axes, and diagrams. */
  function isDiagramRegion(kept, box, px, size) {
    if (!kept.length) return true;
    const bw = box.w || 0;
    const bh = box.h || 0;
    if (bh < 7 || (kept.length <= 3 && bw > 18 * bh && bh < 14)) return true;
    if (bw < 22 || bh < 22) return false;
    if (kept.length <= 4 && px.inkFill !== null && px.inkFill < 0.20 && px.meanCrossings !== null && px.meanCrossings <= 2.6) {
      return true;
    }
    if (kept.length <= 2 && px.inkFill === null) {
      const hollow = kept.every((c) => {
        const cw = c.x1 - c.x0;
        const ch = c.y1 - c.y0;
        return cw >= 24 && ch >= 24 && typeof c.n === 'number' && c.n < 0.22 * cw * ch;
      });
      if (hollow) return true;
    }
    if (kept.length <= 2 && px.maxHoleShare >= 0.32 && px.meanCrossings !== null && px.meanCrossings <= 2.4) return true;
    if (kept.length === 1 && bw >= 1.2 * size && bh >= 1.2 * size && px.meanCrossings !== null && px.meanCrossings <= 2.3 && px.inkFill < 0.20) return true;
    if (px.axisDominance >= 0.58 && (kept.length <= 8 || (px.meanCrossings !== null && px.meanCrossings <= 8.5))) return true;
    if (kept.length === 1 && px.inkFill !== null && px.inkFill < 0.09 && px.meanCrossings !== null && px.meanCrossings < 6.5) return true;
    // Overlapping filled blobs / dense circular scatter markers lacking thin elongated pen strokes
    if (px.inkFill !== null && px.inkFill > 0.36 && bh >= 14) {
      const thickBlobs = kept.length <= 10 && (px.meanCrossings === null || px.meanCrossings <= 10) && px.meanStrokeWidth >= 0.34 * Math.max(6, size);
      const compactFilled = kept.length <= 6 && px.inkFill > 0.40;
      const circleChain = kept.length <= 5 && (px.eulerHoles >= 1 || px.meanStrokeWidth >= 0.30 * Math.min(Math.max(6, size), bh)) && (px.meanCrossings === null || px.meanCrossings <= 4.8);
      if (thickBlobs || compactFilled || circleChain) return true;
    }
    // Scatter-plot marker cluster (both sparse and overlapping circular/square markers, never wide text lines)
    if (kept.length >= 4 && px.inkFill !== null) {
      let markers = 0;
      for (const c of kept) {
        const cw = c.x1 - c.x0;
        const ch = c.y1 - c.y0;
        if (cw <= 28 && ch <= 28 && cw >= 0.72 * ch && ch >= 0.72 * cw && typeof c.n === 'number' && c.n >= 0.42 * cw * ch) {
          markers++;
        }
      }
      if ((px.inkFill < 0.14 && kept.length >= 6 && markers >= 0.35 * kept.length) ||
          (px.inkFill > 0.34 && markers >= 0.45 * kept.length && (px.meanCrossings === null || px.meanCrossings <= Math.min(14, 1.2 * kept.length)))) {
        return true;
      }
    }
    return false;
  }

  /** Score one row of separate glyphs for typeset print regularity. */
  function scoreRow(row, size) {
    if (row.length < MIN_PRINT_GLYPHS) {
      return { print: false, baselineResidual: 1, topBimodality: 0, topUnimodality: 0, onBaselineShare: 0, density: 0, glyphHeightCV: 1, glyphPitchCV: 1, glyphRegularity: 0 };
    }
    const base = fitLine(row.map((g) => [(g.x0 + g.x1) / 2, g.y1]), 2 * size);
    const tolPx = Math.max(0.14 * size, 1.8);
    const core = row.filter((g) => {
      const gh = g.y1 - g.y0;
      const gw = g.x1 - g.x0;
      const baseY = base.m * ((g.x0 + g.x1) / 2) + base.c;
      return !((baseY - g.y1 > tolPx) && gh < 0.75 * size && gw < 0.45 * size);
    });
    const used = core.length >= MIN_PRINT_GLYPHS ? core : row;
    const fit = used === row ? base : fitLine(used.map((g) => [(g.x0 + g.x1) / 2, g.y1]), 2 * size);

    const tolNorm = Math.max(0.14, 1.8 / size);
    const res = used.map((g) => (g.y1 - (fit.m * ((g.x0 + g.x1) / 2) + fit.c)) / size);
    const onBaselineShare = res.filter((r) => Math.abs(r) <= tolNorm).length / res.length;
    const absSorted = res.map((r) => Math.abs(r)).sort((a, b) => a - b);
    const trimCount = Math.max(MIN_PRINT_GLYPHS, Math.ceil(0.8 * absSorted.length));
    let varAcc = 0;
    for (let i = 0; i < trimCount; i++) varAcc += absSorted[i] * absSorted[i];
    const baselineResidual = varAcc / trimCount;

    const rise = used.map((g) => (fit.m * ((g.x0 + g.x1) / 2) + fit.c - g.y0) / size).sort((p, q) => p - q);
    let best1 = 0;
    let best2 = 0;
    let bestA = rise[0];
    let bestB = rise[0];
    for (let a = 0; a < rise.length; a++) {
      let n1 = 0;
      for (let k = 0; k < rise.length; k++) if (Math.abs(rise[k] - rise[a]) <= tolNorm) n1++;
      if (n1 > best1) best1 = n1;
      for (let b = a; b < rise.length; b++) {
        let n2 = 0;
        for (let k = 0; k < rise.length; k++) {
          if (Math.abs(rise[k] - rise[a]) <= tolNorm || Math.abs(rise[k] - rise[b]) <= tolNorm) n2++;
        }
        if (n2 > best2) { best2 = n2; bestA = rise[a]; bestB = rise[b]; }
      }
    }
    const topUnimodality = best1 / rise.length;
    const topBimodality = best2 / rise.length;

    const levelErrs = [];
    for (let k = 0; k < rise.length; k++) {
      const ref = Math.abs(rise[k] - bestA) <= Math.abs(rise[k] - bestB) ? bestA : bestB;
      levelErrs.push(Math.abs(rise[k] - ref) / Math.max(0.5, ref));
    }
    const glyphHeightCV = meanOf(levelErrs);

    const sortedX = used.slice().sort((a, b) => a.x0 - b.x0);
    const x0 = sortedX[0].x0;
    const x1 = Math.max(...sortedX.map((g) => g.x1));
    const spanDensity = used.length / Math.max(1, (x1 - x0) / size);
    const gaps = [];
    const steps = [];
    for (let i = 1; i < sortedX.length; i++) {
      gaps.push(Math.max(0, sortedX[i].x0 - sortedX[i - 1].x1));
      const dx = (sortedX[i].x0 + sortedX[i].x1) * 0.5 - (sortedX[i - 1].x0 + sortedX[i - 1].x1) * 0.5;
      if (dx > 0) steps.push(dx);
    }
    const medGap = median(gaps);
    let gapSum = 0;
    for (const g of gaps) gapSum += Math.min(g, Math.max(size * 0.9, 2.2 * medGap));
    const widthSum = sortedX.reduce((s, g) => s + (g.x1 - g.x0), 0);
    const localDensity = used.length / Math.max(1, (widthSum + gapSum) / size);
    const density = Math.max(spanDensity, 0.88 * localDensity);

    const medStep = median(steps);
    const wordSteps = medStep > 0 ? steps.filter((d) => d <= 2.1 * medStep) : steps;
    const stepMean = meanOf(wordSteps);
    const glyphPitchCV = wordSteps.length >= 3 && stepMean > 0 ? stdOf(wordSteps, stepMean) / stepMean : 0.25;
    const glyphRegularity = clamp01(1 - 2.2 * glyphHeightCV - 0.35 * Math.max(0, glyphPitchCV - 0.32));

    const tightPrint = onBaselineShare >= 0.68 && baselineResidual <= 0.012 && topBimodality >= 0.90 && glyphHeightCV <= 0.09;
    const print = (onBaselineShare >= 0.78 || tightPrint) &&
      baselineResidual <= 0.024 &&
      topBimodality >= 0.75 &&
      density >= 0.55 &&
      (used.length < 6 || glyphHeightCV <= 0.22);

    return { print, baselineResidual, topBimodality, topUnimodality, onBaselineShare, density, glyphHeightCV, glyphPitchCV, glyphRegularity };
  }

  /** Classify one stroke region as 'handwriting', 'print', 'diagram', or 'photo' (works with gray === null too). */
  function classifyRegion(strokes, gray, box, opts) {
    const kept = (strokes || []).filter((s) => s && s.keep !== false && s.x1 > s.x0 && s.y1 > s.y0);
    const regBox = box || (kept.length ? {
      x: Math.min(...kept.map((s) => s.x0)),
      y: Math.min(...kept.map((s) => s.y0)),
      w: Math.max(...kept.map((s) => s.x1)) - Math.min(...kept.map((s) => s.x0)),
      h: Math.max(...kept.map((s) => s.y1)) - Math.min(...kept.map((s) => s.y0)),
    } : { x: 0, y: 0, w: 0, h: 0 });

    const heights = kept.map((s) => s.y1 - s.y0);
    const tallHeights = heights.filter((h) => h >= 3);
    const size = median(tallHeights.length ? tallHeights : heights);
    const px = extractPixelFeatures(kept, gray, regBox, size, opts);

    if (px.isPhoto) {
      return {
        kind: 'photo', handwriting: false, print: false, diagram: true, photo: true,
        size, glyphs: kept.length, score: 0, confidence: 0.9, box: regBox,
        features: Object.assign({ baselineResidual: 1, topBimodality: 0, topUnimodality: 0, glyphRegularity: 0, ligatureRatio: 0 }, px),
      };
    }

    if (isDiagramRegion(kept, regBox, px, size)) {
      return {
        kind: 'diagram', handwriting: false, print: false, diagram: true, photo: false,
        size, glyphs: kept.length, score: 0, confidence: 0.85, box: regBox,
        features: Object.assign({ baselineResidual: 1, topBimodality: 0, topUnimodality: 0, glyphRegularity: 0, ligatureRatio: 0 }, px),
      };
    }

    const glyphs = kept.filter((s) => s.y1 - s.y0 >= 0.5 * size);
    const wide = glyphs.filter((g) => g.x1 - g.x0 > WIDE_LIGATURE * size);
    const wideSpan = wide.reduce((n, g) => n + (g.x1 - g.x0), 0);
    // Use true sum of glyph widths (at least regBox.w) so multi-row printed blocks never inflate ligatureRatio
    const glyphSpanSum = glyphs.reduce((n, g) => n + (g.x1 - g.x0), 0);
    const totalSpan = Math.max(1, regBox.w || 0, glyphSpanSum);
    const ligatureRatio = clamp01(wideSpan / totalSpan);

    const baseFeatures = {
      baselineResidual: 1, topBimodality: 0, topUnimodality: 0, onBaselineShare: 0, density: 0,
      glyphHeightCV: 1, glyphPitchCV: 1, glyphRegularity: 0, ligatureRatio,
      multiPeakCount: px.multiPeakCount, multiPeakShare: px.multiPeakShare,
      strokeWidthCV: px.strokeWidthCV, meanStrokeWidth: px.meanStrokeWidth,
      slantDispersion: px.slantDispersion, verticalStemPeak: px.verticalStemPeak,
      axisDominance: px.axisDominance, orientationEntropy: px.orientationEntropy,
      meanCrossings: px.meanCrossings, inkFill: px.inkFill, eulerHoles: px.eulerHoles,
    };

    if (size < 3 || regBox.h < 7) {
      return { kind: 'diagram', handwriting: false, print: false, diagram: true, photo: false, size, glyphs: glyphs.length, score: 0, confidence: 0.7, box: regBox, features: baseFeatures };
    }

    const nonWide = glyphs.filter((g) => !wide.includes(g));
    // Let row geometry judge multi-glyph blocks when enough separate glyphs exist (e.g., a 3-5 row B&W serif
    // paragraph with a few touching italic pairs, or a printed header touched by 1 ascender).
    const evaluateRowsFirst = (nonWide.length >= 8 && wide.length <= 2 && ligatureRatio <= 0.30) ||
      (nonWide.length >= 12 && ligatureRatio <= 0.18 && (px.strokeWidthCV <= 0.28 || px.slantDispersion <= 0.22));
    const hasCursiveCrossings = px.meanCrossings === null || px.meanCrossings >= 3.2;
    if (!evaluateRowsFirst && hasCursiveCrossings && (ligatureRatio > 0.14 || (px.multiPeakCount >= 1 && px.multiPeakShare >= 0.20))) {
      const hwConf = clamp01(0.68 + 0.25 * Math.max(ligatureRatio, px.multiPeakShare) + 0.08 * Math.min(1, px.multiPeakCount / 2));
      return { kind: 'handwriting', handwriting: true, print: false, diagram: false, photo: false, size, glyphs: glyphs.length, score: 0.1, confidence: hwConf, box: regBox, features: baseFeatures };
    }

    if (glyphs.length < MIN_PRINT_GLYPHS) {
      const denseJoined = px.meanCrossings !== null &&
        px.meanCrossings >= 4.0 * Math.max(1, glyphs.length) &&
        regBox.w >= 45 && regBox.h >= 22 && px.axisDominance < 0.45 &&
        (px.inkFill === null || px.inkFill <= 0.36);
      return { kind: 'handwriting', handwriting: true, print: false, diagram: false, photo: false, size, glyphs: glyphs.length, score: 0.2, confidence: denseJoined ? 0.78 : 0.32, box: regBox, features: baseFeatures };
    }

    // Group glyphs into rows anchored on each row's own core baseline (never chaining across descenders!)
    const rows = [];
    const sorted = nonWide.slice().sort((p, q) => p.y1 - q.y1);
    const stacked = regBox.h > 2.2 * size;
    for (const g of sorted) {
      if (!stacked) {
        if (!rows.length) rows.push({ anchor: g.y1, items: [g] });
        else rows[0].items.push(g);
        continue;
      }
      const cur = rows[rows.length - 1];
      if (cur && g.y1 - cur.anchor <= 0.85 * size) {
        cur.items.push(g);
        // Keep anchor pinned to the median of the first core glyphs in this row, immune to descenders
        if (cur.items.length <= 7) cur.anchor = median(cur.items.map((x) => x.y1));
      } else {
        rows.push({ anchor: g.y1, items: [g] });
      }
    }

    let inPrint = 0; let resSum = 0; let topSum = 0; let uniSum = 0;
    let baseSum = 0; let densSum = 0; let regSum = 0; let hCvSum = 0; let pCvSum = 0; let weight = 0;
    for (const rowObj of rows) {
      const r = rowObj.items;
      const rs = scoreRow(r, size);
      if (rs.print) inPrint += r.length;
      if (r.length >= MIN_PRINT_GLYPHS) {
        resSum += rs.baselineResidual * r.length;
        topSum += rs.topBimodality * r.length;
        uniSum += rs.topUnimodality * r.length;
        baseSum += rs.onBaselineShare * r.length;
        densSum += rs.density * r.length;
        regSum += rs.glyphRegularity * r.length;
        hCvSum += rs.glyphHeightCV * r.length;
        pCvSum += rs.glyphPitchCV * r.length;
        weight += r.length;
      }
    }

    const baselineResidual = weight ? resSum / weight : 1;
    const topBimodality = weight ? topSum / weight : 0;
    const topUnimodality = weight ? uniSum / weight : 0;
    const onBaselineShare = weight ? baseSum / weight : 0;
    const density = weight ? densSum / weight : 0;
    const glyphRegularity = weight ? regSum / weight : 0;
    const glyphHeightCV = weight ? hCvSum / weight : 1;
    const glyphPitchCV = weight ? pCvSum / weight : 1;

    baseFeatures.baselineResidual = baselineResidual;
    baseFeatures.topBimodality = topBimodality;
    baseFeatures.topUnimodality = topUnimodality;
    baseFeatures.onBaselineShare = onBaselineShare;
    baseFeatures.density = density;
    baseFeatures.glyphRegularity = glyphRegularity;
    baseFeatures.glyphHeightCV = glyphHeightCV;
    baseFeatures.glyphPitchCV = glyphPitchCV;

    const handDispersion = px.strokeWidthCV > 0.36 && px.slantDispersion > 0.26;
    const rulerStraight = (baselineResidual <= 0.008 && topBimodality >= 0.85 && px.slantDispersion <= 0.22 && ligatureRatio === 0) ||
      (baselineResidual <= 0.006 && topBimodality >= 0.92 && glyphHeightCV <= 0.10 && px.strokeWidthCV <= 0.26 && ligatureRatio <= 0.12);
    const extremeJitter = !rulerStraight && (px.strokeWidthCV > 0.58 || px.slantDispersion > 0.44);
    const touchedOk = ligatureRatio <= 0.14 || (
      inPrint >= 0.85 * sorted.length && baselineResidual <= 0.015 && topBimodality >= 0.85 && px.strokeWidthCV <= 0.28
    );
    // Multi-row printed blocks (2, 3, 4, 5+ rows) with ruler-straight baselines, strong top bimodality, low stroke-width
    // CV, and upright slant are typeset print regardless of row count or occasional touching italic serif pairs.
    const multiRowPrint = stacked &&
      weight >= 12 &&
      ligatureRatio <= 0.16 &&
      baselineResidual <= 0.012 &&
      topBimodality >= 0.78 &&
      px.strokeWidthCV <= 0.28 &&
      px.slantDispersion <= 0.22;
    const isPrint = multiRowPrint || (inPrint >= MIN_PRINT_GLYPHS && inPrint >= 0.78 * sorted.length && touchedOk && !handDispersion && !extremeJitter);

    const printScore = isPrint
      ? clamp01(Math.max(0.55, 0.5 * topBimodality + 0.3 * glyphRegularity + 0.2 * onBaselineShare) * (1 - Math.min(0.4, baselineResidual * 12)))
      : clamp01(Math.min(0.48, topBimodality * 0.4));

    const hwEvidence = clamp01(
      0.35 * clamp01(baselineResidual / 0.06) +
      0.25 * clamp01(1 - topBimodality) +
      0.20 * clamp01(1 - glyphRegularity) +
      0.10 * clamp01(px.strokeWidthCV / 0.5) +
      0.10 * clamp01(px.slantDispersion / 0.4)
    );
    const confidence = isPrint ? printScore : Math.max(0.52, clamp01(0.45 + 0.55 * hwEvidence));

    return {
      kind: isPrint ? 'print' : 'handwriting',
      handwriting: !isPrint,
      print: isPrint,
      diagram: false,
      photo: false,
      size,
      glyphs: glyphs.length,
      score: printScore,
      confidence,
      box: regBox,
      features: baseFeatures,
    };
  }

  PDFStudy.hwDetectFeatures = {
    fitLine,
    extractPixelFeatures,
    isDiagramRegion,
    scoreRow,
    classifyRegion,
    MIN_PRINT_GLYPHS,
    WIDE_LIGATURE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwDetectFeatures;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
