/**
 * Page preparation for the handwriting reader: which boxes are read, in which order, and what pixels the
 * recogniser sees for each. The worker and the evaluation tool both call exactly these two functions:
 *   plan(gray, width, height)                    -> { bin, lines, medH, inverted }
 *   cropFor(plan, gray, width, height, box)      -> { data, w, h } soft gray crop, dark ink on white
 * Steps: flattening (page-flatten.js), threshold + clean-up (clean.js), line cuts (line-split.js), scattered labels
 * (islands.js), noise filtering, sloped line pairs (slant-split.js), splitting of very long lines, reading order,
 * print check (print-detect.js), per-stroke ownership so a crop can blank out the neighbours' ink. DOM-free.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const need = (ns, file) => PDFStudy[ns] || (typeof require === 'function' ? require(file) : null);

  const LONG = 28; // width:height above which a line is cut at a word gap (the model squashes every crop to a square)
  const PAD = 0.15; // crop padding as a share of the box height
  const SLIVER_OWN = 0.4; // a short box keeps its place only if at least this share of its ink is strokes it owns
  const GROW = 0.4; // a box may grow by this many line heights to take in its own descenders and ascenders
  const SHARED = 0.3; // share of another line's stroke that must lie in this line's cut for it to stay in the crop
  const SPARSE = 0.35; // boxes with less ink cover than this share of the page's typical line are noise

  const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

  /**
   * Line metrics in px: `pitch` (spacing of the lines, from the row-profile rhythm when there is one) drives the cuts;
   * `lineH` (height of one written line, from leaves measured without valley cuts) decides what is a sliver.
   */
  function lineMetrics(bin, charH, split) {
    const rough = split.leaves(bin, Math.max(8, 1.5 * charH), { split: false });
    const lineLike = rough.filter((b) => b.w >= 2 * b.h && b.h >= 0.5 * charH).map((b) => b.h);
    const roughH = median(lineLike.length >= 3 ? lineLike : rough.map((b) => b.h)) || Math.max(8, 1.5 * charH);
    const minLag = Math.max(8, Math.round(0.25 * charH));
    // Cap maxLag relative to charH so macro paragraph/logo waves at 7x-10x charH never masquerade as line pitch
    const maxLag = Math.min(Math.round(bin.h / 6), Math.max(64, Math.round(6.8 * charH)));
    const prof = split.rowProfile(bin, { x: 0, y: 0, w: bin.w, h: bin.h });
    let found = split.linePitch(split.smooth(prof, 2), minLag, maxLag);
    // Also probe vertical strips: staggered two-column layouts or slightly tilted wide lines can smear the global profile
    const stripPitches = [];
    if (bin.w >= 200) {
      for (let s = 0; s < 4; s++) {
        const sx = Math.round((s + 0.5) * bin.w / 5);
        const sw = Math.max(16, Math.round(bin.w / 5));
        const sp = split.rowProfile(bin, { x: sx, y: 0, w: sw, h: bin.h });
        const fp = split.linePitch(split.smooth(sp, 2), minLag, maxLag);
        if (fp) stripPitches.push(fp);
      }
    }
    if (stripPitches.length >= 2) {
      const stripMed = median(stripPitches);
      // Prefer strip median when global pitch missed or latched onto a harmonic (>1.35x strip rhythm)
      if (!found || (found > 1.35 * stripMed && stripMed >= Math.max(10, 0.9 * charH))) found = stripMed;
    }
    // If global rhythm still looks like a multi-line harmonic while roughH found smaller single lines, clamp
    if (found && roughH > 0 && roughH < 3 * charH && found > 3.8 * Math.max(charH, roughH)) found = 0;
    // the rhythm is the better measure: bands holding two touching lines (or one linked stroke) do not fool it
    const pitch = Math.max(6, found || roughH);
    return { pitch, lineH: Math.max(6, Math.min(pitch, Math.max(0.5 * pitch, roughH))) };
  }

  /** Boxes that are not writing: specks, stray marks, sparse scribbles, solid patches. */
  const fillOf = (b) => b.ink / (b.w * b.h);
  function isNoise(b, medH, pageFill) {
    const fill = fillOf(b);
    if (b.w < 0.5 * medH && b.h < 0.5 * medH) return true;
    if (b.h < 0.33 * medH || b.w < 0.25 * medH) return true; // a lone rule, dash or upright stroke
    // Cap pageFill for wide line-shaped boxes so a bold printed header never rejects thin faint ballpoint/pencil lines
    const thinLine = b.w >= 3.2 * b.h && b.ink >= 350;
    const fillFloor = thinLine ? Math.min(0.028, SPARSE * pageFill) : SPARSE * Math.min(pageFill, 0.22);
    if (fill < fillFloor) return true; // a few stray marks spread over a big box (thin pens are judged per page)
    return fill > 0.6 && (b.h > 1.5 * medH || b.h < 0.5 * medH);
  }

  /** Small pieces hugging a line from above or below (a broken-off descender loop, accents) join that line. */
  function absorbFragments(boxes, lineH) {
    const out = boxes.slice();
    const frag = (b) => b.h < 0.6 * lineH && b.w < 1.2 * lineH;
    for (let i = out.length - 1; i >= 0; i--) {
      const b = out[i];
      if (!frag(b)) continue;
      let host = -1;
      out.forEach((o, j) => {
        if (j === i || frag(o)) return;
        const gap = Math.max(o.y - (b.y + b.h), b.y - (o.y + o.h));
        const cover = Math.min(o.x + o.w, b.x + b.w) - Math.max(o.x, b.x);
        if (gap <= 0.3 * lineH && cover >= 0.8 * b.w && (host < 0 || o.w > out[host].w)) host = j;
      });
      if (host < 0) continue;
      const o = out[host];
      const x0 = Math.min(o.x, b.x); const y0 = Math.min(o.y, b.y);
      out[host] = { x: x0, y: y0, w: Math.max(o.x + o.w, b.x + b.w) - x0, h: Math.max(o.y + o.h, b.y + b.h) - y0, ink: o.ink + b.ink };
      out.splice(i, 1);
    }
    return out;
  }

  /** Cut a very long line at its widest word gap near the middle, so each half keeps detail when squashed. */
  function splitLong(bin, b, medH, split, out) {
    if (b.w <= LONG * b.h) { out.push(b); return; }
    const cols = split.colProfile(bin, b);
    let best = -1; let bestW = 0;
    for (let x = Math.round(b.w * 0.25); x < b.w * 0.75;) {
      if (cols[x]) { x++; continue; }
      let e = x;
      while (e < b.w && !cols[e]) e++;
      if (e - x > bestW) { bestW = e - x; best = x + ((e - x) >> 1); }
      x = e;
    }
    if (best < 0 || bestW < 0.25 * medH) { out.push(b); return; }
    for (const part of [{ x: b.x, y: b.y, w: best, h: b.h }, { x: b.x + best, y: b.y, w: b.w - best, h: b.h }]) {
      const t = split.tighten(bin, part);
      if (t) splitLong(bin, t, medH, split, out);
    }
  }

  /**
   * Give every kept stroke to the box holding most of its pixels, then fit each box to its own strokes (a descender
   * cut off by a valley cut comes back; the line above's tails go away), growing by at most GROW line heights.
   */
  function assignStrokes(boxes, lab, w, comps, medH, inside) {
    const owner = new Int32Array(comps.length).fill(-1);
    const best = new Int32Array(comps.length);
    boxes.forEach((b, i) => {
      const counts = new Map();
      for (let y = b.y; y < b.y + b.h; y++) {
        for (let x = b.x, o = y * w; x < b.x + b.w; x++) {
          const l = lab[o + x];
          if (l && inside(b, x, y)) counts.set(l, (counts.get(l) || 0) + 1);
        }
      }
      for (const [l, n] of counts) if (n > best[l - 1]) { best[l - 1] = n; owner[l - 1] = i; }
    });
    const fit = boxes.map((b) => ({ x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, b }));
    const ownInk = new Float64Array(boxes.length);
    comps.forEach((c, k) => {
      if (!c.keep || owner[k] < 0) { owner[k] = -1; return; }
      ownInk[owner[k]] += best[k];
      const f = fit[owner[k]];
      f.x0 = Math.min(f.x0, c.x0); f.y0 = Math.min(f.y0, c.y0); f.x1 = Math.max(f.x1, c.x1); f.y1 = Math.max(f.y1, c.y1);
    });
    const m = GROW * medH;
    return {
      owner,
      ownInk,
      boxes: fit.map(({ x0, y0, x1, y1, b }) => {
        if (x0 === Infinity) return b;
        const nx0 = Math.min(b.x, Math.max(x0, b.x - m)); const ny0 = Math.min(b.y, Math.max(y0, b.y - m));
        const nx1 = Math.max(b.x + b.w, Math.min(x1, b.x + b.w + m)); const ny1 = Math.max(b.y + b.h, Math.min(y1, b.y + b.h + m));
        return { x: Math.round(nx0), y: Math.round(ny0), w: Math.round(nx1 - nx0), h: Math.round(ny1 - ny0), ink: b.ink };
      }),
    };
  }

  const keyOf = (b) => `${b.x},${b.y},${b.w},${b.h}`;

  const ILLUM_DIFF_THRESHOLD = 24;
  const MIN_PAPER_BG = 50;

  /** Percentile (0..1) of `src` by subsampled histogram. */
  function pagePercentile(src, pct) {
    const hist = new Uint32Array(256);
    let n = 0;
    for (let i = 0; i < src.length; i += 5) {
      hist[src[i]]++;
      n++;
    }
    const want = n * pct;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= want) return v;
    }
    return 255;
  }

  /** Coarse 80th-percentile paper grid (gw x gh, block size bs) and uneven-lighting flag. */
  function coarsePaperGrid(src, w, h) {
    const bs = Math.max(24, Math.min(48, Math.round(Math.min(w, h) / 14)));
    const gw = Math.ceil(w / bs);
    const gh = Math.ceil(h / bs);
    const raw = new Float32Array(gw * gh);
    const hist = new Uint32Array(256);
    let minL = 255;
    let maxL = 0;
    let valid = 0;
    for (let by = 0; by < gh; by++) {
      const y0 = by * bs;
      const y1 = Math.min(h, y0 + bs);
      for (let bx = 0; bx < gw; bx++) {
        const x0 = bx * bs;
        const x1 = Math.min(w, x0 + bs);
        const area = (x1 - x0) * (y1 - y0);
        hist.fill(0);
        for (let y = y0; y < y1; y++) {
          const o = y * w;
          for (let x = x0; x < x1; x++) hist[src[o + x]]++;
        }
        const want = area * 0.8;
        let v = 0;
        for (let acc = hist[0]; acc < want && v < 255;) acc += hist[++v];
        raw[by * gw + bx] = v;
        if (v >= MIN_PAPER_BG) {
          valid++;
          if (v < minL) minL = v;
          if (v > maxL) maxL = v;
        }
      }
    }
    // Edge-preserving 3x3 median: smooth isolated ink blocks without blurring sharp shadow steps
    const grid = new Float32Array(gw * gh);
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const center = raw[by * gw + bx];
        const nb = [];
        const same = [];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = by + dy;
            const xx = bx + dx;
            if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) {
              const v = raw[yy * gw + xx];
              nb.push(v);
              if (Math.abs(v - center) <= 0.35 * Math.max(v, center)) same.push(v);
            }
          }
        }
        const pool = same.length >= 4 ? same : nb;
        pool.sort((a, b) => a - b);
        grid[by * gw + bx] = pool[pool.length >> 1];
      }
    }
    return { grid, gw, gh, bs, uneven: valid >= 4 && maxL - minL >= ILLUM_DIFF_THRESHOLD };
  }

  /**
   * Two-pass integral-image local illumination normalization for desk-lamp shadows and uneven
   * phone photos. Preserves genuine dark-page polarity and dark scan/desk edges (< MIN_PAPER_BG).
   * @param {Uint8Array} gray
   * @param {number} w
   * @param {number} h
   * @returns {Uint8Array}
   */
  function normaliseIllumination(gray, w, h) {
    if (!gray || w < 32 || h < 32) return gray;
    const F = need('hwFlatten', './page-flatten.js');
    const dark = !!(F && F.isDarkPage && F.isDarkPage(gray) && pagePercentile(gray, 0.85) < 140);
    const src = dark ? gray.map((g) => 255 - g) : gray;
    const { grid, gw, gh, bs, uneven } = coarsePaperGrid(src, w, h);
    if (!uneven) return gray;

    // Identify coarse cells straddling a sharp cast-shadow step so shadow paper isn't treated as ink
    const cellMin = new Float32Array(gw * gh);
    const cellMax = new Float32Array(gw * gh);
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        let lo = 255;
        let hi = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = by + dy;
            const xx = bx + dx;
            if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) {
              const v = grid[yy * gw + xx];
              if (v >= MIN_PAPER_BG && v < lo) lo = v;
              if (v > hi) hi = v;
            }
          }
        }
        cellMin[by * gw + bx] = lo < 255 ? lo : grid[by * gw + bx];
        cellMax[by * gw + bx] = hi;
      }
    }

    const stride = w + 1;
    const paperSum = new Float64Array(stride * (h + 1));
    const paperCnt = new Int32Array(stride * (h + 1));
    const estAt = new Float32Array(w * h);

    // Pass 1: classify non-ink paper pixels against the coarse local grid and accumulate 2D integral tables
    for (let y = 0; y < h; y++) {
      const by = Math.min(gh - 1, Math.floor(y / bs));
      const curO = (y + 1) * stride;
      const prevO = y * stride;
      const yUp = Math.max(0, y - bs);
      const yDn = Math.min(h - 1, y + bs);
      let rowPS = 0;
      let rowPC = 0;
      for (let x = 0; x < w; x++) {
        const bx = Math.min(gw - 1, Math.floor(x / bs));
        const ci = by * gw + bx;
        let bgEst = grid[ci];
        const idx = y * w + x;
        const val = src[idx];
        const lo = cellMin[ci];
        const hi = cellMax[ci];
        if (hi >= 1.45 * lo && lo >= MIN_PAPER_BG && val < 0.72 * bgEst && val >= 0.75 * lo && val <= 1.32 * lo) {
          const xLt = Math.max(0, x - bs);
          const xRt = Math.min(w - 1, x + bs);
          let match = 0;
          if (src[y * w + xLt] >= 0.75 * lo && src[y * w + xLt] <= 1.32 * lo) match++;
          if (src[y * w + xRt] >= 0.75 * lo && src[y * w + xRt] <= 1.32 * lo) match++;
          if (src[yUp * w + x] >= 0.75 * lo && src[yUp * w + x] <= 1.32 * lo) match++;
          if (src[yDn * w + x] >= 0.75 * lo && src[yDn * w + x] <= 1.32 * lo) match++;
          if (match >= 2) bgEst = lo;
        }
        estAt[idx] = bgEst;
        if (bgEst >= MIN_PAPER_BG && val >= Math.max(MIN_PAPER_BG, 0.72 * bgEst)) {
          rowPS += val;
          rowPC += 1;
        }
        paperSum[curO + x + 1] = paperSum[prevO + x + 1] + rowPS;
        paperCnt[curO + x + 1] = paperCnt[prevO + x + 1] + rowPC;
      }
    }

    // Pass 2: normalize by local paper average via the integral image, keeping dark borders intact
    const radius = Math.max(16, Math.min(48, Math.round(Math.min(w, h) / 16)));
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - radius);
      const y1 = Math.min(h, y + radius + 1);
      const r0 = y0 * stride;
      const r1 = y1 * stride;
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - radius);
        const x1 = Math.min(w, x + radius + 1);
        const idx = y * w + x;
        const est = estAt[idx];
        if (est < MIN_PAPER_BG) {
          out[idx] = dark ? 255 - src[idx] : src[idx];
          continue;
        }
        const cnt = paperCnt[r1 + x1] - paperCnt[r0 + x1] - paperCnt[r1 + x0] + paperCnt[r0 + x0];
        const meanBg = cnt > 0
          ? (paperSum[r1 + x1] - paperSum[r0 + x1] - paperSum[r1 + x0] + paperSum[r0 + x0]) / cnt
          : est;
        // Guard sharp cast-shadow boundaries from averaging across into the bright side
        const localBg = Math.abs(meanBg - est) > 0.22 * est ? est : meanBg;
        let v = localBg >= MIN_PAPER_BG ? Math.round((src[idx] / localBg) * 245) : src[idx];
        v = v <= 0 ? 0 : v >= 255 ? 255 : v;
        out[idx] = dark ? 255 - v : v;
      }
    }
    return out;
  }

  /**
   * Final reading-order list of boxes to recognise.
   * @returns {{bin:object, lines:{index:number, box:object, regions:{box:object}[]}[], medH:number, inverted:boolean}}
   */
  function plan(gray, width, height) {
    const F = need('hwFlatten', './page-flatten.js');
    const clean = need('hwClean', './clean.js');
    const split = need('hwLineSplit', './line-split.js');
    const slant = need('hwSlantSplit', './slant-split.js'); const isl = need('hwIslands', './islands.js');
    const lit = normaliseIllumination(gray, width, height);
    const { flat, inverted } = F.flatten(lit, width, height);
    const thr = F.inkThreshold(flat, inverted);
    const weak = F.weakThreshold(flat, thr);
    const mask = clean.inkMask(flat, width, height, thr, weak, { adaptive: true });
    const bin = Object.assign(mask.bin, { inverted });
    const { pitch, lineH: roughH } = lineMetrics(bin, mask.charH, split);
    let medH = pitch;
    const all = split.leaves(bin, pitch, { lineH: Math.max(roughH, 0.8 * pitch) });
    const lineLike = all.filter((b) => b.w >= 2 * b.h);
    const pageFill = median(lineLike.map(fillOf)) || 0.1;
    // noise is judged against the height of a written line, which is less than the pitch on widely spaced pages
    const lineH = Math.min(medH, median(lineLike.map((b) => b.h)) || medH);
    // scattered labels sharing a (sparse) box become boxes of their own before the noise check
    const kept = isl.split(bin, all, mask.label, mask.comps, lineH).filter((b) => !isNoise(b, lineH, pageFill));
    let long = [];
    // sloped pieces keep their cut as a boundary and are not cut again at word gaps
    for (const b of slant.splitAll(bin, isl.dropMarks(absorbFragments(kept, lineH), mask.label, bin.w, mask.comps, lineH), pitch)) if (b.top || b.bot) long.push(b); else splitLong(bin, b, lineH, split, long);
    let fitted = assignStrokes(long, mask.label, width, mask.comps, medH, slant.inside);
    // slivers made of other lines' tails (sloped or touching lines) own little of their ink: drop them
    const own = long.filter((b, i) => b.h >= 0.8 * lineH || fitted.ownInk[i] >= SLIVER_OWN * b.ink);
    if (own.length < long.length) { long = own; fitted = assignStrokes(long, mask.label, width, mask.comps, medH, slant.inside); }
    const regionOf = new Map();
    fitted.boxes.forEach((b, i) => regionOf.set(keyOf(b), i));
    // a printed letterhead on a handwritten page is not read; a page that is all print is, and is marked as such
    const { lines, letterhead, printed } = need('hwPrintDetect', './print-detect.js').review(
      need('hwColumns', './columns.js').lines(fitted.boxes, lineH),
      { comps: mask.comps, owner: fitted.owner, regionOf, height, width, flat }
    );
    const heights = lines.map((l) => l.box.h);
    if (heights.length >= 3) medH = median(heights);
    return { bin, lines, medH, inverted, thr, weak, flat, label: mask.label, comps: mask.comps, owner: fitted.owner, regionOf, leaves: long, letterhead, printed };
  }

  /**
   * Soft gray crop of `box` for the recogniser: from the flattened page, a little padding, other lines' strokes and
   * removed rules/noise painted white, then a gentle linear contrast lift (no threshold).
   */
  function cropFor(p, gray, width, height, box) {
    const clean = need('hwClean', './clean.js'); const slant = need('hwSlantSplit', './slant-split.js');
    const pad = Math.max(3, Math.round(box.h * PAD));
    const x0 = Math.max(0, box.x - pad); const y0 = Math.max(0, box.y - pad);
    const x1 = Math.min(width, box.x + box.w + pad); const y1 = Math.min(height, box.y + box.h + pad);
    const cw = Math.max(0, x1 - x0); const ch = Math.max(0, y1 - y0);
    const src = p.flat || gray;
    const data = new Uint8Array(cw * ch);
    const foreign = new Uint8Array(cw * ch);
    const me = p.regionOf ? p.regionOf.get(keyOf(box)) : undefined;
    const leaf = me === undefined ? null : p.leaves[me];
    const inLeaf = (x, y) => x >= leaf.x && x < leaf.x + leaf.w && y >= leaf.y && y < leaf.y + leaf.h && slant.inside(leaf, x, y);
    // a stroke owned by another line is kept inside this line's cut when a fair share of it lies there or when it
    // crosses the core rows (a word linked across lines), not when just its tip hangs into the top or bottom rows
    // (a descender from the line above would show as a stray quote mark)
    const share = new Map();
    if (leaf && p.label) {
      for (let y = leaf.y; y < leaf.y + leaf.h; y++) {
        for (let x = leaf.x, o = y * width; x < leaf.x + leaf.w; x++) { const l = p.label[o + x]; if (l && slant.inside(leaf, x, y)) share.set(l, (share.get(l) || 0) + 1); }
      }
    }
    const shared = (lab) => (share.get(lab) || 0) >= SHARED * p.comps[lab - 1].n;
    const edge = leaf ? Math.round(0.25 * leaf.h) : 0;
    const inCore = (y) => !leaf.top && !leaf.bot && y >= leaf.y + edge && y < leaf.y + leaf.h - edge;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const i = (y0 + y) * width + x0 + x;
        const j = y * cw + x;
        data[j] = src[i];
        if (!p.label || !leaf) continue;
        const lab = p.label[i];
        // ink inside this line's own cut is kept; outside it only strokes that mostly belong to this line
        const mine = lab && p.comps[lab - 1].keep && (p.owner[lab - 1] === me || (inLeaf(x0 + x, y0 + y) && (shared(lab) || inCore(y0 + y))));
        if (lab ? !mine : src[i] <= p.weak) { data[j] = 255; foreign[j] = 1; }
      }
    }
    // the anti-aliased rim of blanked strokes goes too, unless it belongs to this box's own ink
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const j = y * cw + x;
        if (foreign[j] || data[j] === 255) continue;
        const lab = p.label ? p.label[(y0 + y) * width + x0 + x] : 0;
        if (lab) continue; // kept ink (it would be foreign otherwise)
        let near = false;
        for (let dy = -1; dy <= 1 && !near; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = y + dy; const xx = x + dx;
            if (yy >= 0 && yy < ch && xx >= 0 && xx < cw && foreign[yy * cw + xx]) { near = true; break; }
          }
        }
        if (near) data[j] = 255;
      }
    }
    return clean.normaliseCrop({ data, w: cw, h: ch }, p.flat ? false : p.inverted);
  }

  PDFStudy.hwPagePrep = { plan, cropFor, normaliseIllumination };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwPagePrep;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
