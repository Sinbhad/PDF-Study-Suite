/**
 * Boxed Theorem / Definition / Rule / Law / Corollary / Lemma / Algorithm / Formula / Summary / Guideline
 * block capture for text-cleaner.js.
 * Heading recognition lives in block-headings.js (re-exported here as matchHeading).
 *
 * CLIP / BBOX CONTRACT (block.clip, block.bbox, and card.clip):
 *   clip = bbox = { page, top, bottom, left?, right? }
 *   - page:   1-based PDF page number (first page of the block).
 *   - top / bottom / left / right: PDF.js viewport at scale 1.0 (PDF points, origin top-left).
 *   - formulas: array of inner TeX strings from display formula lines (`$$...$$`) inside the block.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const getHeadings = () =>
    PDFStudy.blockHeadings || (typeof require === 'function' ? require('./block-headings.js') : null);

  const BLOCK_END_RE = /^(?:EXAMPLE\s+\d+|Proof\b|REMARK\b|Solution\b|Exploration\b|NOTE\b|TECHNOLOGY\b|FOR\s+FURTHER\s+INFORMATION\b)/i;
  const LIST_LINE_RE = /^(?:\d{1,2}[.)]\s|\(?[a-h][.)]\s|[•▪◦‣∙✦✧➢\-–]\s)/;
  const getLines = () => PDFStudy.scopeLines || (typeof require === 'function' ? require('./scope-lines.js') : null);
  const DISPLAY_MATH_RE = /^\$\$([\s\S]+)\$\$$/;
  const NEEDS_BOX_OR_LIST_RE = /^(?:Guideline|Rule|Formula|Summary)$/;
  const MAX_BODY_LINES = 40;

  const getEnds = () => PDFStudy.blockLabels || (typeof require === 'function' ? require('./block-labels.js') : null);

  /** block.kind for the heading categories of block-headings.js. */
  function kindOfCategory(category) {
    if (category === 'Definition') return 'definition';
    if (category === 'Summary' || category === 'Guideline') return 'key-concept';
    return 'theorem'; // Theorem, Corollary, Lemma, Law, Rule, Formula, Algorithm: stated results
  }

  function matchHeading(plain, line, bodySize) {
    return getHeadings().matchHeading(plain, line, bodySize);
  }

  /** Recognizes unbolded feature-box titles (e.g. "Computing & Society 7.1 ...") set clearly above body size. */
  function matchFeatureLabel(line, bodySize) {
    if (!line || line.isMargin || line.isCode) return null;
    const lb = getEnds();
    if (!lb || !lb.parseLabel) return null;
    const plain = String(line.text || line.cleanText || '').replace(/\*\*/g, '').trim();
    const label = lb.parseLabel(plain);
    if (!label || label.kind !== 'sidebar') return null;
    if (!bodySize || !line.fontSize || line.fontSize < bodySize * 1.12) return null;
    if (label.rest && !/^[A-Z]/.test(label.rest)) return null;
    return label;
  }

  /** proseX0: smallest x0 of the last few ordinary text lines before the heading on this page (or null). */
  function start(heading, line, page, proseX0, pageTitle) {
    const title =
      heading.inlineBody && pageTitle && heading.title === heading.category && pageTitle.length <= 75
        ? `${heading.category} — ${pageTitle.replace(/\*\*/g, '').trim()}`
        : heading.title;
    const blk = {
      category: heading.category,
      kind: heading.kind || kindOfCategory(heading.category),
      labeled: Boolean(heading.labeled), // opened by a numbered label (block-labels.js): label-specific end rules
      title,
      inlineStatement: Boolean(heading.inlineBody),
      pageNumber: page.pageNumber,
      headLine: line,
      proseX0,
      boxLeft: null,
      boxed: false,
      bodyLines: heading.inlineBody ? [heading.inlineBody] : [],
      breaks: heading.inlineBody ? [false] : [], // breaks[i]: bodyLines[i] starts a new line (list item / paragraph)
      itemX0: null,
      formulas: [],
      listLines: 0,
      mathLines: heading.inlineBody && heading.inlineBody.includes('$') ? 1 : 0,
      startTop: line.topY,
      lastTop: line.topY,
      lastBottom: line.bottomY,
      lastCol: line.column,
      colTopY: null,
      lastPage: page.pageNumber,
      clip: Number.isFinite(line.topY)
        ? { page: page.pageNumber, top: line.topY, bottom: line.bottomY, left: line.x0, right: line.x1 }
        : null,
    };
    return blk;
  }

  /** True when `line` sits in an unrelated higher-Y column or margin icon strip on the block's opening page. */
  function isHigherRegionInterlude(block, line, page) {
    if (!block || block.kind !== 'sidebar' || page.pageNumber !== block.pageNumber) return false;
    if (!Number.isFinite(line.bottomY) || !Number.isFinite(block.startTop)) return false;
    if (line.column !== undefined && block.headLine && line.column !== block.headLine.column) {
      if (line.bottomY < block.startTop - 4) return true;
      if (line.x1 <= 135 && block.headLine.x0 >= 95 && line.bottomY < block.startTop + 20) return true;
    }
    return false;
  }

  /** Absorbs a wrapped 2nd bold heading line into `block.title` + `block.clip` when present. */
  function extendHeading(block, line, plain) {
    const merged = getHeadings().matchWrappedContinuation(block, block.headLine, line, plain);
    if (!merged) return false;
    block.title = merged;
    block.headLine = line;
    if (block.clip && Number.isFinite(line.bottomY)) {
      block.clip.bottom = Math.max(block.clip.bottom, line.bottomY);
      if (Number.isFinite(line.x0)) block.clip.left = Math.min(block.clip.left, line.x0);
      if (Number.isFinite(line.x1)) block.clip.right = Math.max(block.clip.right, line.x1);
      block.lastTop = line.topY;
      block.lastBottom = Math.max(block.lastBottom, line.bottomY);
    }
    return true;
  }

  /** True when `line` is no longer part of the block (call before add). */
  function ends(block, line, plain, page) {
    if (line.isMargin) return true;
    if (block.labeled) {
      // Multi-column boxed sidebars (e.g. Computing & Society across pages) advance from column top to column top
      if (block.kind === 'sidebar' && page.pageNumber === block.lastPage && block.lastCol !== undefined &&
        line.column !== undefined && line.column !== block.lastCol && !line.isBold &&
        (line.fontSize || 10) <= (block.firstBodySize || 10) + 0.6 && Number.isFinite(line.topY) &&
        Number.isFinite(block.colTopY) && Math.abs(line.topY - block.colTopY) <= (line.fontSize || 10) * 3) {
        block.lastTop = line.topY;
        block.lastBottom = line.bottomY;
        block.lastCol = line.column;
      }
      return getEnds().endsLabeled(block, line, plain, page);
    }
    if (BLOCK_END_RE.test(plain) || block.bodyLines.length >= MAX_BODY_LINES) return true;
    const samePage = page.pageNumber === block.pageNumber;
    if (!samePage && (block.boxed || block.inlineStatement)) return true;
    if (samePage && Number.isFinite(line.topY) && Number.isFinite(block.lastTop)) {
      if (line.topY < block.lastTop - 2) return true; // jumped up: another column or region
      const gapLimit = Math.max(30, 2.8 * (line.fontSize || 10));
      if (line.topY - block.lastBottom > gapLimit) return true;
      if (block.boxed && Number.isFinite(line.x0) && line.x0 < block.boxLeft - 4) return true;
    }
    // Slide bullet after an inline "✦ Lemma: ..." starts a new point unless indented continuation
    if (block.inlineStatement && line.hasBullet && /^[✦•▪➢]/.test(line.text || '')) return true;
    const head = block.headLine;
    if (line.isCode || line.hasMath) return false;
    // Allow internal subheadings inside Definition/Summary/Rule boxes (e.g. "Function Domain Range", "Continuity at a Point")
    if (block.boxed && Number.isFinite(line.x0) && line.x0 >= block.boxLeft - 2 && line.fontSize <= (head.fontSize || 10) + 0.5) {
      return false;
    }
    return Boolean(
      line.isBold &&
        /^\*\*[^*$]+\*\*$/.test(line.formattedText || '') &&
        line.fontSize >= (head.fontSize || 0) - 0.5 &&
        block.bodyLines.length > 0
    );
  }

  function add(block, line, formattedRaw, plain, page) {
    if (!block.bodyLines.length && Number.isFinite(line.x0)) {
      // Boxed when heading + first line sit right of the surrounding prose (Larson insets boxes ~13pt)
      block.boxLeft = Math.min(block.headLine.x0, line.x0);
      block.boxed = block.proseX0 !== null && block.boxLeft > block.proseX0 + 4;
    }
    const prevPage = block.lastPage;
    if (page.pageNumber === block.pageNumber && block.clip && Number.isFinite(line.bottomY)) {
      block.clip.bottom = Math.max(block.clip.bottom, line.bottomY);
      if (Number.isFinite(line.x0)) block.clip.left = Math.min(block.clip.left, line.x0);
      if (Number.isFinite(line.x1)) block.clip.right = Math.max(block.clip.right, line.x1);
      block.lastTop = line.topY;
      block.lastBottom = Math.max(block.lastBottom, line.bottomY);
      block.lastCol = line.column;
    } else if (block.labeled && Number.isFinite(line.topY)) {
      // A labelled example or sidebar continues on the next page: measure gaps from its rows there
      if (page.pageNumber !== prevPage || block.colTopY === null) block.colTopY = line.topY;
      block.lastTop = line.topY;
      block.lastBottom = line.bottomY;
      block.lastCol = line.column;
    }
    getEnds().noteAdded(block, line, plain, page);

    const fmt = String(formattedRaw || plain || '').trim();
    const sl = getLines();
    const items = sl ? sl.splitEnumerated(fmt) : [fmt];
    if (items.length > 1 || items[0] !== fmt) {
      // "$$1.\lim .. \quad 2.\lim ..$$": one enumerated item per body line
      for (const item of items) {
        const tex = item.replace(/^\S+\s+\$|\$$/g, '').trim();
        if (tex && !block.formulas.includes(tex)) block.formulas.push(tex);
        block.bodyLines.push(item);
        block.breaks.push(true);
      }
      block.listLines += items.length;
      block.mathLines += 1;
      block.itemX0 = Number.isFinite(line.x0) ? line.x0 : block.itemX0;
      return;
    }
    const disp = fmt.match(DISPLAY_MATH_RE);
    if (disp) {
      const tex = disp[1].trim();
      if (tex && !block.formulas.includes(tex)) block.formulas.push(tex);
      block.bodyLines.push(fmt);
      block.breaks.push(false);
      block.mathLines += 1;
      return;
    }

    const hasTeX = fmt.includes('$') || Boolean(line.hasMath);
    const tiny =
      !hasTeX &&
      !line.isCode &&
      line.fontSize &&
      block.headLine.fontSize &&
      line.fontSize < block.headLine.fontSize * (block.kind === 'sidebar' ? 0.58 : 0.75);

    if ((plain.length >= 3 || hasTeX || line.isCode) && !tiny) {
      const kept = fmt.replace(/\*\*/g, '').trim();
      const isItem = LIST_LINE_RE.test(plain);
      // New line for each list item, and for the paragraph that returns to the item margin after a list
      const backToMargin = block.itemX0 !== null && Number.isFinite(line.x0) && line.x0 <= block.itemX0 + 2;
      if (kept) {
        block.bodyLines.push(isItem ? kept.replace(/^(\d{1,2})[.)]\s+/, '$1. ').replace(/^\(?([a-h])[.)]\s+/, '($1) ').replace(/^[▪◦‣∙✦✧➢\-–]\s+/, '• ') : kept);
        block.breaks.push(isItem || backToMargin);
      }
      if (isItem && Number.isFinite(line.x0)) block.itemX0 = line.x0;
      else if (backToMargin) block.itemX0 = null;
      if (isItem) block.listLines += 1;
      if (hasTeX) block.mathLines += 1;
    }
  }

  const CURRENCY_PREFIX_RE = /^\$(\s*\d[\d,]*(?:\.\d+)?)(?=$|[\s,;:)!?.”’"'—–\-/+\]%]|[kKmMbB]\b|\.(?![A-Za-z0-9$]))/;

  function isLiteralCurrencyAt(s, i) {
    if (i > 0 && s[i - 1] === '\\') return false;
    if (!CURRENCY_PREFIX_RE.test(s.slice(i))) return false;
    const nextDollar = s.indexOf('$', i + 1);
    if (nextDollar === -1) return true;
    const inner = s.slice(i + 1, nextDollar);
    const afterNext = s[nextDollar + 1] || '';
    if (/^\s/.test(inner)) return true;
    if (/[\s+\-−×÷/=<>≤≥≠≈—–,(]$/.test(inner)) return true;
    if (/^[A-Za-z0-9\\]/.test(afterNext)) return true;
    return false;
  }

  /** True when `text` contains a real `$...$` / `$$...$$` math span (ignoring literal prose currency like `$12.80`). */
  function hasMathSpan(text) {
    const s = String(text || '');
    if (!s.includes('$')) return false;
    for (let i = 0; i < s.length;) {
      if (s[i] !== '$') { i += 1; continue; }
      if (i > 0 && s[i - 1] === '\\') { i += 1; continue; }
      if (s[i + 1] === '$') {
        const close = s.indexOf('$$', i + 2);
        if (close !== -1) return true;
        i += 2;
        continue;
      }
      if (isLiteralCurrencyAt(s, i)) { i += 1; continue; }
      const close = s.indexOf('$', i + 1);
      if (close !== -1) return true;
      i += 1;
    }
    return false;
  }

  /** Protects literal prose currency ($128, $12.80) while skipping real $...$ and $$...$$ math spans intact. */
  function unwrapProseSafe(text, proseMod) {
    const s = String(text || '');
    const prose = proseMod || PDFStudy.mathProse || (typeof require === 'function' ? require('./math-prose.js') : null);
    if (!prose || !s.includes('$')) return s;
    let marker = '\u0007CUR';
    while (s.includes(marker)) marker += '_';
    let masked = '';
    for (let i = 0; i < s.length;) {
      if (s[i] !== '$') {
        masked += s[i];
        i += 1;
        continue;
      }
      if (s[i + 1] === '$') {
        const close = s.indexOf('$$', i + 2);
        const end = close !== -1 ? close + 2 : i + 2;
        masked += s.slice(i, end);
        i = end;
        continue;
      }
      if (isLiteralCurrencyAt(s, i)) {
        masked += marker;
        i += 1;
        continue;
      }
      const close = s.indexOf('$', i + 1);
      if (close !== -1) {
        masked += s.slice(i, close + 1);
        i = close + 1;
      } else {
        masked += '$';
        i += 1;
      }
    }
    return prose.unwrapProse(masked).split(marker).join('$');
  }

  /** Builds the public block ({ category, title, body, formulas, pageNumber, clip?, bbox? }) or null. */
  function finalize(block, cleanText) {
    if (!block || !block.bodyLines.length) return null;
    const NL = String.fromCharCode(10);
    const sl = getLines();
    let joined = '';
    block.bodyLines.forEach((l, i) => {
      if (!i) { joined = l; return; }
      if (block.breaks[i]) { joined += NL + l; return; }
      const mended = sl && sl.joinHyphenated ? sl.joinHyphenated(joined, l) : null;
      joined = mended !== null ? mended : `${joined} ${l}`;
    });
    // Words the formula builder wrapped in math ("$Ais a$") leave it here as they do in the running text.
    const prose = (PDFStudy.mathProse || (typeof require === 'function' ? require('./math-prose.js') : null));
    const body = joined.split(NL)
      .map((l) => (cleanText ? cleanText(l) : l).replace(/\*\*/g, '').replace(/\s+/g, ' ').trim())
      .map((l) => unwrapProseSafe(l, prose))
      .filter(Boolean).join(NL);
    if (body.length < 18 && !block.formulas.length) return null;

    // Unboxed section titles ("The Product Rule", "Properties of Limits", "Basic Integration Rules")
    // sitting over ordinary prose must NEVER become didactic blocks; require inset box or formula/list table.
    if (NEEDS_BOX_OR_LIST_RE.test(block.category) && !block.boxed) {
      const isStructuredList = block.listLines >= 2 && (block.category !== 'Guideline' || !/^Properties\s+of\b/i.test(block.title) || block.mathLines >= 2);
      const isFormulaBox = (block.category === 'Formula' || block.category === 'Summary') && block.formulas.length >= 2;
      if (!isStructuredList && !isFormulaBox) return null;
    }

    const out = {
      category: block.category,
      kind: block.kind,
      id: block.id || null,
      title: block.title.replace(/\*\*/g, '').trim(),
      body,
      formulas: block.formulas.slice(),
      pageNumber: block.pageNumber,
    };
    if (block.clip && block.clip.bottom > block.clip.top) {
      const r = (v) => Math.round(v * 10) / 10;
      const c = block.clip;
      const box = { page: c.page, top: r(c.top), bottom: r(c.bottom) };
      if (Number.isFinite(c.left) && Number.isFinite(c.right) && c.right > c.left) {
        box.left = r(c.left);
        box.right = r(c.right);
      }
      out.clip = box;
      out.bbox = { ...box };
    } else {
      out.bbox = null;
    }
    return out;
  }

  PDFStudy.didacticBlocks = {
    matchHeading,
    matchFeatureLabel,
    isHigherRegionInterlude,
    extendHeading,
    start,
    ends,
    add,
    finalize,
    unwrapProseSafe,
    isLiteralCurrencyAt,
    hasMathSpan,
    MAX_BODY_LINES,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.didacticBlocks;
  }
})(typeof window !== 'undefined' ? window : globalThis);
