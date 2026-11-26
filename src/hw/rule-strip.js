/**
 * Removal of ruled lines, frames, margin rules and binding gutters from an ink mask (ink = 1), edited in place.
 * Writing that crosses a rule keeps the pixels where it is thicker than the rule. DOM-free; linear in the bitmap size.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const RULE_THICK = 5; // px at a 1650 px wide page: a ruled line is at most this thick

  /**
   * True when a candidate rule pixel at (x, y) bridges surviving stroke ink on both sides
   * of the rule span (within +/-2 px) so crossing characters stay whole.
   */
  function isStrokeBridge(data, w, h, mask, x, y, thick, vertical) {
    let rLo = vertical ? x : y;
    let rHi = rLo;
    const limit = vertical ? w : h;
    const at = (u, v) => (vertical ? v * w + u : u * w + v);
    const perp = vertical ? y : x;
    while (rLo > 0 && (vertical ? x : y) - rLo < thick && mask[at(rLo - 1, perp)]) rLo--;
    while (rHi + 1 < limit && rHi - (vertical ? x : y) < thick && mask[at(rHi + 1, perp)]) rHi++;

    const aStart = Math.max(0, Math.min((vertical ? x : y) - 2, rLo - 2));
    const aEnd = rLo - 1;
    const bStart = rHi + 1;
    const bEnd = Math.min(limit - 1, Math.max((vertical ? x : y) + 2, rHi + 2));
    if (aEnd < aStart || bStart > bEnd) return false;

    const pLimit = vertical ? h : w;
    const pLo = Math.max(0, perp - 2);
    const pHi = Math.min(pLimit - 1, perp + 2);
    const span = (s, e) => {
      let minP = Infinity;
      let maxP = -Infinity;
      for (let u = s; u <= e; u++) {
        for (let v = pLo; v <= pHi; v++) {
          const idx = at(u, v);
          if (data[idx] && !mask[idx]) {
            if (v < minP) minP = v;
            if (v > maxP) maxP = v;
          }
        }
      }
      return minP === Infinity ? null : [minP, maxP];
    };
    const a = span(aStart, aEnd);
    const b = span(bStart, bEnd);
    return !!(a && b && ((a[0] <= perp && b[1] >= perp) || (b[0] <= perp && a[1] >= perp)));
  }

  /**
   * Erase long thin horizontal and vertical runs (ruled lines, frames, margin rules). Only the thin part of a run is
   * erased, and vertical/slanted stroke bridge pixels across horizontal rules are preserved so characters never split.
   */
  function stripRules(bin, scale) {
    const { data, w, h } = bin;
    const thick = Math.max(3, Math.round(RULE_THICK * scale));
    const horizErase = [];
    const vertErase = [];
    const thin = (p, crossStep) => {
      let t = 1;
      for (let q = p - crossStep; t <= thick && q >= 0 && data[q]; q -= crossStep) t++;
      for (let q = p + crossStep; t <= thick && q < data.length && data[q]; q += crossStep) t++;
      return t <= thick;
    };
    /**
     * A rule on a slightly turned scan is a staircase of runs, and only the long steps pass the length test. The
     * short steps lie against a long one, on the line next to it: a thin run of STEP px or more there is part of
     * the same rule and goes too, and so on from step to step. Letters resting on a rule are shorter than that.
     */
    const STEP = Math.max(16, Math.round(24 * scale));
    const grow = (runs, lines, len, lineStep, step, crossStep, minLen, target) => {
      const seen = new Set();
      while (runs.length) {
        const [a, k, e] = runs.pop();
        for (const l of [a - 1, a + 1]) {
          if (l < 0 || l >= lines) continue;
          const base = l * lineStep;
          for (let j = Math.max(0, k - 2); j < Math.min(len, e + 2);) {
            if (!data[base + j * step]) { j++; continue; }
            let s = j;
            while (s > 0 && data[base + (s - 1) * step]) s--;
            let t = j;
            while (t < len && data[base + t * step]) t++;
            j = t;
            if (t - s < STEP || t - s >= minLen || seen.has(l * len + s)) continue;
            seen.add(l * len + s);
            const flat = [];
            for (let q = s; q < t; q++) if (thin(base + q * step, crossStep)) flat.push(base + q * step);
            if (flat.length < 0.8 * (t - s)) continue; // mostly thicker than a rule: a stroke, not a step
            for (const p of flat) target.push(p);
            runs.push([l, s, t]);
          }
        }
      }
    };
    // walk every run along `step`; a run of >= minLen keeps only pixels thicker than a rule across it
    const sweep = (lines, len, lineStep, step, crossStep, minLen, target) => {
      const long = [];
      for (let a = 0; a < lines; a++) {
        const base = a * lineStep;
        for (let k = 0; k < len;) {
          if (!data[base + k * step]) { k++; continue; }
          let e = k;
          while (e < len && data[base + e * step]) e++;
          if (e - k >= minLen) {
            for (let j = k; j < e; j++) {
              const p = base + j * step;
              if (thin(p, crossStep)) target.push(p);
            }
            long.push([a, k, e]);
          }
          k = e;
        }
      }
      grow(long, lines, len, lineStep, step, crossStep, minLen, target);
    };
    sweep(h, w, w, 1, w, Math.max(40, Math.round(w * 0.12)), horizErase); // horizontal rules
    sweep(w, h, 1, w, 1, Math.max(40, Math.round(h * 0.08)), vertErase); // vertical rules and frames

    const horizMask = new Uint8Array(data.length);
    for (const p of horizErase) horizMask[p] = 1;
    let erased = 0;
    for (const p of horizErase) {
      const x = p % w;
      const y = (p - x) / w;
      if (isStrokeBridge(data, w, h, horizMask, x, y, thick, false)) continue;
      if (data[p]) {
        data[p] = 0;
        erased++;
      }
    }
    const vertMask = new Uint8Array(data.length);
    for (const p of vertErase) vertMask[p] = 1;
    for (const p of vertErase) {
      const x = p % w;
      const y = (p - x) / w;
      if (isStrokeBridge(data, w, h, vertMask, x, y, thick, true)) continue;
      if (data[p]) {
        data[p] = 0;
        erased++;
      }
    }
    return erased + stripBrokenColumns(bin, thick + 2);
  }

  /**
   * Thick dark bands along whole columns or rows (a binding gutter, the edges of the pages beneath, a shadowed
   * border) hold far more ink than writing ever puts into one column or row: such columns/rows are blanked, growing
   * from the densest ones into their dense neighbours.
   */
  function stripDenseBands(bin) {
    const { data, w, h } = bin;
    const cols = new Int32Array(w);
    const rows = new Int32Array(h);
    const run = new Int32Array(w);
    const colRun = new Int32Array(w); // longest vertical run per column: a gutter has long streaks, text does not
    const rowRun = new Int32Array(h);
    for (let y = 0; y < h; y++) {
      let r = 0;
      for (let x = 0, o = y * w; x < w; x++) {
        if (data[o + x]) {
          cols[x]++; rows[y]++;
          if (++run[x] > colRun[x]) colRun[x] = run[x];
          if (++r > rowRun[y]) rowRun[y] = r;
        } else { run[x] = 0; r = 0; }
      }
    }
    const grow = (count, longest, n, seed, minRun, keep) => {
      const hit = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (count[i] < seed || longest[i] < minRun || hit[i]) continue;
        let a = i; let b = i;
        while (a > 0 && count[a - 1] >= keep) a--;
        while (b + 1 < n && count[b + 1] >= keep) b++;
        hit.fill(1, Math.max(0, a - 2), Math.min(n, b + 3));
      }
      return hit;
    };
    const streak = 100 * Math.max(0.3, w / 1650); // px: longer than any letter stroke
    const badCol = grow(cols, colRun, w, 0.35 * h, Math.max(0.1 * h, streak), 0.12 * h);
    const badRow = grow(rows, rowRun, h, 0.6 * w, Math.max(0.2 * w, streak), 0.3 * w);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      if (badRow[y]) { data.fill(0, o, o + w); continue; }
      for (let x = 0; x < w; x++) if (badCol[x]) data[o + x] = 0;
    }
  }

  /**
   * Broken vertical lines (a binding edge, a dashed margin rule): columns where vertical runs of thin ink add up
   * to a large share of the page height. Crossing strokes are preserved and narrow aligned ledger numerals are left intact.
   */
  function stripBrokenColumns(bin, thin) {
    const { data, w, h } = bin;
    const isThinAt = new Uint8Array(data.length);
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w;) {
        if (!data[o + x]) { x++; continue; }
        let e = x;
        while (e < w && data[o + e]) e++;
        if (e - x <= thin) for (let k = x; k < e; k++) isThinAt[o + k] = 1;
        x = e;
      }
    }
    const minEdgeDash = Math.max(4, Math.min(8, Math.round(h * 0.004)));
    const minIntDash = Math.max(8, Math.min(20, Math.round(h * 0.01)));
    const edgeLo = Math.round(w * 0.05);
    const edgeHi = Math.round(w * 0.95);
    const thinCount = new Int32Array(w);
    const isVertDash = new Uint8Array(data.length);
    for (let x = 0; x < w; x++) {
      const isEdge = x < edgeLo || x >= edgeHi;
      const minDash = isEdge ? minEdgeDash : minIntDash;
      for (let y = 0; y < h;) {
        if (!isThinAt[y * w + x]) { y++; continue; }
        let e = y;
        while (e < h && isThinAt[e * w + x]) e++;
        if (e - y >= minDash) {
          thinCount[x] += e - y;
          for (let yy = y; yy < e; yy++) isVertDash[yy * w + x] = 1;
        }
        y = e;
      }
    }
    const rule = new Uint8Array(w);
    let any = 0;
    for (let x = 0; x < w; x++) {
      const share = (x < edgeLo || x >= edgeHi) ? 0.12 : 0.22;
      if (thinCount[x] >= h * share) { rule[x] = 1; any++; }
    }
    if (!any) return 0;
    const mask = new Uint8Array(data.length);
    const hits = [];
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w; x++) {
        if (!isThinAt[o + x]) continue;
        const nearRule = rule[x] || (x > 0 && rule[x - 1]) || (x + 1 < w && rule[x + 1]);
        if (!nearRule) continue;
        if (isVertDash[o + x] || (x > 0 && isVertDash[o + x - 1]) || (x + 1 < w && isVertDash[o + x + 1])) {
          mask[o + x] = 1;
          hits.push(o + x);
        }
      }
    }
    let erased = 0;
    for (const p of hits) {
      const x = p % w;
      const y = (p - x) / w;
      if (isStrokeBridge(data, w, h, mask, x, y, thin, true)) continue;
      if (data[p]) {
        data[p] = 0;
        erased++;
      }
    }
    return erased;
  }

  PDFStudy.hwRuleStrip = { stripRules, stripDenseBands, stripBrokenColumns };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwRuleStrip;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
