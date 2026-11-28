/**
 * Where a page's images, painted paths and annotation ink sit, so ink-detect.js can tell a picture or
 * handwriting next to typed text from a background or a table rule. Pure functions, no DOM.
 *   measure(opList, OPS, baseTransform) -> { images: [box], paths: [pathBox], pathsMeasured }
 *   inkAnnotations(annotations, baseTransform) -> { strokes, boxes: [box] }
 * Boxes are { x, y, w, h } in the same top-left page coordinates as the page lines when baseTransform is
 * the PDF.js viewport transform at scale 1 (without it they stay in PDF user space).
 * Each pathBox carries sub-command & graphics-state metadata when available:
 *   { x, y, w, h, stroked, filled, closed, isRect, dashed, subpaths, segments, curves,
 *     orthoSegs, arcLen, chordLen, turnVar, lineWidth, roundCap }
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const IDENTITY = [1, 0, 0, 1, 0, 0];
  const MAX_PATH_BOXES = 6000; // enough to judge a page; a dense drawing is not stored stroke by stroke
  const MIN_INK_STROKE_PT = 2; // reject single tiny stray dots (< 2pt) in PDF /Ink annotations
  const INK_CLUSTER_GAP_X = 28;
  const INK_CLUSTER_GAP_Y = 22;
  const CUBIC_STEPS = 4;

  const PAINT_META = {
    stroke: { stroked: true, filled: false, closes: false },
    closeStroke: { stroked: true, filled: false, closes: true },
    fill: { stroked: false, filled: true, closes: false },
    eoFill: { stroked: false, filled: true, closes: false },
    fillStroke: { stroked: true, filled: true, closes: false },
    eoFillStroke: { stroked: true, filled: true, closes: false },
    closeFillStroke: { stroked: true, filled: true, closes: true },
    closeEOFillStroke: { stroked: true, filled: true, closes: true },
  };
  const IMAGE_NAMES = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintJpegXObject'];

  const isMatrix = (m) => Array.isArray(m) || (m && typeof m.length === 'number' && m.length >= 6);
  const isArrayLike = (v) => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));

  /** a then b: the matrix that applies `b` first and `a` second (PDF "cm" order). */
  function multiply(a, b) {
    return [
      a[0] * b[0] + a[2] * b[1],
      a[1] * b[0] + a[3] * b[1],
      a[0] * b[2] + a[2] * b[3],
      a[1] * b[2] + a[3] * b[3],
      a[0] * b[4] + a[2] * b[5] + a[4],
      a[1] * b[4] + a[3] * b[5] + a[5],
    ];
  }

  function applyPt(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }

  function matrixScale(m) {
    const det = Math.abs(m[0] * m[3] - m[1] * m[2]);
    if (det > 1e-12) return Math.sqrt(det);
    return Math.hypot(m[0], m[1]) || Math.hypot(m[2], m[3]) || 1;
  }

  /** Bounding box of the rectangle (x0, y0)-(x1, y1) after the matrix. */
  function boxOf(m, x0, y0, x1, y1) {
    const xs = [];
    const ys = [];
    for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
      xs.push(m[0] * x + m[2] * y + m[4]);
      ys.push(m[1] * x + m[3] * y + m[5]);
    }
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top };
  }

  const finite = (box) => [box.x, box.y, box.w, box.h].every(Number.isFinite);

  function idSet(OPS, names) {
    const set = new Set();
    for (const n of names) {
      if (typeof OPS[n] === 'number') set.add(OPS[n]);
    }
    return set;
  }

  function paintMap(OPS) {
    const map = new Map();
    for (const [name, meta] of Object.entries(PAINT_META)) {
      if (typeof OPS[name] === 'number') map.set(OPS[name], meta);
    }
    return map;
  }

  function newPathState() {
    return {
      hasSubOps: false,
      minX: Infinity,
      minY: Infinity,
      maxX: -Infinity,
      maxY: -Infinity,
      subpaths: 0,
      segments: 0,
      curves: 0,
      orthoSegs: 0,
      rectOps: 0,
      closed: false,
      allAxisAligned: true,
      arcLen: 0,
      chordLen: 0,
      turnSum: 0,
      turnSqSum: 0,
      turnCount: 0,
      cur: null,
      subStart: null,
      subHasSegs: false,
      prevDir: null,
      fallbackBox: null,
    };
  }

  function includePt(st, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < st.minX) st.minX = x;
    if (y < st.minY) st.minY = y;
    if (x > st.maxX) st.maxX = x;
    if (y > st.maxY) st.maxY = y;
  }

  function recordSegment(st, ax, ay, bx, by, trackOrtho) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (!(len > 1e-5)) return;
    st.arcLen += len;
    st.subHasSegs = true;
    if (trackOrtho) {
      const adx = Math.abs(dx);
      const ady = Math.abs(dy);
      if (adx <= 0.05 * ady || ady <= 0.05 * adx) st.orthoSegs += 1;
      else st.allAxisAligned = false;
    }
    const ux = dx / len;
    const uy = dy / len;
    if (st.prevDir) {
      const cross = st.prevDir[0] * uy - st.prevDir[1] * ux;
      const dot = st.prevDir[0] * ux + st.prevDir[1] * uy;
      const ang = Math.atan2(cross, dot);
      st.turnSum += ang;
      st.turnSqSum += ang * ang;
      st.turnCount += 1;
    }
    st.prevDir = [ux, uy];
  }

  function finishSubpath(st) {
    if (st.subStart && st.cur && st.subHasSegs) {
      st.chordLen += Math.hypot(st.cur[0] - st.subStart[0], st.cur[1] - st.subStart[1]);
    }
    st.subStart = null;
    st.subHasSegs = false;
    st.prevDir = null;
  }

  function sampleCubic(st, p0, p1, p2, p3) {
    includePt(st, p0[0], p0[1]);
    includePt(st, p3[0], p3[1]);
    let prevX = p0[0];
    let prevY = p0[1];
    for (let s = 1; s <= CUBIC_STEPS; s++) {
      const t = s / CUBIC_STEPS;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      const x = mt2 * mt * p0[0] + 3 * mt2 * t * p1[0] + 3 * mt * t2 * p2[0] + t2 * t * p3[0];
      const y = mt2 * mt * p0[1] + 3 * mt2 * t * p1[1] + 3 * mt * t2 * p2[1] + t2 * t * p3[1];
      includePt(st, x, y);
      recordSegment(st, prevX, prevY, x, y, false);
      prevX = x;
      prevY = y;
    }
    st.allAxisAligned = false;
    st.cur = p3;
  }

  function consumeSubOp(st, op, coords, k, OPS, ctm) {
    if (typeof OPS.moveTo === 'number' && op === OPS.moveTo) {
      if (k + 2 > coords.length) return coords.length;
      finishSubpath(st);
      const p = applyPt(ctm, coords[k], coords[k + 1]);
      includePt(st, p[0], p[1]);
      st.hasSubOps = true;
      st.subpaths += 1;
      st.cur = p;
      st.subStart = p;
      return k + 2;
    }
    if (typeof OPS.lineTo === 'number' && op === OPS.lineTo) {
      if (k + 2 > coords.length) return coords.length;
      const p = applyPt(ctm, coords[k], coords[k + 1]);
      includePt(st, p[0], p[1]);
      st.hasSubOps = true;
      st.segments += 1;
      if (st.cur) recordSegment(st, st.cur[0], st.cur[1], p[0], p[1], true);
      else st.subStart = p;
      st.cur = p;
      return k + 2;
    }
    if (typeof OPS.curveTo === 'number' && op === OPS.curveTo) {
      if (k + 6 > coords.length) return coords.length;
      const p1 = applyPt(ctm, coords[k], coords[k + 1]);
      const p2 = applyPt(ctm, coords[k + 2], coords[k + 3]);
      const p3 = applyPt(ctm, coords[k + 4], coords[k + 5]);
      st.hasSubOps = true;
      st.curves += 1;
      if (st.cur) sampleCubic(st, st.cur, p1, p2, p3);
      else {
        includePt(st, p3[0], p3[1]);
        st.cur = p3;
        st.subStart = p3;
      }
      return k + 6;
    }
    if (typeof OPS.curveTo2 === 'number' && op === OPS.curveTo2) {
      if (k + 4 > coords.length) return coords.length;
      const p2 = applyPt(ctm, coords[k], coords[k + 1]);
      const p3 = applyPt(ctm, coords[k + 2], coords[k + 3]);
      st.hasSubOps = true;
      st.curves += 1;
      if (st.cur) sampleCubic(st, st.cur, st.cur, p2, p3);
      else {
        includePt(st, p3[0], p3[1]);
        st.cur = p3;
        st.subStart = p3;
      }
      return k + 4;
    }
    if (typeof OPS.curveTo3 === 'number' && op === OPS.curveTo3) {
      if (k + 4 > coords.length) return coords.length;
      const p1 = applyPt(ctm, coords[k], coords[k + 1]);
      const p3 = applyPt(ctm, coords[k + 2], coords[k + 3]);
      st.hasSubOps = true;
      st.curves += 1;
      if (st.cur) sampleCubic(st, st.cur, p1, p3, p3);
      else {
        includePt(st, p3[0], p3[1]);
        st.cur = p3;
        st.subStart = p3;
      }
      return k + 4;
    }
    if (typeof OPS.closePath === 'number' && op === OPS.closePath) {
      st.hasSubOps = true;
      st.closed = true;
      if (st.cur && st.subStart) {
        const d = Math.hypot(st.cur[0] - st.subStart[0], st.cur[1] - st.subStart[1]);
        if (d > 1e-4) {
          st.segments += 1;
          recordSegment(st, st.cur[0], st.cur[1], st.subStart[0], st.subStart[1], true);
        }
        st.cur = st.subStart;
      }
      st.subStart = null;
      st.subHasSegs = false;
      st.prevDir = null;
      return k;
    }
    if (typeof OPS.rectangle === 'number' && op === OPS.rectangle) {
      if (k + 4 > coords.length) return coords.length;
      finishSubpath(st);
      const rx = coords[k];
      const ry = coords[k + 1];
      const rw = coords[k + 2];
      const rh = coords[k + 3];
      const c0 = applyPt(ctm, rx, ry);
      const c1 = applyPt(ctm, rx + rw, ry);
      const c2 = applyPt(ctm, rx + rw, ry + rh);
      const c3 = applyPt(ctm, rx, ry + rh);
      includePt(st, c0[0], c0[1]);
      includePt(st, c1[0], c1[1]);
      includePt(st, c2[0], c2[1]);
      includePt(st, c3[0], c3[1]);
      st.hasSubOps = true;
      st.subpaths += 1;
      st.rectOps += 1;
      st.segments += 4;
      st.orthoSegs += 4;
      st.closed = true;
      st.arcLen += Math.hypot(c1[0] - c0[0], c1[1] - c0[1])
        + Math.hypot(c2[0] - c1[0], c2[1] - c1[1])
        + Math.hypot(c3[0] - c2[0], c3[1] - c2[1])
        + Math.hypot(c0[0] - c3[0], c0[1] - c3[1]);
      st.cur = c0;
      st.subStart = null;
      st.subHasSegs = false;
      st.prevDir = null;
      return k + 4;
    }
    return k;
  }

  function consumeSubOps(st, ops, coords, OPS, ctm) {
    let k = 0;
    for (let j = 0; j < ops.length; j++) {
      k = consumeSubOp(st, ops[j], coords, k, OPS, ctm);
    }
  }

  function mergeBox(a, b) {
    if (!a) return b;
    if (!b) return a;
    const x0 = Math.min(a.x, b.x);
    const y0 = Math.min(a.y, b.y);
    const x1 = Math.max(a.x + a.w, b.x + b.w);
    const y1 = Math.max(a.y + a.h, b.y + b.h);
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  function finalizePath(st, paintInfo, gstate) {
    if (!st || !paintInfo) return null;
    finishSubpath(st);
    let box = null;
    if (st.hasSubOps && Number.isFinite(st.minX) && Number.isFinite(st.minY)) {
      box = { x: st.minX, y: st.minY, w: Math.max(0, st.maxX - st.minX), h: Math.max(0, st.maxY - st.minY) };
    } else if (st.fallbackBox) {
      box = st.fallbackBox;
    }
    if (!box || !finite(box)) return null;
    const closed = Boolean(st.closed || paintInfo.closes);
    const isRect = Boolean(
      st.hasSubOps && (
        (st.rectOps > 0 && st.curves === 0 && st.subpaths === st.rectOps) ||
        (st.subpaths === 1 && st.curves === 0 && closed && st.allAxisAligned && st.segments >= 3 && st.segments <= 5 && st.orthoSegs >= 3)
      )
    );
    const turnMean = st.turnCount ? st.turnSum / st.turnCount : 0;
    const turnVar = st.turnCount >= 2 ? Math.max(0, st.turnSqSum / st.turnCount - turnMean * turnMean) : 0;
    const lineWidth = gstate.lineWidth * matrixScale(gstate.ctm);
    return {
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
      stroked: paintInfo.stroked,
      filled: paintInfo.filled,
      closed,
      isRect,
      dashed: gstate.dashed,
      subpaths: st.subpaths,
      segments: st.segments,
      curves: st.curves,
      orthoSegs: st.orthoSegs,
      arcLen: st.arcLen,
      chordLen: st.chordLen,
      turnVar,
      lineWidth,
      roundCap: gstate.lineCap === 1,
    };
  }

  function cloneState(gs) {
    return { ctm: gs.ctm.slice(), lineWidth: gs.lineWidth, lineCap: gs.lineCap, lineJoin: gs.lineJoin, dashed: gs.dashed };
  }

  /**
   * Walks the operator list keeping the current transform and graphics state (line width, cap, join, dash),
   * and records the page box and sub-command geometry of every image and every painted path.
   * Gracefully falls back to constructPath's minMax [minX, maxX, minY, maxY] in a[2] when sub-ops are absent.
   */
  function measure(opList, OPS, baseTransform) {
    const out = { images: [], paths: [], pathsMeasured: false };
    if (!opList || !Array.isArray(opList.fnArray) || !OPS) return out;
    const paints = paintMap(OPS);
    const images = idSet(OPS, IMAGE_NAMES);
    const directSubOps = idSet(OPS, ['moveTo', 'lineTo', 'curveTo', 'curveTo2', 'curveTo3', 'closePath', 'rectangle']);
    const fns = opList.fnArray;
    const args = opList.argsArray || [];
    const stack = [];
    let gs = {
      ctm: isMatrix(baseTransform) ? Array.from(baseTransform).slice(0, 6) : IDENTITY.slice(),
      lineWidth: 1,
      lineCap: 0,
      lineJoin: 0,
      dashed: false,
    };
    let pending = null;

    for (let i = 0; i < fns.length; i++) {
      const fn = fns[i];
      const a = args[i] || [];
      if (typeof OPS.save === 'number' && fn === OPS.save) {
        stack.push(cloneState(gs));
      } else if (typeof OPS.restore === 'number' && fn === OPS.restore) {
        if (stack.length) gs = stack.pop();
      } else if (typeof OPS.transform === 'number' && fn === OPS.transform) {
        if (a.length >= 6) gs.ctm = multiply(gs.ctm, a);
      } else if (typeof OPS.setLineWidth === 'number' && fn === OPS.setLineWidth) {
        if (Number.isFinite(a[0])) gs.lineWidth = a[0];
      } else if (typeof OPS.setLineCap === 'number' && fn === OPS.setLineCap) {
        if (Number.isFinite(a[0])) gs.lineCap = a[0];
      } else if (typeof OPS.setLineJoin === 'number' && fn === OPS.setLineJoin) {
        if (Number.isFinite(a[0])) gs.lineJoin = a[0];
      } else if (typeof OPS.setDash === 'number' && fn === OPS.setDash) {
        gs.dashed = Boolean(isArrayLike(a[0]) && a[0].length > 0);
      } else if (typeof OPS.paintFormXObjectBegin === 'number' && fn === OPS.paintFormXObjectBegin) {
        stack.push(cloneState(gs));
        if (isMatrix(a[0])) gs.ctm = multiply(gs.ctm, a[0]);
      } else if (typeof OPS.paintFormXObjectEnd === 'number' && fn === OPS.paintFormXObjectEnd) {
        if (stack.length) gs = stack.pop();
      } else if (typeof OPS.beginAnnotation === 'number' && fn === OPS.beginAnnotation) {
        stack.push(cloneState(gs));
        if (isMatrix(a[2])) gs.ctm = multiply(gs.ctm, a[2]);
        if (isMatrix(a[3])) gs.ctm = multiply(gs.ctm, a[3]);
      } else if (typeof OPS.endAnnotation === 'number' && fn === OPS.endAnnotation) {
        if (stack.length) gs = stack.pop();
      } else if (typeof OPS.constructPath === 'number' && fn === OPS.constructPath) {
        if (!pending) pending = newPathState();
        const subOps = isArrayLike(a[0]) ? a[0] : null;
        const coords = isArrayLike(a[1]) ? a[1] : null;
        if (subOps && subOps.length && coords) {
          consumeSubOps(pending, subOps, coords, OPS, gs.ctm);
          if (pending.hasSubOps) out.pathsMeasured = true;
        }
        const mm = a[2];
        if (mm && mm.length >= 4) {
          const fb = boxOf(gs.ctm, mm[0], mm[2], mm[1], mm[3]);
          if (finite(fb)) {
            pending.fallbackBox = mergeBox(pending.fallbackBox, fb);
            out.pathsMeasured = true;
          }
        }
        // Newer PDF.js builds fold the paint operator into constructPath's first argument
        if (typeof a[0] === 'number' && paints.has(a[0])) {
          const pathBox = finalizePath(pending, paints.get(a[0]), gs);
          if (pathBox && out.paths.length < MAX_PATH_BOXES) out.paths.push(pathBox);
          pending = null;
        }
      } else if (directSubOps.has(fn)) {
        if (!pending) pending = newPathState();
        consumeSubOp(pending, fn, a, 0, OPS, gs.ctm);
        if (pending.hasSubOps) out.pathsMeasured = true;
      } else if (paints.has(fn)) {
        const pathBox = finalizePath(pending, paints.get(fn), gs);
        if (pathBox && out.paths.length < MAX_PATH_BOXES) out.paths.push(pathBox);
        pending = null;
      } else if (typeof OPS.endPath === 'number' && fn === OPS.endPath) {
        pending = null;
      } else if (images.has(fn)) {
        const box = boxOf(gs.ctm, 0, 0, 1, 1);
        if (finite(box)) out.images.push(box);
      }
    }
    return out;
  }

  /** Extracts transformed points from one PDF.js /Ink inkList entry ({x,y} objects, [x,y] pairs, or flat numbers). */
  function parseInkList(list, m) {
    if (!isArrayLike(list) || !list.length) return null;
    const pts = [];
    const first = list[0];
    if (first && typeof first === 'object' && !Array.isArray(first) && Number.isFinite(first.x) && Number.isFinite(first.y)) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) pts.push(applyPt(m, p.x, p.y));
      }
    } else if (Array.isArray(first) && first.length >= 2) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])) pts.push(applyPt(m, p[0], p[1]));
      }
    } else if (typeof first === 'number') {
      for (let i = 0; i + 1 < list.length; i += 2) {
        if (Number.isFinite(list[i]) && Number.isFinite(list[i + 1])) pts.push(applyPt(m, list[i], list[i + 1]));
      }
    }
    return pts.length ? pts : null;
  }

  /** Groups nearby stroke bounding boxes into tight clusters rather than one giant full-page annotation rect. */
  function clusterBoxes(boxes, gapX, gapY) {
    const n = boxes.length;
    if (!n) return [];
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
    const byX = boxes.map((b, idx) => ({ b, idx })).sort((a, b) => a.b.x - b.b.x);
    for (let i = 0; i < n; i++) {
      const a = byX[i];
      const aRight = a.b.x + a.b.w;
      const aBot = a.b.y + a.b.h;
      for (let j = i + 1; j < n; j++) {
        const b = byX[j];
        if (b.b.x - aRight > gapX) break;
        const vGap = Math.max(a.b.y - (b.b.y + b.b.h), b.b.y - aBot);
        if (vGap <= gapY) unite(a.idx, b.idx);
      }
    }
    const groups = new Map();
    for (let i = 0; i < n; i++) {
      const r = find(i);
      const cur = groups.get(r);
      const b = boxes[i];
      if (!cur) groups.set(r, { x0: b.x, y0: b.y, x1: b.x + b.w, y1: b.y + b.h });
      else {
        if (b.x < cur.x0) cur.x0 = b.x;
        if (b.y < cur.y0) cur.y0 = b.y;
        if (b.x + b.w > cur.x1) cur.x1 = b.x + b.w;
        if (b.y + b.h > cur.y1) cur.y1 = b.y + b.h;
      }
    }
    return Array.from(groups.values())
      .map((g) => ({ x: g.x0, y: g.y0, w: g.x1 - g.x0, h: g.y1 - g.y0 }))
      .sort((a, b) => a.y - b.y || a.x - b.x);
  }

  /**
   * Freehand ink stored as annotations (Apple Pencil markup, "I wrote on the PDF" exports): PDF.js
   * getAnnotations() entries with subtype 'Ink'. Highlights, links and typed notes are not ink.
   * Extracts per-stroke polylines/bounds from an.inkLists when present, rejects stray dots < 2pt,
   * and clusters nearby strokes into tight read boxes instead of using a single full-page an.rect.
   */
  function inkAnnotations(annotations, baseTransform) {
    const out = { strokes: 0, boxes: [] };
    const m = isMatrix(baseTransform) ? baseTransform : IDENTITY;
    const strokeBoxes = [];
    const fallbackBoxes = [];

    for (const an of annotations || []) {
      if (!an || an.subtype !== 'Ink' || an.hidden) continue;
      const lists = Array.isArray(an.inkLists) ? an.inkLists : [];
      let sawPoints = false;
      for (let i = 0; i < lists.length; i++) {
        const pts = parseInkList(lists[i], m);
        if (!pts) continue;
        sawPoints = true;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let arcLen = 0;
        for (let j = 0; j < pts.length; j++) {
          const [px, py] = pts[j];
          if (px < minX) minX = px;
          if (py < minY) minY = py;
          if (px > maxX) maxX = px;
          if (py > maxY) maxY = py;
          if (j > 0) arcLen += Math.hypot(px - pts[j - 1][0], py - pts[j - 1][1]);
        }
        const box = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
        if (!finite(box)) continue;
        // Reject single tiny stray dots (< 2pt)
        if (Math.max(box.w, box.h) < MIN_INK_STROKE_PT && arcLen < MIN_INK_STROKE_PT) continue;
        out.strokes += 1;
        strokeBoxes.push(box);
      }

      if (!sawPoints) {
        const r = an.rect;
        const box = r && r.length >= 4 ? boxOf(m, r[0], r[1], r[2], r[3]) : null;
        if (box && finite(box) && Math.max(box.w, box.h) < MIN_INK_STROKE_PT && lists.length <= 1) continue;
        out.strokes += Math.max(1, lists.length);
        if (box && finite(box)) fallbackBoxes.push(box);
      }
    }

    const clustered = clusterBoxes(strokeBoxes, INK_CLUSTER_GAP_X, INK_CLUSTER_GAP_Y);
    out.boxes = clustered.concat(fallbackBoxes);
    return out;
  }

  /** Area of the overlap of two boxes. */
  function overlap(a, b) {
    const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h : 0;
  }

  /** Box of a page line (line-builder.js shape). */
  const lineBox = (l) => ({ x: l.x0, y: l.topY, w: Math.max(0, l.x1 - l.x0), h: Math.max(0, l.bottomY - l.topY) });

  /** Expand `box` by `pad` on each side, clamped to optional { width, height } bounds. */
  function expandBox(box, pad, bounds) {
    if (!box) return null;
    const p = Math.max(0, Number(pad) || 0);
    const maxW = bounds && bounds.width > 0 ? bounds.width : Infinity;
    const maxH = bounds && bounds.height > 0 ? bounds.height : Infinity;
    const x0 = Math.max(0, box.x - p);
    const y0 = Math.max(0, box.y - p);
    const x1 = Math.min(maxW, box.x + Math.max(0, box.w) + p);
    const y1 = Math.min(maxH, box.y + Math.max(0, box.h) + p);
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }

  /** Exact area covered by the union of `boxes`, clipped to optional { width, height } bounds. */
  function unionArea(boxes, bounds) {
    if (!Array.isArray(boxes) || !boxes.length) return 0;
    const maxW = bounds && bounds.width > 0 ? bounds.width : Infinity;
    const maxH = bounds && bounds.height > 0 ? bounds.height : Infinity;
    const rects = [];
    const xs = [];
    for (const b of boxes) {
      if (!b) continue;
      const x0 = Math.max(0, b.x);
      const y0 = Math.max(0, b.y);
      const x1 = Math.min(maxW, b.x + Math.max(0, b.w));
      const y1 = Math.min(maxH, b.y + Math.max(0, b.h));
      if (x1 > x0 && y1 > y0) {
        rects.push({ x0, y0, x1, y1 });
        xs.push(x0, x1);
      }
    }
    if (!rects.length) return 0;
    xs.sort((a, b) => a - b);
    let area = 0;
    for (let i = 0; i + 1 < xs.length; i++) {
      const a = xs[i];
      const b = xs[i + 1];
      if (b - a <= 1e-9) continue;
      const spans = [];
      for (const r of rects) {
        if (r.x0 <= a && r.x1 >= b) spans.push([r.y0, r.y1]);
      }
      if (!spans.length) continue;
      spans.sort((p, q) => p[0] - q[0]);
      let cur0 = spans[0][0];
      let cur1 = spans[0][1];
      let yLen = 0;
      for (let k = 1; k < spans.length; k++) {
        if (spans[k][0] <= cur1) cur1 = Math.max(cur1, spans[k][1]);
        else {
          yLen += cur1 - cur0;
          cur0 = spans[k][0];
          cur1 = spans[k][1];
        }
      }
      yLen += cur1 - cur0;
      area += (b - a) * yLen;
    }
    return area;
  }

  PDFStudy.inkGeometry = { measure, inkAnnotations, overlap, lineBox, expandBox, unionArea, boxOf, multiply };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.inkGeometry;
  }
})(typeof window !== 'undefined' ? window : globalThis);
