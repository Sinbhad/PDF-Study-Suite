/**
 * Raster preprocessing & candidate-region extraction for the classical handwriting detector (DOM-free, zero ML).
 * Owns grayscale/RGBA normalization, stroke-preserving downsampling, continuous-tone photo/graphic analysis,
 * illumination flattening, per-band adaptive hysteresis thresholding, rule/gutter stripping, connected-component
 * filtering, and multi-row line grouping.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const need = (ns, file) => PDFStudy[ns] || (typeof require === 'function' ? require(file) : null);

  const DEFAULT_MAX_DIM = 1200;
  const SPECK_MIN = 8;

  function median(arr) {
    if (!arr || !arr.length) return 0;
    const s = arr.slice().sort((a, b) => a - b);
    return s[s.length >> 1];
  }

  /** Convert grayscale or RGBA input descriptor into { gray:Uint8Array, luma:Uint8Array|null, colorSatShare, width, height }. */
  function toGrayInput(img, opts) {
    if (!img) return { gray: new Uint8Array(0), luma: null, colorSatShare: 0, width: 0, height: 0 };
    const width = Math.max(0, Math.round(img.width || img.w || 0));
    const height = Math.max(0, Math.round(img.height || img.h || 0));
    const n = width * height;
    if (!n) return { gray: new Uint8Array(0), luma: null, colorSatShare: 0, width: 0, height: 0 };
    if (img.gray && img.gray.length >= n) {
      const gray = img.gray instanceof Uint8Array
        ? img.gray
        : Uint8Array.from(img.gray.subarray ? img.gray.subarray(0, n) : img.gray.slice(0, n));
      return { gray, luma: null, colorSatShare: 0, width, height };
    }
    if (img.data && img.data.length === n) {
      return { gray: img.data instanceof Uint8Array ? img.data : Uint8Array.from(img.data), luma: null, colorSatShare: 0, width, height };
    }
    const rgba = img.rgba || (img.data && img.data.length >= n * 4 ? img.data : null);
    if (!rgba || rgba.length < n * 4) return { gray: new Uint8Array(n).fill(255), luma: null, colorSatShare: 0, width, height };
    const darkest = !!(opts && opts.darkestChannel);
    const out = new Uint8Array(n);
    const luma = darkest ? new Uint8Array(n) : null;
    let satCnt = 0;
    let satTotal = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const a = rgba[p + 3];
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const lv = (77 * r + 150 * g + 29 * b) >> 8;
      const v = darkest ? Math.min(r, g, b) : lv;
      out[i] = a >= 250 ? v : Math.round((v * a + 255 * (255 - a)) / 255);
      if (luma) luma[i] = a >= 250 ? lv : Math.round((lv * a + 255 * (255 - a)) / 255);
      if ((i & 7) === 0 && a >= 128) {
        satTotal++;
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        if (mx - mn >= 40) satCnt++;
      }
    }
    return { gray: out, luma, colorSatShare: satTotal ? satCnt / satTotal : 0, width, height };
  }

  /** Downsample grayscale image preserving thin dark strokes (min-biased box average) when max(w, h) exceeds maxDim. */
  function downsampleGray(gray, w, h, maxDim) {
    const cap = maxDim > 0 ? maxDim : DEFAULT_MAX_DIM;
    const big = Math.max(w, h);
    if (big <= cap) return { gray, w, h, sx: 1, sy: 1 };
    const sc = cap / big;
    const nw = Math.max(1, Math.round(w * sc));
    const nh = Math.max(1, Math.round(h * sc));
    const sx = w / nw;
    const sy = h / nh;
    const out = new Uint8Array(nw * nh);
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.min(h, Math.max(y0 + 1, Math.ceil((y + 1) * sy)));
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.min(w, Math.max(x0 + 1, Math.ceil((x + 1) * sx)));
        let sum = 0;
        let minV = 255;
        let maxV = 0;
        let cnt = 0;
        for (let yy = y0; yy < y1; yy++) {
          const o = yy * w;
          for (let xx = x0; xx < x1; xx++) {
            const v = gray[o + xx];
            sum += v;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
            cnt++;
          }
        }
        const avg = sum / (cnt || 1);
        out[y * nw + x] = maxV - minV >= 25 ? Math.round(0.65 * avg + 0.35 * minV) : Math.round(avg);
      }
    }
    return { gray: out, w: nw, h: nh, sx, sy };
  }

  /**
   * Measure RGBA color-richness / multi-hue graphic statistics inside `box` (or whole image).
   * Distinguishes multi-color photos, medical illustrations, colored charts, and UI screenshots
   * from uniform paper / single-color sticky notes / pen ink on paper.
   */
  function analyzeColorPatch(rgba, w, h, box) {
    const empty = { satShare: 0, multiHue: false, hueBuckets: 0, chromaStd: 0 };
    if (!rgba || rgba.length < w * h * 4 || w < 4 || h < 4) return empty;
    const x0 = box ? Math.max(0, Math.floor(box.x)) : 0;
    const y0 = box ? Math.max(0, Math.floor(box.y)) : 0;
    const x1 = box ? Math.min(w, Math.ceil(box.x + box.w)) : w;
    const y1 = box ? Math.min(h, Math.ceil(box.y + box.h)) : h;
    if (x1 - x0 < 4 || y1 - y0 < 4) return empty;
    const step = (x1 - x0) * (y1 - y0) > 80000 ? 2 : 1;
    const hues = new Uint32Array(6); // 60-degree hue sectors
    let total = 0;
    let sat = 0;
    let sumC = 0;
    let sumC2 = 0;
    for (let y = y0; y < y1; y += step) {
      const ro = y * w;
      for (let x = x0; x < x1; x += step) {
        const p = (ro + x) * 4;
        if (rgba[p + 3] < 128) continue;
        const r = rgba[p];
        const g = rgba[p + 1];
        const b = rgba[p + 2];
        const mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
        const mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
        const c = mx - mn;
        total++;
        sumC += c;
        sumC2 += c * c;
        if (c >= 32) {
          sat++;
          let h6 = 0;
          if (mx === r) h6 = ((g - b) / c + 6) % 6;
          else if (mx === g) h6 = (b - r) / c + 2;
          else h6 = (r - g) / c + 4;
          hues[Math.min(5, Math.floor(h6))]++;
        }
      }
    }
    if (total < 16) return empty;
    const satShare = sat / total;
    const meanC = sumC / total;
    const chromaStd = Math.sqrt(Math.max(0, sumC2 / total - meanC * meanC));
    // Count distinct hue sectors each holding at least 4% of the patch
    let hueBuckets = 0;
    for (let i = 0; i < 6; i++) if (hues[i] >= total * 0.04) hueBuckets++;
    // Multi-hue graphics/photos/charts have >= 2 substantial saturated hue bands (unlike yellow sticky paper = 1 band)
    const multiHue = (hueBuckets >= 2 && satShare >= 0.14) || (hueBuckets >= 3 && satShare >= 0.10);
    return { satShare, multiHue, hueBuckets, chromaStd };
  }

  /**
   * Downsample RGBA buffer alongside grayscale when max(w, h) exceeds maxDim so per-region/per-readBox
   * color checks align pixel-for-pixel with downsampled detection coordinates.
   */
  function downsampleRgba(rgba, w, h, nw, nh) {
    if (!rgba || rgba.length < w * h * 4) return null;
    if (w === nw && h === nh) return rgba;
    const sx = w / nw;
    const sy = h / nh;
    const out = new Uint8Array(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const sy0 = Math.min(h - 1, Math.floor((y + 0.5) * sy));
      const srcRow = sy0 * w;
      const dstRow = y * nw;
      for (let x = 0; x < nw; x++) {
        const sx0 = Math.min(w - 1, Math.floor((x + 0.5) * sx));
        const sp = (srcRow + sx0) * 4;
        const dp = (dstRow + x) * 4;
        out[dp] = rgba[sp];
        out[dp + 1] = rgba[sp + 1];
        out[dp + 2] = rgba[sp + 2];
        out[dp + 3] = rgba[sp + 3];
      }
    }
    return out;
  }

  /**
   * Measure continuous-tone photo, smooth gradient, solid graphic, and blank statistics on a grayscale image or patch.
   */
  function isPhotoOrGraphic(gray, w, h, opts) {
    const empty = { isPhoto: false, isBlank: true, bgModeShare: 1, smoothDarkShare: 0, crispEdgeShare: 0, nonBgShare: 0, dynRange: 0, bgPeak: 255, entropy: 0 };
    if (!gray || w < 8 || h < 8) return empty;
    const masked = opts && opts.masked ? opts.masked : null;
    const margin = opts && opts.noMargin ? 0 : Math.min(20, Math.floor(Math.min(w, h) * 0.03));
    const x0 = opts && opts.box ? Math.max(0, Math.floor(opts.box.x)) : margin;
    const y0 = opts && opts.box ? Math.max(0, Math.floor(opts.box.y)) : margin;
    const x1 = opts && opts.box ? Math.min(w, Math.ceil(opts.box.x + opts.box.w)) : w - margin;
    const y1 = opts && opts.box ? Math.min(h, Math.ceil(opts.box.y + opts.box.h)) : h - margin;
    if (x1 - x0 < 4 || y1 - y0 < 4) return empty;

    const step = (x1 - x0) * (y1 - y0) > 160000 ? 2 : 1;
    const hist = new Uint32Array(256);
    let total = 0;
    for (let y = y0; y < y1; y += step) {
      const o = y * w;
      for (let x = x0; x < x1; x += step) {
        const idx = o + x;
        if (masked && masked[idx]) continue;
        hist[gray[idx]]++;
        total++;
      }
    }
    if (total < 16) return empty;

    let p05 = 0;
    let p95 = 255;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= total * 0.05) { p05 = v; break; }
    }
    acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= total * 0.95) { p95 = v; break; }
    }
    const dynRange = p95 - p05;

    let win = 0;
    let bestWin = 0;
    let bgPeak = 255;
    for (let v = 0; v < 256; v++) {
      win += hist[v];
      if (v >= 17) win -= hist[v - 17];
      if (win >= bestWin) { bestWin = win; bgPeak = Math.max(0, v - 8); }
    }
    let bgCount = 0;
    for (let v = Math.max(0, bgPeak - 22); v <= Math.min(255, bgPeak + 22); v++) bgCount += hist[v];
    const bgModeShare = bgCount / total;

    let nonBg = 0;
    let smoothDark = 0;
    let crispEdge = 0;
    let midtoneSmooth = 0;
    const gx0 = Math.max(2, x0);
    const gy0 = Math.max(2, y0);
    const gx1 = Math.min(w - 2, x1);
    const gy1 = Math.min(h - 2, y1);
    for (let y = gy0; y < gy1; y += step) {
      const o = y * w;
      for (let x = gx0; x < gx1; x += step) {
        const idx = o + x;
        if (masked && masked[idx]) continue;
        const c = gray[idx];
        if (Math.abs(c - bgPeak) < 24) continue;
        nonBg++;
        const grad = (Math.abs(gray[idx + 1] - gray[idx - 1]) + Math.abs(gray[idx + w] - gray[idx - w])) * 0.5;
        if (grad >= 24) {
          crispEdge++;
        } else if (grad < 12) {
          const d2 = Math.max(
            Math.abs(c - gray[idx + 2]),
            Math.abs(c - gray[idx - 2]),
            Math.abs(c - gray[idx + 2 * w]),
            Math.abs(c - gray[idx - 2 * w])
          );
          if (d2 < 16) {
            smoothDark++;
            if (c >= 30 && c <= 220) midtoneSmooth++;
          }
        }
      }
    }

    const nonBgShare = nonBg / total;
    const smoothDarkShare = nonBg ? smoothDark / nonBg : 0;
    const crispEdgeShare = nonBg ? crispEdge / nonBg : 0;
    const midtoneSmoothShare = total ? midtoneSmooth / total : 0;

    let entropy = 0;
    for (let b = 0; b < 32; b++) {
      let c = 0;
      for (let k = 0; k < 8; k++) c += hist[b * 8 + k];
      if (c > 0) {
        const p = c / total;
        entropy -= p * Math.log2(p);
      }
    }

    const isBlank = nonBgShare < 0.0012 && dynRange < 24;
    const isPhoto = !isBlank && (
      (bgModeShare < 0.44 && entropy >= 3.9) ||
      (bgModeShare < 0.46 && midtoneSmoothShare >= 0.22 && entropy >= 3.2) ||
      (nonBgShare >= 0.18 && smoothDarkShare >= 0.75 && crispEdgeShare <= 0.22) ||
      (nonBgShare >= 0.28 && smoothDarkShare >= 0.72 && crispEdgeShare <= 0.24) ||
      (dynRange >= 45 && nonBgShare >= 0.20 && crispEdgeShare <= 0.04 && smoothDarkShare >= 0.85)
    );

    return { isPhoto, isBlank, bgModeShare, smoothDarkShare, crispEdgeShare, nonBgShare, dynRange, bgPeak, entropy };
  }

  /** Fast standalone illumination flattener (uses hwFlatten when loaded, else built-in block 80th-pct flattener). */
  function flattenPage(gray, w, h) {
    const F = need('hwFlatten', './page-flatten.js');
    if (F && typeof F.flatten === 'function' && typeof F.inkThreshold === 'function') {
      const res = F.flatten(gray, w, h);
      const thr = F.inkThreshold(res.flat, res.inverted);
      const weak = F.weakThreshold ? F.weakThreshold(res.flat, thr) : Math.min(225, thr + 20);
      return { flat: res.flat, inverted: res.inverted, thr, weak };
    }
    const hist = new Uint32Array(256);
    let n = 0;
    for (let i = 0; i < gray.length; i += 5) { hist[gray[i]]++; n++; }
    let med = 255;
    for (let v = 0, acc = 0; v < 256; v++) { acc += hist[v]; if (acc * 2 >= n) { med = v; break; } }
    const inverted = med < 100;
    const src = inverted ? gray.map((g) => 255 - g) : gray;
    const bs = Math.max(16, Math.round(Math.max(w, h) / 48));
    const gw = Math.ceil(w / bs);
    const gh = Math.ceil(h / bs);
    const raw = new Float32Array(gw * gh);
    const bHist = new Uint32Array(256);
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        bHist.fill(0);
        const x0 = bx * bs; const x1 = Math.min(w, x0 + bs);
        const y0 = by * bs; const y1 = Math.min(h, y0 + bs);
        for (let y = y0; y < y1; y++) for (let x = x0, o = y * w; x < x1; x++) bHist[src[o + x]]++;
        const want = (x1 - x0) * (y1 - y0) * 0.8;
        let v = 0;
        for (let acc = bHist[0]; acc < want && v < 255;) acc += bHist[++v];
        raw[by * gw + bx] = v;
      }
    }
    const grid = new Float32Array(gw * gh);
    for (let by = 0; by < gh; by++) {
      for (let bx = 0; bx < gw; bx++) {
        const nb = [];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const yy = by + dy; const xx = bx + dx;
            if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) nb.push(raw[yy * gw + xx]);
          }
        }
        grid[by * gw + bx] = median(nb);
      }
    }
    const flat = new Uint8Array(w * h);
    const scale = 255 / 232;
    for (let y = 0; y < h; y++) {
      const fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / bs - 0.5));
      const y0 = Math.floor(fy); const y1 = Math.min(gh - 1, y0 + 1); const ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / bs - 0.5));
        const x0 = Math.floor(fx); const x1 = Math.min(gw - 1, x0 + 1); const tx = fx - x0;
        const bg = (grid[y0 * gw + x0] * (1 - tx) + grid[y0 * gw + x1] * tx) * (1 - ty) +
                   (grid[y1 * gw + x0] * (1 - tx) + grid[y1 * gw + x1] * tx) * ty;
        const i = y * w + x;
        if (bg < 90) { flat[i] = 255; continue; }
        const v = (src[i] / bg) * 255 * scale;
        flat[i] = v >= 255 ? 255 : v;
      }
    }
    const stack = [];
    const seed = (i) => { if (flat[i] < 128) { flat[i] = 255; stack.push(i); } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (stack.length) {
      const p = stack.pop();
      const x = p % w;
      if (x > 0) seed(p - 1);
      if (x < w - 1) seed(p + 1);
      if (p >= w) seed(p - w);
      if (p < w * (h - 1)) seed(p + w);
    }
    const oh = new Float64Array(256);
    const full = new Float64Array(256);
    for (let i = 0; i < flat.length; i += 2) { full[flat[i]] += 2; if (flat[i] < 235) oh[flat[i]]++; }
    let tot = 0; let sum = 0;
    for (let t = 0; t < 256; t++) { tot += oh[t]; sum += t * oh[t]; }
    let wB = 0; let sB = 0; let best = -1; let thr = 160;
    for (let t = 0; t < 235; t++) {
      wB += oh[t];
      if (!wB) continue;
      const wF = tot - wB;
      if (!wF) break;
      sB += t * oh[t];
      const d = sB / wB - (sum - sB) / wF;
      if (wB * wF * d * d > best) { best = wB * wF * d * d; thr = t; }
    }
    let core = 0;
    for (let acc = 0, want = flat.length * 0.0025; core < 255 && (acc += full[core]) < want;) core++;
    thr = Math.max(inverted ? 200 : 110, Math.max(Math.min(200, thr), Math.min(215, core + 12)));
    const weak = Math.min(225, Math.round(thr + 0.45 * (255 - thr)));
    return { flat, inverted, thr, weak };
  }

  /** Per-band adaptive strong/weak thresholds so faint pencil/ballpoint bands survive alongside dark printed headers. */
  function bandThresholds(flat, w, h, thr, weak) {
    const bands = Math.max(1, Math.min(16, Math.round(h / 96)));
    const bandH = Math.ceil(h / bands);
    const bandThr = new Uint8Array(bands).fill(thr);
    const bandWeak = new Uint8Array(bands).fill(Math.max(thr, weak));
    const x0 = Math.round(w * 0.06);
    const x1 = Math.max(x0 + 1, Math.round(w * 0.94));
    const bw = x1 - x0;
    const hist = new Uint32Array(256);

    for (let b = 0; b < bands; b++) {
      const y0 = b * bandH;
      const y1 = Math.min(h, y0 + bandH);
      const area = (y1 - y0) * bw;
      if (area < 400) continue;
      hist.fill(0);
      let strongCnt = 0;
      let faintCnt = 0;
      let minV = 255;
      for (let y = y0; y < y1; y++) {
        const o = y * w;
        for (let x = x0; x < x1; x++) {
          const v = flat[o + x];
          hist[v]++;
          if (v < minV) minV = v;
          if (v <= thr) strongCnt++;
          if (v <= 236) faintCnt++;
        }
      }
      // page-flatten scales by 255/232 (~1.10x), so faint pencil (~195) lands near 218-224 on pure-255 paper
      const strongShare = strongCnt / area;
      const faintShare = faintCnt / area;
      if (strongShare >= 0.004 || faintShare < 0.0012 || faintShare > 0.22 || minV > 224) continue;
      let sharp = 0;
      for (let y = y0 + 1; y < y1 - 1; y += 2) {
        const o = y * w;
        for (let x = x0 + 1; x < x1 - 1; x += 2) {
          const v = flat[o + x];
          if (v > 234) continue;
          const nbMax = Math.max(flat[o + x - 1], flat[o + x + 1], flat[o + x - w], flat[o + x + w]);
          if (nbMax - v >= 16) sharp++;
        }
      }
      if (sharp < Math.max(12, faintCnt * 0.015)) continue;
      let pCore = 0;
      for (let acc = 0, want = Math.max(12, area * 0.003); pCore < 236 && (acc += hist[pCore]) < want;) pCore++;
      const lThr = Math.max(thr, Math.min(228, Math.max(minV + 18, pCore + 12)));
      bandThr[b] = lThr;
      bandWeak[b] = Math.min(238, Math.max(weak, lThr + 12));
    }
    return { bandThr, bandWeak, bandH, bands };
  }

  /** Standalone horizontal/vertical thin rule stripper fallback when hwRuleStrip is not loaded. */
  function stripSimpleRules(data, w, h, scale) {
    const thick = Math.max(3, Math.round(5 * scale));
    const minH = Math.max(36, Math.round(w * 0.14));
    const minV = Math.max(36, Math.round(h * 0.10));
    const erase = [];
    for (let y = 0; y < h; y++) {
      const o = y * w;
      for (let x = 0; x < w;) {
        if (!data[o + x]) { x++; continue; }
        let e = x;
        while (e < w && data[o + e]) e++;
        if (e - x >= minH) {
          for (let k = x; k < e; k++) {
            let t = 1;
            for (let yy = y - 1; t <= thick && yy >= 0 && data[yy * w + k]; yy--) t++;
            for (let yy = y + 1; t <= thick && yy < h && data[yy * w + k]; yy++) t++;
            if (t <= thick) erase.push(o + k);
          }
        }
        x = e;
      }
    }
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h;) {
        if (!data[y * w + x]) { y++; continue; }
        let e = y;
        while (e < h && data[e * w + x]) e++;
        if (e - y >= minV) {
          for (let k = y; k < e; k++) {
            let t = 1;
            const o = k * w;
            for (let xx = x - 1; t <= thick && xx >= 0 && data[o + xx]; xx--) t++;
            for (let xx = x + 1; t <= thick && xx < w && data[o + xx]; xx++) t++;
            if (t <= thick) erase.push(o + x);
          }
        }
        y = e;
      }
    }
    for (let i = 0; i < erase.length; i++) data[erase[i]] = 0;
  }

  /** Adaptive binarization, rule/gutter stripping, 8-CC labeling, and speck/frame/dotted-paper filtering. */
  function extractComponents(flat, w, h, thr, weak) {
    const scale = Math.max(0.3, w / 1650);
    const { bandThr, bandWeak, bandH, bands } = bandThresholds(flat, w, h, thr, weak);
    const data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const b = Math.min(bands - 1, Math.floor(y / bandH));
      const bw = bandWeak[b];
      const o = y * w;
      for (let x = 0; x < w; x++) if (flat[o + x] <= bw) data[o + x] = 1;
    }
    const rules = need('hwRuleStrip', './rule-strip.js');
    if (rules && typeof rules.stripDenseBands === 'function' && typeof rules.stripRules === 'function') {
      const binObj = { data, w, h };
      rules.stripDenseBands(binObj);
      rules.stripRules(binObj, scale);
    } else {
      stripSimpleRules(data, w, h, scale);
    }

    const lab = new Int32Array(w * h);
    const stack = new Int32Array(w * h);
    const comps = [];
    for (let s = 0; s < data.length; s++) {
      if (!data[s] || lab[s]) continue;
      const id = comps.length + 1;
      let top = 0; let n = 0; let sx = 0; let sy = 0; let strong = 0;
      let x0 = w; let x1 = 0; let y0 = h; let y1 = 0;
      stack[top++] = s; lab[s] = id;
      while (top) {
        const p = stack[--top];
        const x = p % w; const y = (p - x) / w;
        const b = Math.min(bands - 1, Math.floor(y / bandH));
        if (flat[p] <= bandThr[b]) strong++;
        n++; sx += x; sy += y;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          const oo = yy * w;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const q = oo + xx;
            if (data[q] && !lab[q]) { lab[q] = id; stack[top++] = q; }
          }
        }
      }
      comps.push({ id, x0, y0, x1: x1 + 1, y1: y1 + 1, n, cx: sx / n, cy: sy / n, keep: strong >= 3 });
    }

    const speckMin = Math.max(4, Math.round(SPECK_MIN * scale * scale));
    const edgeM = 0.01 * Math.max(w, h);
    const hs0 = comps.filter((c) => c.keep && c.n >= Math.max(12, 20 * scale) && c.y1 - c.y0 >= Math.max(5, 6 * scale)).map((c) => c.y1 - c.y0);
    const typical = median(hs0) || Math.round(18 * scale);

    for (const c of comps) {
      if (!c.keep) continue;
      const bw = c.x1 - c.x0;
      const bh = c.y1 - c.y0;
      const edge = c.x0 <= edgeM || c.y0 <= edgeM || c.x1 >= w - edgeM || c.y1 >= h - edgeM;
      if (c.n < speckMin) c.keep = false;
      else if ((bh > h * 0.18 && bw < 0.25 * bh) || bw > w * 0.88) c.keep = false;
      else if (edge && (bh > h * 0.15 || bw > w * 0.30)) c.keep = false;
      else if (bw > w * 0.15 && bw > 14 * bh) c.keep = false;
      else if (bh > h * 0.06 && bh > 12 * bw) c.keep = false;
      else if (bw > 3 * typical && bh > 3 * typical && c.n > 0.58 * bw * bh) c.keep = false;
    }

    const hs = comps.filter((c) => c.keep && c.n >= Math.max(12, 20 * scale) && c.y1 - c.y0 >= Math.max(5, 6 * scale)).map((c) => c.y1 - c.y0);
    const charH = median(hs) || Math.round(18 * scale);

    const big = (c) => c.keep && (c.y1 - c.y0 >= Math.max(5, 0.45 * charH) || c.x1 - c.x0 >= Math.max(6, 0.8 * charH) || c.n >= Math.max(16, 0.16 * charH * charH));
    const smallKept = comps.filter((c) => c.keep && !big(c));
    const bigKept = comps.filter(big);
    if (!bigKept.length) {
      for (const c of comps) c.keep = false;
    } else if (smallKept.length) {
      const cell = Math.max(4, Math.round(charH / 2));
      const gw = Math.ceil(w / cell);
      const gh = Math.ceil(h / cell);
      const near = new Uint8Array(gw * gh);
      for (const c of bigKept) {
        const gx0 = Math.max(0, Math.floor(c.x0 / cell) - 2);
        const gx1 = Math.min(gw - 1, Math.floor((c.x1 - 1) / cell) + 2);
        const gy0 = Math.max(0, Math.floor(c.y0 / cell) - 2);
        const gy1 = Math.min(gh - 1, Math.floor((c.y1 - 1) / cell) + 2);
        for (let gy = gy0; gy <= gy1; gy++) near.fill(1, gy * gw + gx0, gy * gw + gx1 + 1);
      }
      for (const c of smallKept) {
        if (!near[Math.floor(c.cy / cell) * gw + Math.floor(c.cx / cell)]) c.keep = false;
      }
    }

    for (let i = 0; i < lab.length; i++) if (lab[i] && !comps[lab[i] - 1].keep) data[i] = 0;
    return { bin: { data, w, h }, label: lab, comps, charH };
  }

  /** Group kept components into line/region candidates, splitting accidentally stacked multi-row blocks. */
  function groupRegions(comps, charH, w, h) {
    const kept = comps.filter((c) => c.keep);
    if (!kept.length) return [];

    const textScale = Math.max(8, charH);
    const isGraphicBlob = (c) => (c.y1 - c.y0) > 4.2 * textScale && (c.x1 - c.x0) > 2.5 * textScale;
    const blobs = [];
    const strokes = [];
    for (const c of kept) {
      if (isGraphicBlob(c)) blobs.push(c);
      else strokes.push(c);
    }

    const n = strokes.length;
    const parent = new Int32Array(n);
    for (let i = 0; i < n; i++) parent[i] = i;
    const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
    const unite = (a, b) => { const ra = find(a); const rb = find(b); if (ra !== rb) parent[ra] = rb; };

    const order = strokes.map((_, i) => i).sort((a, b) => strokes[a].x0 - strokes[b].x0);
    const maxHGap = Math.max(14, Math.min(w * 0.10, 2.2 * textScale));
    for (let ii = 0; ii < n; ii++) {
      const i = order[ii];
      const a = strokes[i];
      const ah = a.y1 - a.y0;
      const aCy = (a.y0 + a.y1) * 0.5;
      for (let jj = ii + 1; jj < n; jj++) {
        const j = order[jj];
        const b = strokes[j];
        const hgap = b.x0 - a.x1;
        if (hgap > maxHGap) break;
        const bh = b.y1 - b.y0;
        const bCy = (b.y0 + b.y1) * 0.5;
        const ovY = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        const minH = Math.max(1, Math.min(ah, bh));
        const maxH = Math.max(ah, bh);
        const vgap = Math.max(0, Math.max(a.y0 - b.y1, b.y0 - a.y1));
        const sameLine = ovY >= 0.35 * minH && Math.abs(aCy - bCy) <= 0.55 * Math.max(ah, bh, textScale);
        const accentAttach = minH < 0.45 * textScale && hgap <= 0.2 * textScale && vgap <= 0.4 * textScale && maxH <= 2.2 * textScale;
        if (sameLine || accentAttach) unite(i, j);
      }
    }

    const clusters = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      let g = clusters.get(r);
      if (!g) {
        g = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, ink: 0, strokes: [] };
        clusters.set(r, g);
      }
      const c = strokes[i];
      if (c.x0 < g.x0) g.x0 = c.x0;
      if (c.y0 < g.y0) g.y0 = c.y0;
      if (c.x1 > g.x1) g.x1 = c.x1;
      if (c.y1 > g.y1) g.y1 = c.y1;
      g.ink += c.n;
      g.strokes.push(c);
    }

    const pushCluster = (sts, outArr) => {
      if (!sts.length) return;
      let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity; let ink = 0;
      for (const c of sts) {
        if (c.x0 < x0) x0 = c.x0;
        if (c.y0 < y0) y0 = c.y0;
        if (c.x1 > x1) x1 = c.x1;
        if (c.y1 > y1) y1 = c.y1;
        ink += c.n;
      }
      const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, ink };
      if (box.w < 6 && box.h < 6) return;
      if (box.w < 0.4 * textScale && box.h < 0.4 * textScale) return;
      outArr.push({ box, strokes: sts });
    };

    const out = [];
    for (const g of clusters.values()) {
      const bh = g.y1 - g.y0;
      if (bh > 2.5 * textScale && g.strokes.length >= 10) {
        const byY = g.strokes.slice().sort((a, b) => a.cy - b.cy);
        const rows = [[byY[0]]];
        let rowY0 = byY[0].y0;
        let rowY1 = byY[0].y1;
        for (let k = 1; k < byY.length; k++) {
          const c = byY[k];
          const ov = Math.min(rowY1, c.y1) - Math.max(rowY0, c.y0);
          if (ov > 0.1 * Math.min(rowY1 - rowY0, c.y1 - c.y0)) {
            rows[rows.length - 1].push(c);
            rowY0 = Math.min(rowY0, c.y0);
            rowY1 = Math.max(rowY1, c.y1);
          } else {
            rows.push([c]);
            rowY0 = c.y0;
            rowY1 = c.y1;
          }
        }
        if (rows.length > 1) {
          for (const r of rows) pushCluster(r, out);
          continue;
        }
      }
      pushCluster(g.strokes, out);
    }
    for (const c of blobs) {
      out.push({ box: { x: c.x0, y: c.y0, w: c.x1 - c.x0, h: c.y1 - c.y0, ink: c.n }, strokes: [c] });
    }

    out.sort((a, b) => (Math.abs(a.box.y - b.box.y) > 0.5 * textScale ? a.box.y - b.box.y : a.box.x - b.box.x));
    return out;
  }

  PDFStudy.hwDetectPrep = {
    DEFAULT_MAX_DIM,
    median,
    toGrayInput,
    downsampleGray,
    downsampleRgba,
    analyzeColorPatch,
    isPhotoOrGraphic,
    flattenPage,
    bandThresholds,
    extractComponents,
    groupRegions,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.hwDetectPrep;
})(typeof self !== 'undefined' ? self : typeof globalThis !== 'undefined' ? globalThis : this);
