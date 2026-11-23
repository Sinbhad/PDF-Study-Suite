/**
 * Visual Line Builder: PDF.js text items -> reading-order line objects (column-aware, math-aware).
 * Extracted from pdf-loader.js (Strangler Fig); pdfLoader.reconstructLines re-exports reconstructLines.
 * Pipeline: decode glyphs (font-decoder / math-glyphs) -> collapse 2D formulas (formula-builder, using
 * fraction-bar rules from page-rules) -> split columns / margin notes -> group baselines -> format lines.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const BULLET_RE = /^[\s]*([•▪▸◦‣⁃∙◆◇➢➣➤✦✧❖■□●○\-*+]|\d+[.)]|[a-zA-Z][.)])\s+/;
  const need = (key, file) => {
    if (Object.prototype.hasOwnProperty.call(PDFStudy, key)) return PDFStudy[key]; // explicit null disables
    return typeof require === 'function' ? require(file) : null;
  };

  /**
   * Reconstructs visual lines from PDF.js text items; keeps bold headings together.
   * opts.fontNames: Map fontName id -> real font name; opts.decoders: Map id -> font decoder (font-decoder.js);
   * opts.rules: horizontal rules [{x0,x1,y}] (page-rules.js); opts.viewBox: page.view so coordinates land
   * in viewport space (crop boxes often start at e.g. [54, 54], not the origin).
   */
  function reconstructLines(items, styles, pageWidth, pageHeight, opts = {}) {
    const sf = need('spanFormat', './span-format.js');
    const fd = need('fontDecoder', './font-decoder.js');
    const vb = opts.viewBox || [0, 0, pageWidth, pageHeight];
    const plainDecoders = new Map();
    let rawSpans = [];
    for (const item of items) {
      if (!item || typeof item.str !== 'string') continue;
      const realName = opts.fontNames ? opts.fontNames.get(item.fontName) : null;
      let dec = opts.decoders && opts.decoders.get(item.fontName);
      if (!dec && fd) {
        const key = realName || item.fontName || '';
        if (!plainDecoders.has(key)) plainDecoders.set(key, fd.plainDecoder(key));
        dec = plainDecoders.get(key);
      }
      const raw = item.__recovered ? item.str : dec ? dec.decode(item.str) : item.str;
      let text = raw.replace(/[\u0000-\u001f\u007f-\u009f\uFFFD]/g, ' ').replace(/\s+/g, ' ');
      // Wingdings/Symbol bullet glyphs sit in PUA U+F021..U+F0FF; when non-math decoding drops one to "",
      // preserve a standard bullet marker so the item keeps its bullet status and glyph x0.
      const recoveredBullet = !text.trim() && !item.__recovered && /^[\uF021-\uF0FF]$/.test(item.str.trim()) &&
        !(dec && dec.fam && dec.fam.isMath) && (item.width === undefined || item.width > 0);
      if (recoveredBullet) text = '•';
      if (!text.trim()) continue;

      const tr = item.transform || [1, 0, 0, 1, 0, 0];
      const fontSize = Math.round((Math.hypot(tr[2], tr[3]) || Math.abs(tr[3]) || item.height || 10) * 10) / 10;
      // In MathematicalPi-Three, H20902 at tall aspect (d >= 15, d >= 0.8*a) is a piecewise left brace, whereas [22,0,0,8.6] is √
      if (text.trim() === '√' && fontSize >= 15 && Math.abs(tr[3]) >= Math.abs(tr[0]) * 0.8) text = '{';
      const x0 = tr[4] - vb[0];
      const baseY = vb[3] - tr[5]; // baseline, measured down from the top of the viewport
      const width = item.width || text.length * (fontSize * 0.5);
      const styleObj = (styles && styles[item.fontName]) || {};
      const font = sf.classifyFont(item.fontName, styleObj, realName);
      rawSpans.push({
        text, x0, x1: x0 + width, topY: baseY - fontSize, bottomY: baseY, baselineY: baseY, fontSize,
        isBold: font.isBold, isLarge: fontSize >= 13.5, isItalic: font.isItalic, isCode: Boolean(font.isCode),
        isMath: !recoveredBullet && (font.isMath || Boolean(dec && dec.fam.isMath)),
      });
    }

    joinZeroWidthSpaces(rawSpans);
    const fb = need('formulaBuilder', './formula-builder.js');
    if (fb) rawSpans = fb.collapse(rawSpans, opts.rules || []);

    // Two-column pages: left column fully, then right; sidebars/margin notes after the main flow
    const layout = need('columnLayout', './column-layout.js');
    const regions = layout ? layout.splitRegions(rawSpans) : [{ spans: rawSpans, isMargin: false }];
    const main = [];
    const margin = [];
    regions.forEach((r, idx) => {
      for (const line of buildLines(r.spans, pageWidth, pageHeight)) {
        line.column = idx;
        line.isMargin = Boolean(r.isMargin);
        (line.isMargin ? margin : main).push(line);
      }
    });
    return main.concat(margin);
  }

  /**
   * Monospace runs keep a former line-break position as a space that takes no room ("dou ble" drawn as
   * "double"). In a fixed-pitch font every glyph has the same advance, so a run whose width only fits its
   * non-space glyphs has zero-width spaces: they are removed. The pitch is the median of the page's
   * space-free code runs (needs MIN_PITCH_SAMPLES of them).
   */
  const MIN_PITCH_SAMPLES = 3;
  const PITCH_SLACK = 0.3; // glyph advances of tolerance before a space is counted as real

  function joinZeroWidthSpaces(spans) {
    // Advance per glyph as a share of the font size, so runs of different sizes share one pitch
    const pitches = spans.filter((s) => s.isCode && !/\s/.test(s.text) && s.text.length >= 3 && s.x1 > s.x0 && s.fontSize)
      .map((s) => (s.x1 - s.x0) / s.text.length / s.fontSize).sort((a, b) => a - b);
    if (pitches.length < MIN_PITCH_SAMPLES) return;
    const pitch = pitches[Math.floor(pitches.length / 2)];
    for (const s of spans) {
      if (!s.isCode || !s.fontSize || !/\S \S/.test(s.text.trim())) continue;
      const t = s.text.trim();
      const spaces = (t.match(/ /g) || []).length;
      if (s.x1 - s.x0 <= (t.length - spaces + PITCH_SLACK) * pitch * s.fontSize) s.text = s.text.replace(/(\S) (?=\S)/g, '$1');
    }
  }

  /**
   * Larson-style PDFs leave a gap inside one prose item ("in the  th subinterval") and draw the inline
   * variable ("i") as a separate item on top of it; split the host at the nearest space so the variable
   * lands where it is printed instead of after the whole item.
   */
  function splitHosts(spans) {
    const out = spans.slice();
    for (const s of spans) {
      if (s.tex || (s.text || '').trim().length > 4) continue;
      const host = out.find((h) => h !== s && h.text.length >= 8 && !h.tex && s.x0 > h.x0 + 1 && s.x1 < h.x1 - 1 &&
        Math.abs(h.baselineY - s.baselineY) < h.fontSize * 0.6);
      if (!host) continue;
      const at = ((s.x0 + s.x1) / 2 - host.x0) / (host.x1 - host.x0) * host.text.length;
      let cut = -1;
      for (let k = 0; k < host.text.length; k++) if (host.text[k] === ' ' && (cut < 0 || Math.abs(k - at) < Math.abs(cut - at))) cut = k;
      if (cut <= 0 || cut >= host.text.length - 1) continue;
      const w = (host.x1 - host.x0) / host.text.length;
      const left = { ...host, text: host.text.slice(0, cut), x1: Math.min(host.x0 + cut * w, s.x0 - 0.5) };
      const right = { ...host, text: host.text.slice(cut + 1), x0: Math.max(host.x0 + (cut + 1) * w, s.x1 + 0.5) };
      out.splice(out.indexOf(host), 1, left, right);
    }
    return out;
  }

  /**
   * line.segments: runs of one row separated by a horizontal gap wider than CELL_GAP x body size, i.e. the
   * cells of a table row ("T   F   T") or side-by-side items. Present only when a row has 2+ such runs.
   * [{ text, x0, x1, fontSize }] in reading order; table-grid.js aligns them into columns.
   */
  const CELL_GAP = 1.5;
  const CODE_HEAD_RE = /^(?:else\s+)?(?:if|for|while|switch)\s*\([^)]*\)(?:\s*(?:\{|\/\/.*))?$/;
  const CODE_EVIDENCE_RE = /[;{}]|\b(?:if|else|for|while|switch|return|class|public|private|static|void|int|double|boolean|String|final|new|import|and|or|not|nand|nor|xor|xnor)\b|\.\w+\s*\(/;
  const BARE_NUM_SAMPLE_RE = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?)*(?:\s*(?:<=|<-|->|=>)\s*[A-Za-z][A-Za-z\s]{2,})?$/;
  const SPACED_CHARS_RE = /^[A-Za-z](?:\s+[A-Za-z]){2,}$/;
  const STUB_ASSIGN_RE = /^[A-Za-z_]\w*\s*=$/;
  const FALSE_CODE_PROSE_RE = /^[A-Z][a-z]+\s+[a-z]{2,}\s+[a-z]{2,}/;

  function cellSegments(spans, bodySize) {
    const gap = Math.max(4, (bodySize || 10) * CELL_GAP);
    const segs = [];
    let lastTrail = false;
    for (const s of spans) {
      const raw = String(s.tex ? `$${s.tex}$` : s.text || '');
      const t = raw.trim();
      if (!t) continue;
      const hadLead = /^\s/.test(raw);
      const hadTrail = /\s$/.test(raw);
      const last = segs[segs.length - 1];
      // A bullet glyph set apart from its text is that item's marker, never a cell of its own
      const afterMarker = last && /^[•▪▸◦‣⁃∙◆◇➢➣➤✦✧❖■□●○]$/.test(last.text);
      const sizeSplit = last && Math.abs((s.fontSize || 0) - (last.fontSize || 0)) >= 4 &&
        s.x0 - last.x1 >= Math.max(8, Math.min(s.fontSize || 10, last.fontSize || 10) * 1.2);
      // Isolated single-letter schematic pin ("Q") adjacent to a truth-table bit ("0 X X") stays separate
      const gatePinSplit = last && /^[A-Z]'?$/.test(last.text) && /^(?:[01Xx](?:\s|$))/.test(t) &&
        s.x0 - last.x1 >= (bodySize || 10) * 1.05;
      if (last && !sizeSplit && !gatePinSplit && (s.x0 - last.x1 <= gap || afterMarker)) {
        const spGap = s.x0 - last.x1;
        const minFs = Math.min(s.fontSize || 10, last.fontSize || 10);
        const wordEdge = spGap > -1 && /[a-z.,;:!?]$/.test(last.text) && /^[A-Z][a-z]/.test(t);
        const needSpace = afterMarker || lastTrail || hadLead || wordEdge || (spGap > minFs * 0.1 && !/^[,.;:!?)\]]/.test(t));
        last.text = `${last.text}${needSpace ? ' ' : ''}${t}`;
        last.x1 = Math.max(last.x1, s.x1);
        last.fontSize = Math.max(last.fontSize, s.fontSize || 0);
        lastTrail = hadTrail;
      } else {
        segs.push({ text: t, x0: s.x0, x1: s.x1, fontSize: s.fontSize || 0 });
        lastTrail = hadTrail;
      }
    }
    return segs.length >= 2 ? segs : null;
  }

  /** Re-evaluates `isCode` on built lines to rescue mixed control headers and reject diagram/sample runs. */
  function refineCodeLines(lines) {
    const isCodeShape = (t) => !BARE_NUM_SAMPLE_RE.test(t) && !SPACED_CHARS_RE.test(t) && !STUB_ASSIGN_RE.test(t) &&
      !(FALSE_CODE_PROSE_RE.test(t) && !/[;{}]|\/\/|\b(?:if|else|for|while|switch|return)\s*\(/.test(t));
    for (const l of lines) {
      if (l.isCode && !isCodeShape(l.text)) {
        l.isCode = false;
        l.formattedText = l.text;
      }
    }
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.isCode) continue;
      const trimmed = String(l.text || '').trim();
      const fs = l.fontSize || 10;
      const prev = lines[i - 1];
      const next = lines[i + 1];
      const nearPrev = prev && prev.isCode && l.topY - prev.bottomY <= fs * 1.8 && l.topY - prev.bottomY >= -4;
      const nearNext = next && next.isCode && next.topY - l.bottomY <= fs * 1.8 && next.topY - l.bottomY >= -4;
      const stmtComment = l.__hasCodeSpan && !l.segments && /;\s*\/\//.test(trimmed) && isCodeShape(trimmed);
      const trailingComment = !l.segments && /^\/\/\s*\S/.test(trimmed) && nearPrev;
      const headLine = CODE_HEAD_RE.test(trimmed) && (nearPrev || nearNext || l.__hasCodeSpan);
      if (headLine || stmtComment || trailingComment) {
        l.isCode = true;
        l.formattedText = `\`${l.text.replace(/`/g, "'")}\``;
      }
    }
    // Reject contiguous `isCode` runs that contain zero code syntax (UML object boxes like Rectangle / height = 3030)
    let start = 0;
    while (start < lines.length) {
      if (!lines[start].isCode) { start++; continue; }
      let end = start + 1;
      while (end < lines.length && lines[end].isCode && lines[end].topY - lines[end - 1].bottomY <= (lines[end - 1].fontSize || 10) * 2) end++;
      const run = lines.slice(start, end);
      const hasRealSyntax = run.some((r) => CODE_EVIDENCE_RE.test(r.text));
      if (!hasRealSyntax) {
        for (const r of run) {
          r.isCode = false;
          r.formattedText = r.text;
        }
      }
      start = end;
    }
    for (const l of lines) delete l.__hasCodeSpan;
  }

  /** Groups one region's spans into baseline rows and formats each row as a line object. */
  function buildLines(spans, pageWidth, pageHeight) {
    // Row tolerance follows the smaller (body) size so a tall glyph never swallows the rows around it
    const tol = (a, b) => Math.min(Math.max(a, b), Math.min(a, b) * 1.6) * 0.4;
    spans.sort((a, b) => {
      const yDiff = a.baselineY - b.baselineY;
      return Math.abs(yDiff) > tol(a.fontSize, b.fontSize) ? yDiff : a.x0 - b.x0;
    });

    const lineGroups = [];
    for (const span of spans) {
      const lastGroup = lineGroups[lineGroups.length - 1];
      const yTolerance = lastGroup ? tol(lastGroup.bodySize, span.fontSize) : 0;
      if (lastGroup && Math.abs(span.baselineY - lastGroup.baselineY) <= yTolerance) {
        lastGroup.spans.push(span);
        lastGroup.maxFontSize = Math.max(lastGroup.maxFontSize, span.fontSize);
        if (span.fontSize > lastGroup.bodySize * 0.82) {
          lastGroup.bodySpans += 1;
          lastGroup.baselineY = (lastGroup.baselineY * (lastGroup.bodySpans - 1) + span.baselineY) / lastGroup.bodySpans;
          lastGroup.bodySize = Math.max(lastGroup.bodySize, Math.min(span.fontSize, lastGroup.bodySize * 1.6));
        }
      } else {
        lineGroups.push({ baselineY: span.baselineY, maxFontSize: span.fontSize, bodySize: span.fontSize, bodySpans: 1, spans: [span] });
      }
    }

    // Re-attach high raised script-only groups (e.g. "10^{-14}") to the immediately following baseline group when non-overlapping
    for (let i = lineGroups.length - 2; i >= 0; i--) {
      const g = lineGroups[i];
      const next = lineGroups[i + 1];
      if (g.spans.length !== 1 || g.maxFontSize > next.bodySize * 0.85) continue;
      const dy = next.baselineY - g.baselineY;
      if (dy <= 0 || dy > next.bodySize * 0.55) continue;
      const s = g.spans[0];
      const overlaps = next.spans.some((n) => Math.min(s.x1, n.x1) - Math.max(s.x0, n.x0) > 2);
      if (!overlaps) {
        next.spans.push(s);
        next.spans.sort((a, b) => a.x0 - b.x0);
        lineGroups.splice(i, 1);
      }
    }

    // Split left-margin small labels sharing a baseline with a wider body prose column (never multi-row table columns)
    const bodyCounts = new Map();
    for (const g of lineGroups) {
      const len = g.spans.reduce((n, s) => n + (s.text || '').trim().length, 0);
      const k = Math.round((g.bodySize || 10) * 2) / 2;
      bodyCounts.set(k, (bodyCounts.get(k) || 0) + len);
    }
    let pageBodySize = 10;
    let maxBodyChars = -1;
    for (const [k, n] of bodyCounts) if (n > maxBodyChars) [pageBodySize, maxBodyChars] = [k, n];
    const singleColProse = [];
    const pairedRows = [];
    for (const g of lineGroups) {
      if (pageHeight && g.baselineY < pageHeight * 0.07) continue;
      const sorted = g.spans.slice().sort((a, b) => a.x0 - b.x0);
      const cutIdx = sorted.findIndex((s, idx) => idx > 0 && s.x0 - sorted[idx - 1].x1 >= 24);
      if (cutIdx > 0) {
        pairedRows.push({ lx: sorted[0].x0, rx: sorted[cutIdx].x0, y: g.baselineY });
      } else {
        const words = sorted.map((s) => s.text || '').join(' ').trim().split(/\s+/).filter(Boolean).length;
        if (words >= 5) singleColProse.push(sorted[0].x0);
      }
    }
    const splitGroups = [];
    for (const g of lineGroups) {
      const sorted = g.spans.slice().sort((a, b) => a.x0 - b.x0);
      const cut = sorted.findIndex((s, idx) => idx > 0 && s.x0 - sorted[idx - 1].x1 >= 24);
      if (cut <= 0) { splitGroups.push(g); continue; }
      const left = sorted.slice(0, cut);
      const right = sorted.slice(cut);
      const lFs = Math.max(...left.map((s) => s.fontSize || 10));
      const rFs = Math.max(...right.map((s) => s.fontSize || 10));
      const lText = left.map((s) => s.text || '').join(' ').trim();
      const lWords = lText.split(/\s+/).filter(Boolean).length;
      const rWords = right.map((s) => s.text || '').join(' ').trim().split(/\s+/).filter(Boolean).length;
      const leftHasCodeOrMath = left.some((s) => s.isCode || s.isMath || s.tex) || /[=<>/+*;$]/.test(lText);
      const pairRowHits = pairedRows.filter((p) => Math.abs(p.y - g.baselineY) <= rFs * 6 &&
        Math.abs(p.lx - left[0].x0) <= 12 && Math.abs(p.rx - right[0].x0) <= 12).length;
      const colHits = singleColProse.filter((x) => Math.abs(x - right[0].x0) <= 12).length;
      if (!leftHasCodeOrMath && pairRowHits <= 1 && lFs <= rFs * 0.88 && Math.abs(rFs - pageBodySize) <= 1.2 &&
          lWords <= 5 && !/^\d+[.)]?$/.test(lText) && rWords >= 5 && colHits >= 3) {
        splitGroups.push({ baselineY: g.baselineY, maxFontSize: lFs, bodySize: lFs, bodySpans: left.length, spans: left });
        splitGroups.push({ baselineY: g.baselineY, maxFontSize: rFs, bodySize: rFs, bodySpans: right.length, spans: right });
      } else {
        splitGroups.push(g);
      }
    }

    const sf = need('spanFormat', './span-format.js');
    const lines = [];
    for (const group of splitGroups) {
      group.spans = splitHosts(group.spans);
      group.spans.sort((a, b) => a.x0 - b.x0);
      const { text: trimmed, formattedText, isBold, hasMath, isCode } = sf.formatLine(group.spans);
      if (!trimmed) continue;

      const hasBullet = BULLET_RE.test(trimmed);
      const x0 = group.spans[0].x0;
      const textX0 = group.spans.length > 1 && BULLET_RE.test(group.spans[0].text.trim() + ' ') ? group.spans[1].x0 : x0;
      const body = group.spans.filter((s) => s.fontSize > group.bodySize * 0.82);
      const segments = cellSegments(group.spans, group.bodySize);
      lines.push({
        ...(segments ? { segments } : {}),
        text: trimmed, formattedText, cleanText: trimmed.replace(BULLET_RE, '').trim(),
        x0, textX0, x1: Math.max(...group.spans.map((s) => s.x1)),
        topY: Math.min(...group.spans.map((s) => s.topY)),
        bottomY: Math.max(...group.spans.map((s) => s.bottomY)),
        // Body size, not max: a 28pt ∫ or a 6.5pt exponent must not change how the line is classified
        fontSize: body.length ? Math.max(...body.map((s) => s.fontSize)) : group.maxFontSize,
        isBold, hasBullet, hasMath: Boolean(hasMath), isCode: Boolean(isCode),
        __hasCodeSpan: group.spans.some((s) => s.isCode),
        wordCount: trimmed.split(/\s+/).length, pageWidth, pageHeight,
      });
    }
    refineCodeLines(lines);
    return lines;
  }

  PDFStudy.lineBuilder = { reconstructLines, buildLines, BULLET_RE };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.lineBuilder;
  }
})(typeof window !== 'undefined' ? window : globalThis);
