/**
 * Math-aware line formatter: turns one baseline row of spans into
 *   { text, formattedText, isBold, hasMath, isCode }
 * text: plain Unicode (x^2, (a)/(b)); formattedText: prose with **bold** terms plus TeX math in `$...$`,
 * or a whole-line display formula as `$$...$$`.
 * Superscripts / subscripts come from font scale + baseline shift; 2D fractions, radicals, cases and
 * operator bounds arrive pre-built as synthetic spans ({ tex, plain }) from formula-builder.js.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const T = () => PDFStudy.mathTex || (typeof require === 'function' ? require('./math-tex.js') : null);
  // Where a formula inside a prose row starts and ends: math-runs.js
  const mathRuns = () => PDFStudy.mathRuns || (typeof require === 'function' ? require('./math-runs.js') : null);

  const STRONG_MATH_RE = /[=<>≤≥≠≈≡→⇒⇔∈∉⊂⊆∪∩∀∃∫∑∏√∞∂∇±×÷⋅′″α-ωΑ-Ω‖⌊⌋⌈⌉⟨⟩]/;
  const TALL_DELIM_RE = /^[|‖()[\]{}∫∑∏√⎧⎨⎩⎪⎫⎬⎭]+$/;
  const PROSE_WORD_RE = /[A-Za-z]{3,}/g;
  const SHORT_WORD_RE = /^(?:at|as|is|if|in|on|or|of|to|by|an|be)$/;
  const OPERATOR_END_RE = /[=<>≤≥≠≈+\-−×÷⋅·/^_]$/;
  const SENTENCE_GLUE_RE = /\b([a-z]{3,}[.!?])([A-Z][a-z]{2,})/g;
  const OPERATOR_START_RE = /^[=<>≤≥≠≈+\-−×÷⋅·/^_)\]]/;
  const SUB_DIGITS = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉' };
  // End-of-example / end-of-proof marks set larger and lower than the line: never its base size
  const END_MARK_RE = /^[◂◃◀∎□■▪]$/;

  /** Base font size of a span group: upper non-delimiter tier so multi-char exponents (x^{10}, 2^{k+1}) never outvote x. */
  function baseSize(spans) {
    const plain = spans.filter((s) => !s.tex && s.fontSize > 0);
    if (!plain.length) return Math.max(10, ...spans.map((s) => s.fontSize || 10));
    const nonDelim = plain.filter((s) => !TALL_DELIM_RE.test((s.text || '').trim()) && !END_MARK_RE.test((s.text || '').trim()));
    const pool = nonDelim.length ? nonDelim : plain;
    const top = Math.max(...pool.map((s) => s.fontSize));
    const counts = new Map();
    for (const s of pool) {
      if (s.fontSize < top * 0.84) continue;
      const k = Math.round(s.fontSize * 2) / 2;
      counts.set(k, (counts.get(k) || 0) + Math.max(1, (s.text || '').trim().length));
    }
    let best = top;
    let n = -1;
    for (const [k, c] of counts) if (c > n || (c === n && k > best)) [best, n] = [k, c];
    return best;
  }

  /** 'sup' | 'sub' | 'base' for each span relative to the row's base size and baseline. */
  function roles(spans) {
    const base = baseSize(spans);
    const regular = spans.filter((s) => (s.tex || s.fontSize > base * 0.82) && (!TALL_DELIM_RE.test((s.text || '').trim()) || s.fontSize <= base * 1.25));
    const ys = (regular.length ? regular : spans).map((s) => s.baselineY).sort((a, b) => a - b);
    const baseY = ys[Math.floor(ys.length / 2)];
    return spans.map((s) => {
      // A shrunken comma / period is an authoring slip, never a real sub- or superscript
      // A footnote mark set small and raised ("deer†") is a mark on the word, not an exponent
      if (s.tex || s.fontSize > base * 0.82 || /^[\s.,;:!?]+$/.test(s.text || '') || END_MARK_RE.test((s.text || '').trim()) ||
        /^[†‡§¶*]+$/.test((s.text || '').trim())) return 'base';
      if (s.baselineY < baseY - base * 0.12) return 'sup';
      if (s.baselineY > baseY + base * 0.08) return 'sub';
      return 'base';
    });
  }

  /** Splits trailing base tokens ("... in 10" + "-11", ", a" + "2") so scripts attach to their base. */
  function detachScriptBases(spans) {
    const role = roles(spans);
    const out = [];
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      const next = spans[i + 1];
      if (!s.tex && role[i] === 'base' && next && role[i + 1] !== 'base' && next.x0 - s.x1 < s.fontSize * 0.4) {
        const m = (s.text || '').match(/^(.+?[\s,;:(=<>+\-−])([A-Za-z0-9]+)\s*$/);
        if (m) {
          const ratio = m[1].length / s.text.length;
          const midX = s.x0 + (s.x1 - s.x0) * ratio;
          out.push({ ...s, text: m[1], x1: midX });
          out.push({ ...s, text: m[2], x0: midX, __scriptBase: true });
          continue;
        }
      }
      out.push(s);
    }
    return out;
  }

  /** Splits outer opening/closing quotation marks (never primes) into plain prose spans before math grouping. */
  function detachOuterQuotes(spans) {
    const out = [];
    for (const s of spans) {
      if (!s || s.tex || !s.text) { out.push(s); continue; }
      const raw = String(s.text);
      const leadM = raw.match(/^([“‘"]+)(.*)$/);
      const bodyStr = leadM ? leadM[2] : raw;
      const trailM = bodyStr.match(/^(.*?)([.,;:!?]*[”’"]+[.,;:!?]*)$/);
      const core = trailM ? trailM[1] : bodyStr;
      if (!leadM && !trailM) { out.push(s); continue; }
      const total = Math.max(1, raw.length);
      const w = Math.max(0, (s.x1 || 0) - (s.x0 || 0));
      let curX = s.x0 || 0;
      if (leadM && leadM[1]) {
        const lw = w * (leadM[1].length / total);
        out.push({ ...s, text: leadM[1], plain: leadM[1], x0: curX, x1: curX + lw, isItalic: false, isMath: false, __quote: true });
        curX += lw;
      }
      if (core) {
        const cw = w * (core.length / total);
        out.push({ ...s, text: core, ...(s.plain ? { plain: core } : {}), x0: curX, x1: curX + cw });
        curX += cw;
      }
      if (trailM && trailM[2]) {
        const tw = w * (trailM[2].length / total);
        out.push({ ...s, text: trailM[2], plain: trailM[2], x0: curX, x1: curX + tw, isItalic: false, isMath: false, __quote: true });
      }
    }
    return out;
  }

  const CURRENCY_TOKEN_RE = /^[(\[{“‘"+\-−~]*(?:[A-Z]{1,3})?\$\s*\d[\d,]*(?:\.\d+)?(?:[kKmMbB%]|[)\]}”’".,;:!?/—–\-]|\s*[–—\-]\s*(?:[A-Z]{1,3})?\$\s*\d[\d,]*(?:\.\d+)?(?:[kKmMbB%]|[)\]}”’".,;:!?])?)*$/;
  const CURRENCY_PREFIX_SPAN_RE = /(?:^|[\s(\[{“‘"+\-−~]|[A-Z]{1,3})\$$/;

  function isProse(s) {
    if (s.tex || s.__scriptBase || s.__operand) return false;
    if (s.__quote) return true;
    const text = (s.text || '').trim();
    if (/^\$\s*\d/.test(text) || CURRENCY_TOKEN_RE.test(text)) return true;
    // An operator set in the program font ("==" in "the == operator") is code in a sentence, not a formula
    if (s.isCode && !s.isMath) return true;
    const isFn = (w) => T().FUNC_RE.test(w);
    if (s.isItalic || s.isMath) {
      const real = (text.match(PROSE_WORD_RE) || []).filter((w) => !isFn(w) && !(s.isMath && w.length <= 3));
      // An italic phrase of short words ("it is in 2NF") is emphasis in a sentence, not a product of variables
      const phrase = !s.isMath && (text.match(/(?:^|\s)[A-Za-z]{2,}(?=[\s,.;:]|$)/g) || []).length >= 2 && !STRONG_MATH_RE.test(text);
      return (real.length > 0 || phrase) && !/^[A-Za-z]{1,2}[.,;:)]?$/.test(text);
    }
    const words = text.match(/[A-Za-z]+/g) || [];
    return words.some((w) => !isFn(w) && !/^(?:d[a-z]|[A-Za-z])$/.test(w)) || /^(?:a|A|I)$/.test(text);
  }

  /**
   * A two-letter italic word set apart by word spaces from non-operator neighbours ("f(x) at x = c",
   * "0, if x is rational") is prose between two formulas, not the product of two variables.
   */
  function isShortProseWord(spans, i) {
    const s = spans[i];
    if (s.tex || !SHORT_WORD_RE.test((s.text || '').trim())) return false;
    const prev = spans[i - 1];
    const next = spans[i + 1];
    const apart = (a, b) => b.x0 - a.x1 >= s.fontSize * 0.2;
    const okPrev = !prev || (apart(prev, s) && !OPERATOR_END_RE.test((prev.text || '').trim()));
    const okNext = !next || (apart(s, next) && !OPERATOR_START_RE.test((next.text || '').trim()));
    return Boolean(prev || next) && okPrev && okNext;
  }

  /**
   * A letter that is the start of the next word ("D" + "ipylidium" drawn as two items) or an abbreviated
   * genus before its species ("E." + "granulosus"): part of the prose, not a variable.
   */
  function wordPiece(spans, i) {
    const s = spans[i];
    const next = spans[i + 1];
    const t = (s.text || '').trim();
    if (!next || next.tex || s.tex || s.__operand) return false;
    const n = (next.text || '').trim();
    if (/^[A-Za-z]$/.test(t)) return next.x0 - s.x1 < s.fontSize * 0.15 && /^[a-z]{2,}/.test(n);
    return /^[A-Z]\.$/.test(t) && s.isItalic && next.isItalic && /^[a-z]{3,}\b/.test(n) && next.x0 - s.x1 < s.fontSize * 0.6;
  }

  /** Builds TeX for a group of spans (a math run, a numerator, a bound). */
  function spansToTex(spans) {
    const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
    const role = roles(sorted);
    const tokens = [];
    let script = null;
    const flush = () => {
      if (!script) return;
      tokens.push(`${tokens.length ? '' : '{}'}${script.role === 'sup' ? '^' : '_'}{${T().join(script.parts)}}`);
      script = null;
    };
    sorted.forEach((s, i) => {
      const word = role[i] === 'base' && isShortProseWord(sorted, i);
      const tex = word ? `\\text{${s.text.trim()}}\\,` : s.tex || T().texOf(s.text, { italic: s.isItalic });
      if (role[i] === 'base') {
        flush();
        const prev = sorted[i - 1];
        const gap = prev ? s.x0 - prev.x1 : 0;
        // Table cells of numbers ("1.99499   1.99950") must not run together into one long number
        const cells = prev && /\d$/.test((prev.text || '').trim()) && /^[-−]?\d/.test((s.text || '').trim()) && gap > s.fontSize * 0.45;
        if (prev && tokens.length && (gap > s.fontSize * 1.5 || cells)) tokens.push('\\quad');
        else if (prev && tokens.length && /^\\text\{/.test(tex) && gap >= s.fontSize * 0.2) tokens.push('\\,');
        tokens.push(tex);
      } else if (/^[).,:;]+$/.test(tex) && (!script || !script.parts.some((p) => p.includes('(')))) {
        flush();
        tokens.push(tex);
      } else {
        if (script && script.role !== role[i]) flush();
        if (!script) script = { role: role[i], parts: [] };
        script.parts.push(tex);
      }
    });
    flush();
    return T().join(tokens).replace(/\s*([_^])\{/g, '$1{');
  }

  function spansToPlain(spans) {
    const sorted = [...spans].sort((a, b) => a.x0 - b.x0);
    const role = roles(sorted);
    return sorted
      .map((s, i) => {
        const t = (s.plain || s.text || '').trim();
        // Plain text a student reads as typed: "C₆" (a numeric subscript after a letter), "5th"; other scripts
        // keep the ^( ) / _( ) notation
        const prevText = i ? String(sorted[i - 1].plain || sorted[i - 1].text || '') : '';
        if (role[i] === 'sup' && /^(?:st|nd|rd|th)$/.test(t) && /\d$/.test(prevText)) return t;
        if (role[i] === 'sub' && /^\d{1,3}$/.test(t) && /[A-Za-z]$/.test(prevText)) return [...t].map((c) => SUB_DIGITS[c] || c).join('');
        if (role[i] === 'sup') return t.length > 1 ? `^(${t})` : `^${t}`;
        if (role[i] === 'sub') return t.length > 1 ? `_(${t})` : `_${t}`;
        return (i && sorted[i - 1].x1 < s.x0 - s.fontSize * 0.15 ? ' ' : '') + t;
      })
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function runIsMath(run, runRoles) {
    return run.some((s, i) => s.tex || runRoles[i] !== 'base' || STRONG_MATH_RE.test(s.text) ||
      (s.isItalic && /[A-Za-z]/.test(s.text)) || (s.isMath && /[+\-−/|]/.test(s.text)) ||
      /^[A-Za-z]\s*\([A-Za-z0-9,\s+\-]+\)$/.test((s.text || '').trim()));
  }

  function wrapBold(raw) {
    const m = raw.match(/^(\s*[("'“]*)(.*?)([)"'”.,;:!?]*\s*)$/);
    if (!m) return raw;
    const core = m[2].trim();
    return /[A-Za-z]{2}/.test(core) ? `${m[1]}**${core}**${m[3]}` : raw;
  }

  function formatLine(rawSpans) {
    const sf = PDFStudy.spanFormat;
    if (sf && sf.isCodeLine && sf.isCodeLine(rawSpans)) {
      const text = rawSpans.map((s, i) => (i && s.x0 - rawSpans[i - 1].x1 > s.fontSize * 0.1 ? ' ' : '') + s.text).join('').replace(/\s+/g, ' ').trim();
      return { text, formattedText: text ? `\`${text.replace(/`/g, "'")}\`` : '', isBold: false, hasMath: false, isCode: true };
    }
    const MR = mathRuns();
    const qSplit = detachOuterQuotes(rawSpans);
    const spans = detachScriptBases(MR ? MR.splitOperands(qSplit) : qSplit);
    const role = roles(spans);
    const isCurrency = (idx) => {
      const cur = (spans[idx].text || '').trim();
      if (/^\$\s*\d/.test(cur) || CURRENCY_TOKEN_RE.test(cur)) return true;
      const fs = spans[idx].fontSize || 10;
      if (CURRENCY_PREFIX_SPAN_RE.test(cur) && spans[idx + 1] && /^\d/.test((spans[idx + 1].text || '').trim()) &&
        spans[idx + 1].x0 - spans[idx].x1 < fs * 0.65) return true;
      if (idx > 0 && /^\d[\d,]*(?:\.\d+)?(?:[kKmMbB%]|[)\]}”’".,;:!?/—–\-])*$/.test(cur) &&
        CURRENCY_PREFIX_SPAN_RE.test((spans[idx - 1].text || '').trim()) &&
        spans[idx].x0 - spans[idx - 1].x1 < fs * 0.65) return true;
      return false;
    };
    let pieces = [];
    spans.forEach((s, i) => {
      const scripted = role[i + 1] && role[i + 1] !== 'base' && spans[i + 1].x0 - s.x1 < s.fontSize * 0.4 &&
        (s.__scriptBase || /^[A-Za-z0-9()]+$/.test((s.text || '').trim()));
      const prose = !s.tex && role[i] === 'base' && !scripted &&
        (isProse(s) || isCurrency(i) || isShortProseWord(spans, i) || wordPiece(spans, i));
      const last = pieces[pieces.length - 1];
      if (!prose && last && last.math) {
        last.spans.push(s);
        last.roles.push(role[i]);
      } else pieces.push({ math: !prose, spans: [s], roles: [role[i]] });
    });
    if (MR) {
      for (let pass = 0; pass < 4; pass++) {
        const prevSig = pieces.map((p) => `${p.math ? 'M' : 'P'}:${p.spans.length}`).join('|');
        pieces = MR.balance(pieces);
        const nextSig = pieces.map((p) => `${p.math ? 'M' : 'P'}:${p.spans.length}`).join('|');
        if (nextSig === prevSig) break;
      }
    }
    const out = [];
    for (const p of pieces) {
      const opText = p.math && MR ? MR.operatorOnly(p.spans) : null;
      // A lone operator between words ("**SKU** → **Price**", "the == operator") reads as text
      const lone = opText && pieces.length > 1;
      if (p.math && !lone && runIsMath(p.spans, p.roles)) {
        const rawOuter = MR ? MR.outerPunct(spansToTex(p.spans)) : { tex: spansToTex(p.spans), tail: '' };
        let tex = rawOuter.tex;
        let lead = '';
        let tail = rawOuter.tail || '';
        const lq = tex.match(/^([“‘"]+)(.*)$/);
        if (lq) { lead = lq[1]; tex = lq[2]; }
        const tq = tex.match(/^(.*?)([.,;:!?]*[”’"]+[.,;:!?]*)$/);
        if (tq) { tex = tq[1]; tail = `${tq[2]}${tail}`; }
        if (tex.trim()) {
          out.push({ first: p.spans[0], last: p.spans[p.spans.length - 1], text: spansToPlain(p.spans), fmt: `${lead}$${tex}$${tail}`, bold: false, math: true });
        } else {
          out.push({ first: p.spans[0], last: p.spans[p.spans.length - 1], text: spansToPlain(p.spans), fmt: `${lead}${tail}` || null, bold: false, math: false });
        }
      } else if (lone) {
        out.push({ first: p.spans[0], last: p.spans[p.spans.length - 1], text: opText, fmt: null, bold: false, math: false });
      } else {
        for (const s of p.spans) {
          const text = String(s.plain || s.text).replace(SENTENCE_GLUE_RE, '$1 $2'); // "strokes.This": the PDF dropped the space
          out.push({ first: s, last: s, text, fmt: null, bold: Boolean(s.isBold), math: false });
        }
      }
    }
    let fullText = '';
    let fmtText = '';
    const runs = [];
    out.forEach((o, i) => {
      const prev = out[i - 1];
      const gap = prev ? o.first.x0 - prev.last.x1 : 0;
      // Two text items that touch but read "the|Tangent" or "strokes.|This" are two words: the space was kerned away
      const wordEdge = prev && !prev.math && !o.math && gap > -1 && /[a-z.,;:!?]$/.test(prev.text) && /^[A-Z][a-z]/.test(o.text);
      const sp = prev && (gap > o.first.fontSize * 0.1 || wordEdge) && !fullText.endsWith(' ') && !/^\s/.test(o.text) ? ' ' : '';
      fullText += sp + o.text;
      const piece = { text: sp + (o.fmt || o.text), bold: o.bold && !o.math, math: o.math };
      const last = runs[runs.length - 1];
      if (last && !last.math && !piece.math && last.bold === piece.bold) last.text += piece.text;
      else runs.push(piece);
      fmtText += piece.text;
    });
    const trimmed = fullText.replace(/\s+/g, ' ').trim();
    const charCount = spans.reduce((acc, s) => acc + (s.text || '').trim().length, 0);
    const boldChars = spans.reduce((acc, s) => acc + (s.isBold ? (s.text || '').trim().length : 0), 0);
    const heavyChars = spans.reduce((acc, s) => acc + (s.isBold || s.isLarge ? (s.text || '').trim().length : 0), 0);
    const isBold = charCount > 0 && heavyChars >= charCount * 0.5;
    const hasMath = out.some((o) => o.math);

    let formattedText = fmtText.replace(/\s+/g, ' ').trim();
    if (!hasMath && trimmed.length <= 85 && boldChars >= charCount * 0.85 && charCount > 0) {
      formattedText = `**${trimmed}**`;
    } else if (out.some((o) => o.bold)) {
      formattedText = runs.map((r) => (r.bold && r.text.trim().length <= 60 ? wrapBold(r.text) : r.text)).join('').replace(/\s+/g, ' ').trim();
    }
    if (hasMath && out.every((o) => o.math || /^[\s.,;:()]*$/.test(o.text)) && out.filter((o) => o.math).length === 1) {
      const m = formattedText.match(/^([^$]*)\$([^$]+)\$([^$]*)$/);
      if (m && /[=<>≤≥≠≈→]|\\(?:frac|int|sum|lim|le|ge|ne|to|approx|begin\{cases\})/.test(m[2])) {
        formattedText = `$$${(m[1] + m[2] + m[3]).replace(/\s+/g, ' ').trim()}$$`;
      }
    }
    return { text: trimmed, formattedText, isBold, hasMath };
  }

  PDFStudy.mathLine = { formatLine, spansToTex, spansToPlain, roles, baseSize, wrapBold, isProse };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.mathLine;
  }
})(typeof window !== 'undefined' ? window : globalThis);
