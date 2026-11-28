/**
 * Math-Safe Text Utilities (shared MATH CONTRACT with src/pdf and src/ui)
 * Inline math is `$...$`, display math is `$$...$$` (TeX inside), inline code is `...` in backticks.
 * NLP masks these spans as atomic tokens before sentence splitting / noise filtering, so formulas are
 * never split, stripped, blanked or mangled, then restores them verbatim.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const SPAN_RE = /```[\s\S]+?```|\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|`[^`\n]+`/g;
  const CURRENCY_PREFIX_RE = /^\$(\s*\d[\d,]*(?:\.\d+)?)(?=$|[\s,;:)!?.”’"'—–\-/+\]%]|[kKmMbB]\b|\.(?![A-Za-z0-9$]))/;
  const TOKEN = (i) => `\u27E6M${i}\u27E7`; // ⟦M0⟧: letters/digits only inside, never in PUA (cleanMarkdown strips PUA)
  const TOKEN_RE = /\u27E6M(\d+)\u27E7/g;

  function isEscaped(s, idx) {
    let n = 0;
    for (let k = idx - 1; k >= 0 && s[k] === '\\'; k--) n++;
    return n % 2 === 1;
  }

  function findClosingDollar(s, from) {
    for (let k = from; k < s.length; k++) {
      if (s[k] === '\n') return -1;
      if (s[k] === '$' && !isEscaped(s, k)) return k;
    }
    return -1;
  }

  function findClosingDoubleDollar(s, from) {
    for (let k = from; k < s.length - 1; k++) {
      if (s[k] === '$' && s[k + 1] === '$' && !isEscaped(s, k)) return k;
    }
    return -1;
  }

  /** True when `$` at `i` is literal prose currency (`$12.80`, `$100`, `$12.80–$15.00`), not a math delimiter. */
  function isLiteralCurrencyAt(s, i) {
    if (isEscaped(s, i)) return false;
    if (!CURRENCY_PREFIX_RE.test(s.slice(i))) return false;
    const nextDollar = findClosingDollar(s, i + 1);
    if (nextDollar === -1) return true;
    const inner = s.slice(i + 1, nextDollar);
    const afterNext = s[nextDollar + 1] || '';
    if (/^\s/.test(inner)) return true;
    if (/[\s+\-−×÷/=<>≤≥≠≈—–,(]$/.test(inner)) return true;
    if (/^[A-Za-z0-9\\]/.test(afterNext)) return true;
    return false;
  }

  function scanSpans(text, onSpan) {
    const s = String(text || '');
    let out = '';
    for (let i = 0; i < s.length;) {
      if (s[i] === '`' && s.startsWith('```', i)) {
        const close = s.indexOf('```', i + 3);
        if (close > i + 3) {
          out += onSpan(s.slice(i, close + 3), 'code');
          i = close + 3;
          continue;
        }
      }
      if (s[i] === '`') {
        const close = s.indexOf('`', i + 1);
        const nl = s.indexOf('\n', i + 1);
        if (close > i + 1 && (nl === -1 || close < nl)) {
          out += onSpan(s.slice(i, close + 1), 'icode');
          i = close + 1;
          continue;
        }
      }
      if (s[i] === '\\' && s[i + 1] === '$') {
        out += '\\$';
        i += 2;
        continue;
      }
      if (s[i] === '$' && s[i + 1] === '$') {
        const close = findClosingDoubleDollar(s, i + 2);
        if (close > i + 2) {
          out += onSpan(s.slice(i, close + 2), 'display');
          i = close + 2;
          continue;
        }
      }
      if (s[i] === '$' && !isLiteralCurrencyAt(s, i)) {
        const close = findClosingDollar(s, i + 1);
        if (close > i + 1) {
          out += onSpan(s.slice(i, close + 1), 'inline');
          i = close + 1;
          continue;
        }
      }
      out += s[i];
      i += 1;
    }
    return out;
  }

  /** Replace every math/code span with an atomic placeholder (ignoring literal currency and `\$`). */
  function mask(text) {
    const spans = [];
    const masked = scanSpans(text, (m) => {
      spans.push(m);
      return TOKEN(spans.length - 1);
    });
    return { text: masked, spans };
  }

  /** Return all real `$...$` / `$$...$$` math spans in `text` (excluding code and literal currency). */
  function mathSpans(text) {
    const out = [];
    scanSpans(text, (m, kind) => {
      if (kind === 'display' || kind === 'inline') out.push(m);
      return '';
    });
    return out;
  }

  function unmask(text, spans) {
    if (!spans || !spans.length) return text;
    return String(text || '').replace(TOKEN_RE, (m, i) => (spans[+i] !== undefined ? spans[+i] : m));
  }

  /** Abbreviations whose period never ends a sentence ("Fig. 2.1", "Thm. 3", "e.g. f(x)"). */
  const ABBREV_RE =
    /\b(Fig|Figs|Eq|Eqs|Eqn|Thm|Thms|Def|Defn|Prop|Cor|Lem|Ex|Exs|Sec|Secs|Ch|Chap|Dr|Prof|Mr|Mrs|Ms|St|vs|etc|al|cf|approx|resp|ca|No|Nos|Vol|pp|p|e\.g|i\.e|w\.r\.t|a\.k\.a)\./gi;

  /**
   * Protects math periods: decimals (3.14, .5), section refs (2.1.3), abbreviations, single-letter
   * initials inside formulas ("x. y" stays split only when followed by a capitalized word).
   * Returns { text, restore(s) }.
   */
  function protect(text) {
    const { text: masked, spans } = mask(text);
    const guarded = masked
      .replace(TOKEN_RE, (m, i) => (/(?<![.\\])[.!?]\$\$?$/.test(spans[+i] || '') ? `${m}\u2025` : m))
      .replace(ABBREV_RE, '$1\u2024')
      .replace(/(\d)\.(?=\d)/g, '$1\u2024')
      .replace(/(^|[\s(=+\-−])\.(?=\d)/g, '$1\u2024');
    const restore = (s) => unmask(String(s).replace(/\u2024/g, '.').replace(/\u2025/g, ''), spans);
    return { text: guarded, restore };
  }

  const MATH_SYMBOL_RE = /[=≤≥≠≈±∞∫∑∏√→⇒⇔∂∇∈∉⊂⊆∪∩∀∃′θπλσΣΔΘΩ^]|\\(?:frac|lim|int|sum|prod|sqrt|log|ln|sin|cos|tan|Theta|Omega|to|le|ge|infty)\b/;
  const COMPLEXITY_RE = /^\$?\s*(?:O|o|Θ|Ω|ω|\\Theta|\\Omega|\\omega|Big-O)\s*\(\s*[^)]*\)\s*\$?$/;

  /** True when the text contains any math span or math operator. */
  function hasMath(text) {
    const s = String(text || '');
    return mathSpans(s).length > 0 || MATH_SYMBOL_RE.test(s);
  }

  /** Strip the $ / code fences for plain-text analysis (letters ratio, keys) while keeping the TeX body. */
  function plain(text) {
    return scanSpans(text, (m, kind) => {
      if (kind === 'code') return ` ${m.slice(3, -3)} `;
      if (kind === 'icode') return ` ${m.slice(1, -1)} `;
      if (kind === 'display') return ` ${m.slice(2, -2)} `;
      return ` ${m.slice(1, -1)} `;
    })
      .replace(/\\\$/g, '$')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** True when an answer string is an expression / formula rather than prose. */
  function isFormula(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    if ((/^\$[\s\S]+\$$/.test(s) && mathSpans(s).length > 0) || COMPLEXITY_RE.test(s)) return true;
    const p = plain(s);
    const words = (p.match(/\b[A-Za-z]{4,}\b/g) || []).filter((w) => !/^(?:frac|sqrt|lim|int|sum|prod|log|sin|cos|tan|Theta|Omega|infty|cdot|times)$/.test(w));
    return MATH_SYMBOL_RE.test(p) && words.length <= 1;
  }

  function isComplexity(text) {
    return COMPLEXITY_RE.test(String(text || '').trim());
  }

  /** Normalized key for formula equality ("$O(n \\log n)$" == "O(n log n)"). */
  function formulaKey(text) {
    return plain(text).replace(/\\(?:left|right|,|;|!)/g, '').replace(/\\/g, '').replace(/[\s{}]/g, '').toLowerCase();
  }

  /** Wrap a bare TeX/Unicode expression in $...$ unless it already carries fences. */
  function fence(expr) {
    const s = String(expr || '').trim();
    if (!s || (/^\$[\s\S]*\$$/.test(s) && mathSpans(s).length > 0) || /^`[^`]*`$/.test(s)) return s;
    return `$${s}$`;
  }

  /** True when `$` / `$$` math fences are balanced (ignoring code spans, `\$`, and literal prose currency). */
  function hasBalancedDollars(text) {
    const s = String(text || '').replace(/```[\s\S]*?```|`[^`\n]*`/g, '');
    for (let i = 0; i < s.length;) {
      if (s[i] === '\\' && s[i + 1] === '$') { i += 2; continue; }
      if (s[i] !== '$') { i += 1; continue; }
      if (s[i + 1] === '$') {
        const close = findClosingDoubleDollar(s, i + 2);
        if (close === -1) return false;
        i = close + 2;
        continue;
      }
      if (isLiteralCurrencyAt(s, i)) { i += 1; continue; }
      const close = findClosingDollar(s, i + 1);
      if (close === -1) return false;
      i = close + 1;
    }
    return true;
  }

  /** True when $ fences, {} braces, and ()/[] interval brackets are balanced (half-open [a, b) allowed). */
  function isBalanced(text) {
    if (!hasBalancedDollars(text)) return false;
    const s = String(text || '').replace(/```[\s\S]*?```|`[^`\n]*`/g, '');
    let brace = 0;
    let group = 0; // ( or [ opens, ) or ] closes so half-open intervals [a, b) and (a, b] pass
    for (const ch of s) {
      if (ch === '{') brace++;
      else if (ch === '}') brace--;
      else if (ch === '(' || ch === '[') group++;
      else if (ch === ')' || ch === ']') group--;
      if (brace < 0 || group < 0) return false;
    }
    return brace === 0 && group === 0;
  }

  /** True when an option string carries math notation (used to keep option sets homogeneous). */
  function hasMathToken(text) {
    const s = String(text || '');
    if (mathSpans(s).length > 0) return true;
    const stripped = scanSpans(s, () => '').replace(/\\\$/g, '');
    let nonCurrency = '';
    for (let i = 0; i < stripped.length; i++) {
      if (stripped[i] === '$' && isLiteralCurrencyAt(stripped, i)) continue;
      nonCurrency += stripped[i];
    }
    return /\$|\\[a-zA-Z]+|[=^≤≥≠≈±∞∫∑∏√]|(?:O|Θ|Ω)\(/.test(nonCurrency);
  }

  /** Truncate text to ~maxLen at a sentence/word boundary without ever cutting inside $...$, $$...$$, or `...`. */
  function safeSlice(text, maxLen = 480) {
    const s = String(text || '').trim();
    if (s.length <= maxLen && isBalanced(s)) return s;
    const { text: masked, spans } = mask(s);
    let out = '', lastSent = '';
    for (const part of masked.split(/(\s+)/)) {
      const next = unmask(out + part, spans);
      if (out && next.length > maxLen) break;
      out += part;
      if (/(?:[.!?]|\u27E6M\d+\u27E7)$/.test(out.trim()) && next.length >= maxLen * 0.45) lastSent = out;
    }
    const chosen = lastSent || out;
    let res = unmask(chosen, spans);
    if (!hasBalancedDollars(res)) res = res.replace(/\$[^$]*$/, '');
    return res.replace(/[,;:\s]+$/, '').trim();
  }

  const api = {
    SPAN_RE, mask, unmask, mathSpans, isLiteralCurrencyAt, hasBalancedDollars,
    protect, hasMath, hasMathToken, plain, isFormula, isComplexity, formulaKey, fence, isBalanced, safeSlice,
  };
  PDFStudy.mathText = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
