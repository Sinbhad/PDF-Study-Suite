/**
 * Deterministic stroke-level handwriting detection and region classification (DOM-free).
 *   clusterHandwritingPaths(paths, lines, pageSize)
 *     Analyzes PDF vector path bounds (ink-geometry.js) outside typed text lines, removes rules,
 *     borders, and regular grid/template patterns, clusters nearby pen strokes spatially into
 *     readBoxes, and triggers mixed-page recognition when >= 18 clustered pen strokes appear.
 *   classifyRegion(strokes, gray, box)
 *     Classifies a region's connected strokes (and optional gray pixels) as 'print',
 *     'handwriting', or 'diagram' using baseline residual variance, top-line bimodality,
 *     stroke-width variation, slant dispersion, horizontal ligature ratio, and line-art checks.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const MIN_STROKE_PT = 1.5;
  const MAX_PAGE_SHARE = 0.22;
  const MAX_CURSIVE_WIDTH_SHARE = 0.75;
  const MAX_CURSIVE_HEIGHT_SHARE = 0.12;
  const MAX_ASPECT = 18;
  const MAX_CURSIVE_ASPECT = 45;
  const MIN_CLUSTERED_STROKES = 18;
  const MIN_CLUSTER_SIZE = 4;
  const MIN_CURSIVE_COMPLEXITY = 36;
  const MIN_CURSIVE_SINUOSITY = 1.08;
  const MAX_PEN_LINE_WIDTH = 18;
  const HIGHLIGHTER_MIN_WIDTH = 7.5;

  const MIN_PRINT_GLYPHS = 4;
  const WIDE_LIGATURE = 2.4;

  const hasPathMeta = (p) => Boolean(
    p && typeof p.stroked === 'boolean' && (
      (p.subpaths || 0) > 0 || (p.segments || 0) > 0 || (p.curves || 0) > 0 || p.isRect === true
    )
  );

  const pathComplexity = (p) => (p.segments || 0) + 2 * (p.curves || 0);

  const pathSinuosity = (p) => {
    const arc = Number(p.arcLen) || 0;
    const chord = Number(p.chordLen) || 0;
    if (!(arc > 0)) return 0;
    return chord > 1e-4 ? arc / chord : 2.5;
  };

  const median = (arr) => {
    if (!arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  };

  const meanOf = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

  const stdOf = (arr, m) => {
    if (arr.length < 2) return 0;
    const mu = m !== undefined ? m : meanOf(arr);
    let acc = 0;
    for (let i = 0; i < arr.length; i++) {
      const d = arr[i] - mu;
      acc += d * d;
    }
    return Math.sqrt(acc / arr.length);
  };

  /** Normalize a typed line or box into { x, y, w, h }. */
  function toBox(item) {
    if (!item) return null;
    if (typeof item.x === 'number' && typeof item.y === 'number') {
      return { x: item.x, y: item.y, w: Math.max(0, item.w || 0), h: Math.max(0, item.h || 0) };
    }
    if (typeof item.x0 === 'number' && typeof item.topY === 'number') {
      return {
        x: item.x0,
        y: item.topY,
        w: Math.max(0, (item.x1 || 0) - item.x0),
        h: Math.max(0, (item.bottomY || 0) - item.topY),
      };
    }
    return null;
  }

  function boxesOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function overlapArea(a, b) {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /** True when a rich stroke sits on top of a typed text line (underline/bullet/decoration), not merely grazing its margin pad. */
  function strokeOnTypedLine(p, lp) {
    const pad = Number(p.lineWidth) >= HIGHLIGHTER_MIN_WIDTH ? p.lineWidth / 2 : 0;
    const box = pad > 0
      ? { x: p.x - pad, y: p.y - pad, w: p.w + 2 * pad, h: p.h + 2 * pad }
      : p;
    if (!boxesOverlap(box, lp)) return false;
    const area = overlapArea(box, lp);
    const pArea = Math.max(1e-4, box.w * box.h);
    if (area / pArea >= 0.35) return true;
    const cy = box.y + box.h / 2;
    return cy >= lp.y && cy <= lp.y + lp.h;
  }

  /**
   * True for thick flat highlighter ribbons/swipes (lineWidth >= 7.5pt whose transverse centerline
   * excursion is too shallow relative to nib width to form legible handwritten letters).
   * Preserves thick-marker handwriting where letter height >= ~2.8-3x lineWidth.
   */
  function isHighlighterRibbon(p, sinu) {
    const lw = Number(p.lineWidth) || 0;
    if (!(lw >= HIGHLIGHTER_MIN_WIDTH)) return false;
    const minSide = Math.min(p.w, p.h);
    const maxSide = Math.max(p.w, p.h);
    if (minSide < 2.2 * lw) return true;
    if (maxSide >= 6 * Math.max(1, minSide) && (minSide < 2.8 * lw || sinu < 1.35)) return true;
    return false;
  }

  /** Smallest positive lattice step in a sorted coordinate list when points sit on a regular grid. */
  function dominantStep(vals) {
    if (vals.length < 4) return 0;
    const sorted = vals.slice().sort((a, b) => a - b);
    const uniq = [];
    for (let i = 0; i < sorted.length; i++) {
      if (!uniq.length || sorted[i] - uniq[uniq.length - 1] > 1.2) uniq.push(sorted[i]);
    }
    if (uniq.length < 2) return 0;
    const diffs = [];
    for (let i = 1; i < uniq.length; i++) diffs.push(uniq[i] - uniq[i - 1]);
    const step = median(diffs);
    if (step <= 0.5) return 0;
    let aligned = 0;
    const origin = uniq[0];
    for (let i = 0; i < sorted.length; i++) {
      const rem = Math.abs(((sorted[i] - origin) / step) - Math.round((sorted[i] - origin) / step)) * step;
      if (rem <= 1.5) aligned++;
    }
    return aligned / sorted.length >= 0.85 ? step : 0;
  }

  /** Detect uniform-size lattice patterns (dot/grid templates, touching table cells, uniform diagram arrays). */
  function latticeInfo(strokes) {
    const n = strokes.length;
    if (n < 6) return { uniform: false, regular: false, mw: 0, mh: 0, dx: 0, dy: 0, spanW: 0, spanH: 0 };
    const ws = strokes.map((s) => s.w);
    const hs = strokes.map((s) => s.h);
    const mw = median(ws);
    const mh = median(hs);
    let same = 0;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const s = strokes[i];
      if (Math.abs(s.w - mw) <= 1.2 && Math.abs(s.h - mh) <= 1.2) same++;
      if (s.x < minX) minX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.x + s.w > maxX) maxX = s.x + s.w;
      if (s.y + s.h > maxY) maxY = s.y + s.h;
    }
    const uniform = same / n >= 0.85;
    if (!uniform) {
      return { uniform: false, regular: false, mw, mh, dx: 0, dy: 0, spanW: maxX - minX, spanH: maxY - minY };
    }
    const dx = dominantStep(strokes.map((s) => s.x + s.w / 2));
    const dy = dominantStep(strokes.map((s) => s.y + s.h / 2));
    return {
      uniform: true,
      regular: dx > 0 && dy > 0,
      mw,
      mh,
      dx,
      dy,
      spanW: maxX - minX,
      spanH: maxY - minY,
    };
  }

  /** Remove 1D periodic tick/dash strips and page-wide uniform grid/template strokes. */
  function filterTemplates(strokes, pageW, pageH) {
    if (!strokes.length) return strokes;
    const info = latticeInfo(strokes);
    if (info.uniform && info.regular) {
      const spansPage = info.spanW >= 0.65 * pageW && info.spanH >= 0.65 * pageH;
      const touchingGrid = Math.abs(info.dx - info.mw) <= 1.5 && Math.abs(info.dy - info.mh) <= 1.5;
      const diagramGrid = info.mw >= 20 && info.mh >= 14 && strokes.length < 150;
      if (spansPage || touchingGrid || diagramGrid) return [];
    }
    // Check 1D axis-aligned sequences (axis ticks, dashed dividers) with no 2D neighbor strokes
    const drop = new Uint8Array(strokes.length);
    const mark1D = (horizontal) => {
      const buckets = new Map();
      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        const key = Math.round((horizontal ? s.y + s.h / 2 : s.x + s.w / 2) / 2);
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(i);
      }
      for (const idxs of buckets.values()) {
        if (idxs.length < 6) continue;
        const sub = idxs.map((idx) => strokes[idx]);
        const mw = median(sub.map((s) => s.w));
        const mh = median(sub.map((s) => s.h));
        const same = sub.filter((s) => Math.abs(s.w - mw) <= 1 && Math.abs(s.h - mh) <= 1).length / sub.length;
        if (same < 0.85) continue;
        const pos = sub.map((s) => (horizontal ? s.x + s.w / 2 : s.y + s.h / 2)).sort((a, b) => a - b);
        const steps = [];
        for (let k = 1; k < pos.length; k++) steps.push(pos[k] - pos[k - 1]);
        const mStep = median(steps);
        if (mStep <= 0 || stdOf(steps, mStep) / mStep > 0.15) continue;
        const thinTick = mw <= 3.5 || mh <= 3.5;
        if (!thinTick) {
          // Non-thin 1D dashes only drop when isolated from any perpendicular row/column
          const idSet = new Set(idxs);
          const perp = horizontal ? median(sub.map((s) => s.y + s.h / 2)) : median(sub.map((s) => s.x + s.w / 2));
          const hasNeighborRow = strokes.some((o, idx) => {
            if (idSet.has(idx)) return false;
            const op = horizontal ? o.y + o.h / 2 : o.x + o.w / 2;
            return Math.abs(op - perp) <= 32;
          });
          if (hasNeighborRow) continue;
        }
        for (const idx of idxs) drop[idx] = 1;
      }
    };
    mark1D(true);
    mark1D(false);
    return drop.some(Boolean) ? strokes.filter((_, i) => !drop[i]) : strokes;
  }

  /** Evaluate one spatial stroke cluster, separating stylus handwriting from vector diagrams. */
  function evaluateCluster(grp, minPage) {
    if (grp.length < 2) return null;
    const richStrokes = grp.filter((s) => s.rich);
    if (!richStrokes.length) {
      if (grp.length < MIN_CLUSTER_SIZE) return null;
      // Legacy box-only paths (no sub-op metadata): keep safe conservative diagram filters
      const maxDimMed = median(grp.map((s) => Math.max(s.w, s.h)));
      const areaMed = median(grp.map((s) => s.w * s.h));
      if (grp.length < 80 && maxDimMed > 0.065 * minPage && areaMed > 600) return null;
      const li = latticeInfo(grp);
      if (li.uniform && li.regular) {
        const touching = Math.abs(li.dx - li.mw) <= 1.5 && Math.abs(li.dy - li.mh) <= 1.5;
        const largeBoxes = li.mw >= 20 && li.mh >= 14 && grp.length < 150;
        if (touching || largeBoxes) return null;
      }
      return { rich: false, cursiveTriggered: false, complexity: 0, sinuosity: 0, confidence: 0 };
    }

    const openStroked = richStrokes.filter((s) => s.stroked && !s.filled && !s.closed);
    const openShare = openStroked.length / grp.length;
    if (openShare < 0.6) return null;

    let totalSegs = 0;
    let totalCurves = 0;
    let totalOrtho = 0;
    let totalArc = 0;
    let totalChord = 0;
    let roundCapCount = 0;
    const turnVars = [];
    for (let i = 0; i < richStrokes.length; i++) {
      const s = richStrokes[i];
      totalSegs += s.segments;
      totalCurves += s.curves;
      totalOrtho += s.orthoSegs;
      totalArc += s.arcLen;
      totalChord += s.chordLen;
      if (s.roundCap) roundCapCount += 1;
      if (s.turnVar > 0) turnVars.push(s.turnVar);
    }
    const totalComplexity = totalSegs + 2 * totalCurves;
    const sinuosity = totalChord > 1e-4 ? totalArc / totalChord : (totalArc > 0 ? 2.5 : 0);
    const orthoRatio = totalSegs > 0 ? totalOrtho / totalSegs : 0;
    const meanTurnVar = meanOf(turnVars);
    const roundCapShare = roundCapCount / richStrokes.length;

    // 2-3 stroke clusters are accepted only when every stroke is open and the cluster is clearly rich continuous cursive/derivation
    if (grp.length < MIN_CLUSTER_SIZE) {
      if (openShare < 1 || totalComplexity < MIN_CURSIVE_COMPLEXITY || sinuosity <= MIN_CURSIVE_SINUOSITY) return null;
      if (totalArc < 120) return null;
      if (totalCurves < 6 && !(meanTurnVar > 0.02 && meanTurnVar < 3.5)) return null;
    }

    const hs = grp.map((s) => s.h);
    const medH = median(hs);
    const hMean = meanOf(hs);
    const hCV = hMean > 0 ? stdOf(hs, hMean) / hMean : 1;
    const minDimMed = median(grp.map((s) => Math.min(s.w, s.h)));
    const richCursive = totalComplexity >= MIN_CURSIVE_COMPLEXITY && sinuosity > MIN_CURSIVE_SINUOSITY;
    const maxMedH = (richCursive ? MAX_PAGE_SHARE : MAX_CURSIVE_HEIGHT_SHARE) * minPage;
    if (medH < 2.5 || medH > maxMedH) return null;
    if (grp.length < 80 && minDimMed > 0.055 * minPage && (!richCursive || totalComplexity / grp.length < 10)) return null;
    const maxHCV = totalCurves >= 6 ? 1.35 : 0.95;
    if (hCV > maxHCV) return null;

    const li = latticeInfo(grp);
    if (li.uniform && li.regular) {
      const touching = Math.abs(li.dx - li.mw) <= 1.5 && Math.abs(li.dy - li.mh) <= 1.5;
      const largeBoxes = li.mw >= 20 && li.mh >= 14 && grp.length < 150;
      if (touching || largeBoxes) return null;
    }
    // Identical polyline icons/resistors/markers have uniform boxes and identical segment counts
    if (li.uniform && totalCurves === 0 && grp.length < 30) {
      const comps = richStrokes.map(pathComplexity);
      if (stdOf(comps) <= 0.5) return null;
    }
    // Orthogonal wireframes (circuits, CAD, flowcharts, tables)
    if (totalCurves === 0 && orthoRatio >= 0.72) return null;
    const denseShortStrokes = grp.length >= 150 && orthoRatio < 0.5 && medH <= 25;
    if (!denseShortStrokes) {
      if (sinuosity <= 1.03 && totalCurves < 6) return null;
      if (totalCurves === 0 && meanTurnVar <= 0.01) return null;
    }

    const cursiveTriggered = totalComplexity >= MIN_CURSIVE_COMPLEXITY
      && sinuosity > MIN_CURSIVE_SINUOSITY
      && (totalCurves >= 3 || meanTurnVar > 0.015);

    const compNorm = Math.min(1, totalComplexity / 80);
    const sinuNorm = Math.min(1, Math.max(0, (sinuosity - 1) / 0.6));
    const turnBonus = Math.min(1, meanTurnVar / 0.25);
    const confidence = Math.round(
      Math.max(0.55, Math.min(0.98, 0.55 + 0.14 * compNorm + 0.12 * sinuNorm + 0.08 * openShare + 0.05 * turnBonus + 0.04 * roundCapShare)) * 1000
    ) / 1000;

    return { rich: true, cursiveTriggered, complexity: totalComplexity, sinuosity, confidence };
  }

  /**
   * Pure geometric analyzer on PDF vector paths (ink-geometry.js).
   * Supports both rich sub-command path descriptors (open stroked cursive/stylus notes vs vector diagrams)
   * and legacy {x, y, w, h} bounds (safe >= 18 clustered strokes threshold).
   * @param {object[]} paths
   * @param {object[]} lines typed page lines (line-builder.js or {x,y,w,h})
   * @param {{width?:number,height?:number,w?:number,h?:number}} pageSize
   * @returns {{triggered:boolean, confidence:number, strokeCount:number, clusteredCount:number, readBoxes:object[], clusters:object[]}}
   */
  function clusterHandwritingPaths(paths, lines, pageSize) {
    const empty = { triggered: false, confidence: 0, strokeCount: 0, clusteredCount: 0, readBoxes: [], clusters: [] };
    if (!Array.isArray(paths) || !paths.length || !pageSize) return empty;
    const pageW = Number(pageSize.width || pageSize.w) || 0;
    const pageH = Number(pageSize.height || pageSize.h) || 0;
    const minPage = Math.min(pageW, pageH);
    if (!(minPage > 0)) return empty;

    const maxStroke = MAX_PAGE_SHARE * minPage;
    const linePads = [];
    for (const l of lines || []) {
      const b = toBox(l);
      if (b && b.w > 0 && b.h > 0) {
        linePads.push({ x: b.x - 18, y: b.y - 4, w: b.w + 28, h: b.h + 8 });
      }
    }

    const candidates = [];
    for (let i = 0; i < paths.length; i++) {
      const p = paths[i];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.w) || !Number.isFinite(p.h)) continue;
      if (p.w < MIN_STROKE_PT || p.h < MIN_STROKE_PT) continue;

      const rich = hasPathMeta(p);
      if (rich) {
        if (p.filled && !p.stroked) continue;
        if (p.dashed || p.isRect) continue;
        if (Number.isFinite(p.lineWidth) && p.lineWidth > MAX_PEN_LINE_WIDTH) continue;

        const segs = Number(p.segments) || 0;
        const curves = Number(p.curves) || 0;
        const orthoSegs = Number(p.orthoSegs) || 0;
        const arc = Number(p.arcLen) || 0;
        const chord = Number(p.chordLen) || 0;
        const turnVar = Number(p.turnVar) || 0;

        // Straight rules, axis ticks, cross markers, long connectors, and hatched lines
        if (segs <= 2 && curves === 0 && arc > 0 && chord > 0.98 * arc
          && (orthoSegs === segs || Math.max(p.w, p.h) > 25)) continue;
        // Purely orthogonal Manhattan polylines (circuit wires, flowchart connectors, table/CAD edges)
        if (curves === 0 && (Math.max(p.w, p.h) > 20 || segs >= 5)
          && ((segs >= 3 && orthoSegs === segs) || (segs >= 4 && orthoSegs / segs >= 0.85))) continue;
        // Long simple piecewise-linear connectors / circuit wires / chart axes
        if (curves === 0 && segs <= 4 && Math.max(p.w, p.h) > 0.08 * minPage) continue;
        // Closed polygons/circles rejected unless tiny organic handwritten loop like 'o'
        if (p.closed) {
          const tinyLoop = !p.filled
            && p.w <= 0.045 * minPage && p.h <= 0.045 * minPage && p.w * p.h <= 600
            && (curves >= 1 || (segs >= 6 && turnVar > 0.02));
          if (!tinyLoop) continue;
        }

        const aspect = p.w / p.h;
        const comp = pathComplexity(p);
        const sinu = pathSinuosity(p);
        if (isHighlighterRibbon(p, sinu)) continue;
        const wideCursive = p.stroked && !p.filled && !p.closed && !p.isRect && !p.dashed
          && p.w <= MAX_CURSIVE_WIDTH_SHARE * pageW
          && p.h >= 3.5 && p.h <= maxStroke
          && aspect <= MAX_CURSIVE_ASPECT
          && comp >= 8 && sinu > MIN_CURSIVE_SINUOSITY && arc > 1.05 * Math.max(p.w, p.h)
          && (turnVar > 0.015 || curves >= 3);
        if (p.h > maxStroke || (p.w > maxStroke && !wideCursive)) continue;
        if (!wideCursive && (aspect > MAX_ASPECT || aspect < 1 / MAX_ASPECT)) continue;
        if (linePads.some((lp) => strokeOnTypedLine(p, lp))) continue;

        candidates.push({
          x: p.x,
          y: p.y,
          w: p.w,
          h: p.h,
          rich: true,
          stroked: p.stroked,
          filled: Boolean(p.filled),
          closed: Boolean(p.closed),
          segments: segs,
          curves,
          orthoSegs: Number(p.orthoSegs) || 0,
          arcLen: arc,
          chordLen: chord,
          turnVar,
          roundCap: Boolean(p.roundCap),
        });
      } else {
        if (p.w > maxStroke || p.h > maxStroke) continue;
        const aspect = p.w / p.h;
        if (aspect > MAX_ASPECT || aspect < 1 / MAX_ASPECT) continue;
        if (linePads.some((lp) => boxesOverlap(p, lp))) continue;
        candidates.push({ x: p.x, y: p.y, w: p.w, h: p.h, rich: false });
      }
    }

    const filtered = filterTemplates(candidates, pageW, pageH);
    if (!filtered.length) return empty;

    const legacyGapX = Math.max(16, Math.min(28, 0.036 * minPage));
    const legacyGapY = Math.max(14, Math.min(22, 0.028 * minPage));
    const richGapX = Math.max(22, Math.min(36, 0.058 * minPage));
    const richGapY = Math.max(22, Math.min(36, 0.058 * minPage));
    const maxGapX = Math.max(legacyGapX, richGapX);
    const n = filtered.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i) => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    const unite = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    const byX = filtered.map((s, idx) => ({ s, idx })).sort((a, b) => a.s.x - b.s.x);
    for (let i = 0; i < n; i++) {
      const a = byX[i];
      const aRight = a.s.x + a.s.w;
      const aBot = a.s.y + a.s.h;
      for (let j = i + 1; j < n; j++) {
        const b = byX[j];
        const hGap = b.s.x - aRight;
        if (hGap > maxGapX) break;
        const bothRich = a.s.rich && b.s.rich;
        const gx = bothRich ? richGapX : legacyGapX;
        const gy = bothRich ? richGapY : legacyGapY;
        if (hGap > gx) continue;
        const vGap = Math.max(a.s.y - (b.s.y + b.s.h), b.s.y - aBot);
        if (vGap <= gy) unite(a.idx, b.idx);
      }
    }

    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(filtered[i]);
    }

    const clusters = [];
    let clusteredCount = 0;
    let cursiveTriggered = false;
    let bestConfidence = 0;
    for (const grp of groups.values()) {
      const ev = evaluateCluster(grp, minPage);
      if (!ev) continue;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const s of grp) {
        if (s.x < x0) x0 = s.x;
        if (s.y < y0) y0 = s.y;
        if (s.x + s.w > x1) x1 = s.x + s.w;
        if (s.y + s.h > y1) y1 = s.y + s.h;
      }
      const cl = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, count: grp.length };
      if (ev.rich) {
        cl.complexity = ev.complexity;
        cl.sinuosity = Math.round(ev.sinuosity * 1000) / 1000;
        cl.confidence = ev.confidence;
        if (ev.cursiveTriggered) cursiveTriggered = true;
        if (ev.confidence > bestConfidence) bestConfidence = ev.confidence;
      }
      clusters.push(cl);
      clusteredCount += grp.length;
    }

    clusters.sort((a, b) => a.y - b.y || a.x - b.x);
    const triggered = cursiveTriggered || clusteredCount >= MIN_CLUSTERED_STROKES;
    let confidence = 0;
    if (triggered) {
      confidence = bestConfidence > 0
        ? bestConfidence
        : Math.round(Math.min(0.85, 0.55 + 0.3 * Math.min(1, (clusteredCount - MIN_CLUSTERED_STROKES) / 80)) * 1000) / 1000;
    }
    const readBoxes = clusters.map((c) => ({ x: c.x, y: c.y, w: c.w, h: c.h }));
    return {
      triggered,
      confidence,
      strokeCount: filtered.length,
      clusteredCount,
      readBoxes,
      clusters,
    };
  }

  /** Robust straight line through (x, y) points: median of pairwise slopes, then median offset. */
  function fitLine(pts, minDx) {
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

  /** Extract gray pixel metrics inside a region: stroke-width CV, slant dispersion, fill, horizontal crossings. */
  function pixelFeatures(strokes, gray, box, size) {
    const empty = { strokeWidthCV: 0, slantDispersion: 0, inkFill: null, meanCrossings: null };
    if (!gray || !gray.data || !(gray.w > 0) || !(gray.h > 0)) return empty;
    const gw = gray.w;
    const gh = gray.h;
    const data = gray.data;
    const isInk = (v) => v < 180;

    // Region-level fill and scanline crossing count (distinguishes hollow diagrams/shapes from text)
    const bx0 = Math.max(0, Math.floor(box.x));
    const by0 = Math.max(0, Math.floor(box.y));
    const bx1 = Math.min(gw, Math.ceil(box.x + box.w));
    const by1 = Math.min(gh, Math.ceil(box.y + box.h));
    const bw = Math.max(1, bx1 - bx0);
    const bh = Math.max(1, by1 - by0);
    let boxInk = 0;
    for (let y = by0; y < by1; y++) {
      const o = y * gw;
      for (let x = bx0; x < bx1; x++) if (isInk(data[o + x])) boxInk++;
    }
    const inkFill = boxInk / (bw * bh);

    // Count horizontal ink transitions across the middle 60% of rows
    const cy0 = by0 + Math.floor(bh * 0.2);
    const cy1 = Math.max(cy0 + 1, by1 - Math.floor(bh * 0.2));
    let crossSum = 0;
    let crossRows = 0;
    for (let y = cy0; y < cy1; y++) {
      const o = y * gw;
      let transitions = 0;
      let prev = false;
      for (let x = bx0; x < bx1; x++) {
        const cur = isInk(data[o + x]);
        if (cur && !prev) transitions++;
        prev = cur;
      }
      if (transitions > 0) {
        crossSum += transitions;
        crossRows++;
      }
    }
    const meanCrossings = crossRows ? crossSum / crossRows : 0;

    const widths = [];
    const slants = [];
    for (const s of strokes) {
      const sx0 = Math.max(0, Math.floor(s.x0));
      const sy0 = Math.max(0, Math.floor(s.y0));
      const sx1 = Math.min(gw, Math.ceil(s.x1));
      const sy1 = Math.min(gh, Math.ceil(s.y1));
      const sw = sx1 - sx0;
      const sh = sy1 - sy0;
      if (sw < 2 || sh < 2) continue;

      // Measure horizontal run lengths on interior rows as local stroke-width samples
      const runSamples = [];
      let topSumX = 0;
      let topN = 0;
      let botSumX = 0;
      let botN = 0;
      const midY = sy0 + sh / 2;
      for (let y = sy0; y < sy1; y++) {
        const o = y * gw;
        let run = 0;
        for (let x = sx0; x <= sx1; x++) {
          const on = x < sx1 && isInk(data[o + x]);
          if (on) {
            run++;
            if (y < midY) { topSumX += x; topN++; } else { botSumX += x; botN++; }
          } else if (run > 0) {
            runSamples.push(run);
            run = 0;
          }
        }
      }
      if (runSamples.length) widths.push(median(runSamples));
      if (topN >= 2 && botN >= 2 && sh >= Math.max(6, 0.5 * size)) {
        slants.push((topSumX / topN - botSumX / botN) / Math.max(1, 0.5 * sh));
      }
    }

    const wMean = meanOf(widths);
    const strokeWidthCV = widths.length >= 3 && wMean > 0 ? stdOf(widths, wMean) / wMean : 0;
    const slantDispersion = slants.length >= 3 ? stdOf(slants) : 0;
    return { strokeWidthCV, slantDispersion, inkFill, meanCrossings };
  }

  /** Detect hollow/sparse non-text geometric line art (circles, boxes, triangles, arrows, compass icons). */
  function isDiagramRegion(kept, box, px, size) {
    if (!kept.length) return true;
    const bw = box.w || 0;
    const bh = box.h || 0;
    if (bw < 24 || bh < 24) return false;
    if (kept.length <= 4 && px.inkFill !== null && px.inkFill < 0.22 && px.meanCrossings !== null && px.meanCrossings <= 2.4) {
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
    // Single hollow closed loop at character scale+
    if (kept.length === 1 && bw >= 1.2 * size && bh >= 1.2 * size && px.meanCrossings !== null && px.meanCrossings <= 2.1 && px.inkFill < 0.2) {
      return true;
    }
    return false;
  }

  /** Evaluate baseline residual variance, top-line bimodality, and density on one row of strokes. */
  function scoreRow(row, size) {
    if (row.length < MIN_PRINT_GLYPHS) {
      return { print: false, baselineResidual: 1, topBimodality: 0, onBaselineShare: 0, density: 0 };
    }
    const base = fitLine(row.map((g) => [(g.x0 + g.x1) / 2, g.y1]), 2 * size);
    const tolPx = Math.max(0.14 * size, 1.8);

    // Exclude narrow mid-height punctuation (e.g. colons, hyphens) if enough core glyphs remain
    const core = row.filter((g) => {
      const gh = g.y1 - g.y0;
      const gw = g.x1 - g.x0;
      const baseY = base.m * ((g.x0 + g.x1) / 2) + base.c;
      const offAbove = baseY - g.y1 > tolPx;
      return !(offAbove && gh < 0.72 * size && gw < 0.4 * size);
    });
    const used = core.length >= MIN_PRINT_GLYPHS ? core : row;
    const fit = used === row ? base : fitLine(used.map((g) => [(g.x0 + g.x1) / 2, g.y1]), 2 * size);

    const res = used.map((g) => (g.y1 - (fit.m * ((g.x0 + g.x1) / 2) + fit.c)) / size);
    const onBaselineShare = res.filter((r) => Math.abs(r) <= Math.max(0.14, 1.8 / size)).length / res.length;
    const absSorted = res.map((r) => Math.abs(r)).sort((a, b) => a - b);
    const trimCount = Math.max(MIN_PRINT_GLYPHS, Math.ceil(0.8 * absSorted.length));
    let varAcc = 0;
    for (let i = 0; i < trimCount; i++) varAcc += absSorted[i] * absSorted[i];
    const baselineResidual = varAcc / trimCount;

    const tolNorm = Math.max(0.14, 1.8 / size);
    const rise = used.map((g) => (fit.m * ((g.x0 + g.x1) / 2) + fit.c - g.y0) / size).sort((p, q) => p - q);
    let bestHits = 0;
    for (let a = 0; a < rise.length; a++) {
      for (let b = a; b < rise.length; b++) {
        let hits = 0;
        for (let k = 0; k < rise.length; k++) {
          if (Math.abs(rise[k] - rise[a]) <= tolNorm || Math.abs(rise[k] - rise[b]) <= tolNorm) hits++;
        }
        if (hits > bestHits) bestHits = hits;
      }
    }
    const topBimodality = bestHits / rise.length;

    const x0 = Math.min(...used.map((g) => g.x0));
    const x1 = Math.max(...used.map((g) => g.x1));
    const spanDensity = used.length / Math.max(1, (x1 - x0) / size);
    // Measure tightest local density when spaces separate tokens (timestamps like "10:42 AM")
    let localDensity = spanDensity;
    if (used.length >= 4) {
      const sortedX = used.slice().sort((a, b) => a.x0 - b.x0);
      let gapSum = 0;
      const gaps = [];
      for (let i = 1; i < sortedX.length; i++) gaps.push(Math.max(0, sortedX[i].x0 - sortedX[i - 1].x1));
      const medGap = median(gaps);
      for (const g of gaps) gapSum += Math.min(g, Math.max(size, 2.5 * medGap));
      const widthSum = sortedX.reduce((s, g) => s + (g.x1 - g.x0), 0);
      localDensity = used.length / Math.max(1, (widthSum + gapSum) / size);
    }
    const density = Math.max(spanDensity, 0.85 * localDensity);
    const print = onBaselineShare >= 0.78 && baselineResidual <= 0.024 && topBimodality >= 0.75 && density >= 0.55;
    return { print, baselineResidual, topBimodality, onBaselineShare, density };
  }

  /**
   * Pure deterministic classifier distinguishing freehand print/cursive handwriting from
   * typeset print and non-text line art/diagrams.
   * @param {{x0:number,y0:number,x1:number,y1:number,n?:number,keep?:boolean}[]} strokes
   * @param {{data:Uint8Array|Uint8ClampedArray,w:number,h:number}|null} gray
   * @param {{x:number,y:number,w:number,h:number}} [box]
   * @returns {{kind:'print'|'handwriting'|'diagram', print:boolean, handwriting:boolean, diagram:boolean, size:number, glyphs:number, score:number, features:object}}
   */
  function classifyRegion(strokes, gray, box) {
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
    const px = pixelFeatures(kept, gray, regBox, size);

    if (isDiagramRegion(kept, regBox, px, size)) {
      return {
        kind: 'diagram',
        print: false,
        handwriting: false,
        diagram: true,
        size,
        glyphs: kept.length,
        score: 0,
        features: {
          baselineResidual: 1,
          topBimodality: 0,
          strokeWidthCV: px.strokeWidthCV,
          slantDispersion: px.slantDispersion,
          ligatureRatio: 0,
        },
      };
    }

    const glyphs = kept.filter((s) => s.y1 - s.y0 >= 0.5 * size);
    const wide = glyphs.filter((g) => g.x1 - g.x0 > WIDE_LIGATURE * size);
    const wideSpan = wide.reduce((n, g) => n + (g.x1 - g.x0), 0);
    const totalSpan = Math.max(1, regBox.w || glyphs.reduce((n, g) => n + (g.x1 - g.x0), 0));
    const ligatureRatio = Math.min(1, wideSpan / totalSpan);

    const out = {
      kind: 'handwriting',
      print: false,
      handwriting: true,
      diagram: false,
      size,
      glyphs: glyphs.length,
      score: 0,
      features: {
        baselineResidual: 1,
        topBimodality: 0,
        strokeWidthCV: px.strokeWidthCV,
        slantDispersion: px.slantDispersion,
        ligatureRatio,
      },
    };

    if (glyphs.length < MIN_PRINT_GLYPHS || size < 3 || ligatureRatio > 0.14) return out;

    const rows = [];
    const sorted = glyphs.filter((g) => !wide.includes(g)).sort((p, q) => p.y1 - q.y1);
    const stacked = regBox.h > 2.2 * size;
    for (const g of sorted) {
      const row = rows[rows.length - 1];
      if (row && (!stacked || g.y1 - row[row.length - 1].y1 <= 0.6 * size)) row.push(g);
      else rows.push([g]);
    }

    let inPrint = 0;
    let resSum = 0;
    let topSum = 0;
    let countWeight = 0;
    for (const r of rows) {
      const rs = scoreRow(r, size);
      if (rs.print) inPrint += r.length;
      if (r.length >= MIN_PRINT_GLYPHS) {
        resSum += rs.baselineResidual * r.length;
        topSum += rs.topBimodality * r.length;
        countWeight += r.length;
      }
    }

    const baselineResidual = countWeight ? resSum / countWeight : 1;
    const topBimodality = countWeight ? topSum / countWeight : 0;
    out.features.baselineResidual = baselineResidual;
    out.features.topBimodality = topBimodality;

    const handDispersion = px.strokeWidthCV > 0.34 && px.slantDispersion > 0.25;
    const extremeJitter = px.strokeWidthCV > 0.55 || px.slantDispersion > 0.42;
    const geometricPrint = inPrint >= MIN_PRINT_GLYPHS && inPrint >= 0.8 * sorted.length;
    const isPrint = geometricPrint && !handDispersion && !extremeJitter;

    out.print = isPrint;
    out.handwriting = !isPrint;
    out.kind = isPrint ? 'print' : 'handwriting';
    out.score = isPrint
      ? Math.max(0.5, Math.min(1, topBimodality * (1 - Math.min(0.5, baselineResidual * 10))))
      : Math.max(0, Math.min(0.49, topBimodality * 0.4));
    return out;
  }

  PDFStudy.hwStrokeDetect = {
    clusterHandwritingPaths,
    classifyRegion,
    fitLine,
    MIN_STROKE_PT,
    MAX_PAGE_SHARE,
    MAX_ASPECT,
    MIN_CLUSTERED_STROKES,
    MIN_CLUSTER_SIZE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwStrokeDetect;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
