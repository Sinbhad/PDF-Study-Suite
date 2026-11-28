/**
 * Per-page Font Decoder: resolves each PDF.js text item's real font (name, glyph names, char codes) so
 * math-glyphs.js can repair characters PDF.js mis-decodes, and recovers math glyphs whose control-char
 * Unicode (\t, \v, \f, \r) causes PDF.js getTextContent() to drop them (e.g. Larson δ and ‖).
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const glyphs = () => PDFStudy.mathGlyphs || (typeof require === 'function' ? require('./math-glyphs.js') : null);

  const mul = (m, n) => [
    m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
  ];

  function fontObject(page, id) {
    try {
      if (page.commonObjs.has && !page.commonObjs.has(id)) return null;
      return page.commonObjs.get(id) || null;
    } catch (_err) {
      return null;
    }
  }

  /** Per-font queues of { unicode, code, name } in content-stream order, from the page's showText ops. */
  function glyphQueues(opList, OPS) {
    const queues = new Map();
    if (!opList || !OPS || !opList.fnArray) return queues;
    let font = null;
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const a = opList.argsArray[i];
      if (fn === OPS.setFont) font = a && a[0];
      else if ((fn === OPS.showText || fn === OPS.showSpacedText) && font && a && Array.isArray(a[0])) {
        if (!queues.has(font)) queues.set(font, { list: [], pos: 0 });
        const q = queues.get(font).list;
        for (const g of a[0]) {
          if (g && typeof g === 'object' && !g.isSpace && g.unicode && g.unicode !== ' ') {
            q.push({ unicode: g.unicode, code: g.originalCharCode, name: g.name || null });
          }
        }
      }
    }
    return queues;
  }

  /** Recovers dropped 0x09..0x0D math glyphs and splits items where PDF.js glued a smaller shifted subscript/superscript ("an", "Sn", "can"). */
  function refineItems(page, items, opList, OPS) {
    const recovered = [];
    const drawn = [];
    if (!page || !opList || !OPS || !opList.fnArray) return items || [];
    const G = glyphs();
    const stack = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    let tm = [1, 0, 0, 1, 0, 0];
    let tlm = [1, 0, 0, 1, 0, 0];
    let fontId = null;
    let fontSize = 10;
    let leading = 0;
    let charSpace = 0;
    let hScale = 1;
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      const a = opList.argsArray[i];
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.transform) ctm = mul(ctm, a);
      else if (fn === OPS.beginText) tm = tlm = [1, 0, 0, 1, 0, 0];
      else if (fn === OPS.setLeading) leading = a[0];
      else if (fn === OPS.setCharSpacing) charSpace = a[0];
      else if (fn === OPS.setHScale) hScale = a[0] / 100;
      else if (fn === OPS.setFont) [fontId, fontSize] = a;
      else if (fn === OPS.setTextMatrix) tm = tlm = a.slice();
      else if (fn === OPS.moveText) tm = tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]);
      else if (fn === OPS.setLeadingMoveText) {
        leading = -a[1];
        tm = tlm = mul(tlm, [1, 0, 0, 1, a[0], a[1]]);
      } else if (fn === OPS.nextLine) tm = tlm = mul(tlm, [1, 0, 0, 1, 0, -leading]);
      else if (fn === OPS.showText && fontId && Array.isArray(a[0])) {
        const f = fontObject(page, fontId);
        const fam = f ? G.familyInfo(f.name) : null;
        for (const g of a[0]) {
          if (typeof g === 'number') {
            tm = mul(tm, [1, 0, 0, 1, (-g / 1000) * fontSize * hScale, 0]);
            continue;
          }
          if (!g || typeof g !== 'object') continue;
          const m = mul(ctm, mul(tm, [fontSize * hScale, 0, 0, fontSize, 0, 0]));
          const gw = Math.abs(((g.width || 500) / 1000) * m[0]);
          const cp = g.unicode ? g.unicode.codePointAt(0) : -1;
          if (g.unicode && cp >= 32) drawn.push({ u: g.unicode, fontId, m, w: gw });
          else if (f && fam && (
            (((cp >= 9 && cp <= 13) || (fam.calligraphy && cp < 32)) && (fam.isMath || fam.pi)) ||
            (!fam.isMath && !fam.pi && !fam.wingdings && cp >= 9 && cp <= 13)
          )) {
            const gn = (f.differences && f.differences[g.originalCharCode]) ||
              (f.defaultEncoding && f.defaultEncoding[g.originalCharCode]) || g.name || null;
            if (gn && gn !== 'space' && gn !== '.notdef') {
              const ch = G.decodeChar(g.unicode || '\u0000', fam, gn);
              if (ch && ch.trim()) recovered.push({ str: ch, fontName: fontId, transform: m, width: gw, __recovered: true });
            }
          }
          tm = mul(tm, [1, 0, 0, 1, (((g.width || 0) / 1000) * fontSize + charSpace) * hScale, 0]);
        }
      }
    }
    if (!items) return recovered;
    const split = [];
    for (const it of items) {
      if (!it || typeof it.str !== 'string' || !/^[A-Za-z][A-Za-z0-9]{1,4}$/.test(it.str) || !it.transform) {
        split.push(it);
        continue;
      }
      const n = it.str.length;
      let hit = null;
      for (let k = 0; k + n <= drawn.length; k++) {
        const d0 = drawn[k];
        if (d0.fontId !== it.fontName || Math.abs(d0.m[4] - it.transform[4]) > 1.5 || Math.abs(d0.m[5] - it.transform[5]) > 1.5) continue;
        if (drawn.slice(k, k + n).map((d) => d.u).join('') === it.str) { hit = drawn.slice(k, k + n); break; }
      }
      const j = hit ? hit.findIndex((d, idx) => idx > 0 && Math.abs(d.m[3]) < Math.abs(hit[0].m[3]) * 0.82 &&
        Math.abs(d.m[5] - hit[0].m[5]) > Math.abs(hit[0].m[3]) * 0.1) : -1;
      if (j > 0) {
        split.push({ ...it, str: it.str.slice(0, j), transform: hit[0].m, width: Math.max(2, hit[j].m[4] - hit[0].m[4]) });
        split.push({ ...it, str: it.str.slice(j), transform: hit[j].m, width: hit.slice(j).reduce((s, d) => s + d.w, 0) });
      } else split.push(it);
    }
    return split.concat(recovered);
  }

  function recoverDroppedItems(page, opList, OPS) {
    return refineItems(page, null, opList, OPS);
  }

  const STOP_WORDS = new Set([
    'the', 'of', 'and', 'to', 'in', 'is', 'for', 'that', 'with', 'as', 'on', 'be', 'by', 'are', 'from', 'at', 'or',
    'an', 'this', 'which', 'not', 'can', 'have', 'has', 'it', 'we', 'will', 'all', 'one', 'each', 'when', 'if', 'may',
    'use', 'used', 'more', 'between', 'into', 'such', 'also', 'than', 'only', 'other', 'over', 'then', 'these', 'two',
    'been', 'were', 'was', 'their', 'they', 'but', 'what', 'how', 'any', 'our', 'out', 'up', 'no', 'so', 'do', 'about',
  ]);
  const CODE_FONT_RE = /courier|mono|consol|menlo|typewriter|^cmtt|^sfmono|inconsolata|sourcecode|lucidaconsole/i;
  const BAD_CHAR_RE = /[\u0000-\u001f\u007f-\u009f\uE000-\uF8FF\uFFFD]/g;
  const WEIRD_SYM_RE = /[!#$%&*+<=>?@^_`|~\\]/g;
  const COMMON_SHIFTS = [29, 30, 31, 32, -29, -30, -31, -32, -3, 3, -1, 1, 28, 33];

  /** Deterministic prose legibility score in [0, 1] plus stop-word and valid-word counts. */
  function textLegibility(text) {
    const s = String(text || '');
    const nonSpace = s.replace(/\s+/g, '');
    if (!nonSpace.length) return { score: 0, stops: 0, validWords: 0, totalWords: 0, nonSpace: 0 };
    const tokens = s.trim().split(/\s+/).filter(Boolean);
    let stops = 0;
    let validWords = 0;
    let wordTokens = 0;
    for (const tok of tokens) {
      const clean = tok.replace(/^[(\[{“‘"']+|[)\]}”’"'.,;:!?]+$/g, '');
      if (!clean) continue;
      if (/^\d+(?:[.,]\d+)*$/.test(clean)) { validWords += 1; wordTokens += 1; continue; }
      if (/^[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’-]*$/.test(clean)) {
        wordTokens += 1;
        const lo = clean.toLowerCase();
        if (STOP_WORDS.has(lo)) stops += 1;
        if (lo.length <= 2 || /[aeiouyà-öø-ÿ]/i.test(lo)) validWords += 1;
      } else if (clean.length >= 2) {
        wordTokens += 1;
      }
    }
    const letters = (nonSpace.match(/[A-Za-zÀ-ɏ]/g) || []).length;
    const bad = (nonSpace.match(BAD_CHAR_RE) || []).length;
    const weird = (nonSpace.match(WEIRD_SYM_RE) || []).length;
    const letterShare = letters / nonSpace.length;
    const validShare = wordTokens ? validWords / wordTokens : 0;
    const stopBoost = Math.min(0.3, stops * 0.08);
    const penalty = (bad * 1.5 + weird * 1.2) / nonSpace.length;
    const score = Math.max(0, Math.min(1, letterShare * 0.45 + validShare * 0.45 + stopBoost - penalty));
    return { score, stops, validWords, totalWords: wordTokens, nonSpace: nonSpace.length };
  }

  /** Applies a constant character-code offset to a string, preserving real spaces/newlines if already 0x20. */
  function applyShift(str, delta, keepSpace) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (keepSpace && c === 32) { out += ' '; continue; }
      const n = c + delta;
      if (n < 32 || n > 126) return null;
      out += String.fromCharCode(n);
    }
    return out;
  }

  /**
   * Recovers constant-offset CID-to-ASCII shifts (e.g. GID = ASCII - 29 or Caesar +3) on broken-ToUnicode
   * fonts. Returns { delta, keepSpace } only when raw text is unreadable and the shifted text is high-confidence prose.
   */
  function findAsciiShift(sample) {
    const raw = String(sample || '');
    const rawLeg = textLegibility(raw);
    if (rawLeg.nonSpace < 20 || rawLeg.score >= 0.35 || rawLeg.stops >= 2) return null;
    const freq = new Map();
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if (c < 128 && !/[A-Za-z0-9]/.test(raw[i])) freq.set(c, (freq.get(c) || 0) + 1);
    }
    const topCodes = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([c]) => c);
    const deltas = new Set(COMMON_SHIFTS);
    for (const c of topCodes) {
      const d = 32 - c;
      if (d !== 0 && Math.abs(d) <= 64) deltas.add(d);
    }
    let best = null;
    for (const delta of deltas) {
      if (delta === 0) continue;
      for (const keepSpace of [false, true]) {
        const shifted = applyShift(raw, delta, keepSpace);
        if (!shifted) continue;
        const leg = textLegibility(shifted);
        const strong = leg.score >= 0.72 && (leg.stops >= 2 || (leg.stops >= 1 && leg.validWords >= 4 && leg.validWords / Math.max(1, leg.totalWords) >= 0.8));
        if (strong && leg.score - rawLeg.score >= 0.4 && (!best || leg.score > best.score)) {
          best = { delta, keepSpace, score: leg.score };
        }
      }
    }
    return best ? { delta: best.delta, keepSpace: best.keepSpace } : null;
  }

  /**
   * True when a non-math, non-code font still yields unrecoverable encoding gibberish (PUA/control collapse,
   * symbol soup embedded in tokens, or vowel-less random consonant permutation) after recovery attempts.
   */
  function isUnrecoverableGibberish(rawSample, decodedSample, fam, isCode) {
    if (isCode || (fam && (fam.isMath || fam.pi || fam.wingdings || fam.dingbat || fam.calligraphy || fam.mathPro))) return false;
    const rawNonSpace = String(rawSample || '').replace(/\s+/g, '');
    const dec = String(decodedSample || '');
    const decNonSpace = dec.replace(/\s+/g, '');
    const leg = textLegibility(dec);
    // 1. Control/PUA/replacement collapse: raw font emitted mostly unmapped codes and decoding left < 2 real words
    if (rawNonSpace.length >= 20) {
      const rawBad = (rawNonSpace.match(BAD_CHAR_RE) || []).length;
      if (rawBad / rawNonSpace.length >= 0.45 && leg.validWords < 2) return true;
    }
    // 2. Symbol soup: dense non-math ASCII symbols embedded inside words with zero stop words
    if (decNonSpace.length >= 25 && leg.stops === 0) {
      const noCur = dec.replace(/\$\s*\d[\d,]*(?:\.\d+)?/g, ' 0 ');
      const ns = noCur.replace(/\s+/g, '');
      const weird = (ns.match(WEIRD_SYM_RE) || []).length;
      const toks = noCur.trim().split(/\s+/).filter(Boolean);
      const mangledToks = toks.filter((t) => /[A-Za-z][!#$%&*@^_`|~\\][A-Za-z]|[!#$%&*@^_`|~\\]{2,}/.test(t)).length;
      if ((weird / Math.max(1, ns.length) >= 0.35 || (toks.length >= 4 && mangledToks / toks.length >= 0.4)) &&
        leg.validWords / Math.max(1, leg.totalWords) < 0.25) {
        return true;
      }
    }
    // 3. Random-letter consonant permutation (pure ASCII letters, no non-ASCII script, zero stop words, almost no vowels)
    if (decNonSpace.length >= 40 && leg.stops === 0 && !/[^\x00-\x7F]/.test(dec)) {
      const words4 = (dec.match(/\b[A-Za-z]{4,}\b/g) || []);
      if (words4.length >= 8) {
        const badWords = words4.filter((w) => !/[aeiouy]/i.test(w) || /[bcdfghjklmnpqrstvwxz]{5,}/i.test(w)).length;
        const letters = (decNonSpace.match(/[A-Za-z]/g) || []).length;
        const vowels = (decNonSpace.match(/[aeiouy]/gi) || []).length;
        if (badWords / words4.length > 0.6 && letters > 0 && vowels / letters < 0.14) return true;
      }
    }
    return false;
  }

  /** Builds { name, fam, unrecoverable, decode(str) } for one font id. */
  function makeDecoder(id, fontObj, realName, queue, fontItems) {
    const G = glyphs();
    const fullName = realName || (fontObj && fontObj.name) || '';
    const fam = G.familyInfo(fullName);
    const isCode = CODE_FONT_RE.test(fam.base || fullName);
    const hasOpNames = Boolean(queue && queue.list.some((g) => g.name));
    const names = (fontObj && (fontObj.differences || fontObj.defaultEncoding)) || hasOpNames ? (fontObj || {}) : null;
    let inverse = null;
    const invert = () => {
      inverse = {};
      const map = fontObj && fontObj.toUnicode && (fontObj.toUnicode._map || fontObj.toUnicode.map);
      if (Array.isArray(map)) map.forEach((u, c) => { if (u !== undefined && !(u in inverse)) inverse[u] = c; });
      return inverse;
    };
    const glyphNameOf = (code, opName) => {
      if (opName && opName !== '.notdef') return opName;
      if (!names || code === undefined || code === null) return null;
      return (names.differences && names.differences[code]) || (names.defaultEncoding && names.defaultEncoding[code]) || null;
    };
    const lookupFrom = (q, ch) => {
      if (q) {
        for (let k = q.pos; k < Math.min(q.list.length, q.pos + 6); k++) {
          if (q.list[k].unicode === ch) {
            q.pos = k + 1;
            return glyphNameOf(q.list[k].code, q.list[k].name);
          }
        }
      }
      const cp = ch.codePointAt(0);
      const code = cp < 32 ? cp : (inverse || invert())[ch];
      return glyphNameOf(code, null);
    };

    const needsWork = fam.isMath || fam.pi;
    let forceGlyph = false;
    let shift = null;
    let unrecoverable = false;

    if (!needsWork && !fam.wingdings && !fam.dingbat && Array.isArray(fontItems) && fontItems.length) {
      const rawSample = fontItems.map((it) => String(it.str || '')).join(' ');
      const rawLeg = textLegibility(rawSample);
      const hasBad = BAD_CHAR_RE.test(rawSample);
      BAD_CHAR_RE.lastIndex = 0;

      // 1. Test glyph-name decoding ONLY when an explicit /Differences table exists and raw text is broken
      // (non-Symbol-PUA control/PUA/FFFD codes, or >=20 chars of unreadable text that /Differences turns into prose)
      const hasExplicitDiff = Boolean(fontObj && fontObj.differences);
      const nonBulletBad = /[\u0000-\u001f\u007f-\u009f\uE000-\uF01F\uF100-\uF8FF\uFFFD]/.test(rawSample);
      const unreadableLong = rawLeg.nonSpace >= 20 && rawLeg.score < 0.25 && rawLeg.stops === 0;
      if (hasExplicitDiff && (nonBulletBad || unreadableLong)) {
        const probeQ = queue ? { list: queue.list, pos: 0 } : null;
        const byGlyph = fontItems.map((it) =>
          G.decodeString(it.str, fam, (ch) => (ch === ' ' ? null : lookupFrom(probeQ, ch)), { forceGlyph: true })
        ).join(' ');
        const gLeg = textLegibility(byGlyph);
        if ((nonBulletBad && gLeg.validWords > rawLeg.validWords) ||
          (unreadableLong && gLeg.score >= 0.65 && gLeg.score >= rawLeg.score + 0.35)) {
          forceGlyph = true;
        }
      }

      // 2. Test constant-offset ASCII shift (e.g. +29 / +32 / -3) if still unreadable
      const midSample = forceGlyph
        ? (() => {
          const probeQ = queue ? { list: queue.list, pos: 0 } : null;
          return fontItems.map((it) => G.decodeString(it.str, fam, (ch) => (ch === ' ' ? null : lookupFrom(probeQ, ch)), { forceGlyph: true })).join(' ');
        })()
        : (hasBad
          ? (() => {
            const probeQ = queue ? { list: queue.list, pos: 0 } : null;
            return fontItems.map((it) => G.decodeString(it.str, fam, (ch) => (ch === ' ' || !names ? null : lookupFrom(probeQ, ch)))).join(' ');
          })()
          : rawSample);
      if (!forceGlyph) shift = findAsciiShift(rawSample);

      // 3. If still unreadable gibberish, quarantine this font so it triggers honest no-text instead of garbage quiz
      if (!shift) {
        unrecoverable = isUnrecoverableGibberish(rawSample, midSample, fam, isCode);
      }
    }

    return {
      name: fullName,
      fam,
      shift,
      unrecoverable,
      decode(str) {
        if (shift) {
          const shifted = applyShift(String(str || ''), shift.delta, shift.keepSpace);
          if (shifted !== null) return shifted;
        }
        if (!needsWork && !forceGlyph && !/[\u0000-\u001f\u007f-\u009f\uE000-\uF8FF\uFB00-\uFB06\uFFFD]/.test(str)) return str;
        return G.decodeString(str, fam, (ch) => (ch === ' ' || !names ? null : lookupFrom(queue, ch)), { forceGlyph });
      },
    };
  }

  function buildDecoders(page, items, fontNames, opList, OPS) {
    const out = new Map();
    const queues = glyphQueues(opList, OPS);
    const byFont = new Map();
    for (const it of items || []) {
      if (!it || !it.fontName || typeof it.str !== 'string') continue;
      if (!byFont.has(it.fontName)) byFont.set(it.fontName, []);
      byFont.get(it.fontName).push(it);
    }
    for (const [id, fontItems] of byFont.entries()) {
      const obj = page && page.commonObjs ? fontObject(page, id) : null;
      const real = (fontNames && fontNames.get(id)) || (obj && obj.name) || id;
      out.set(id, makeDecoder(id, obj, real, queues.get(id), fontItems));
    }
    return out;
  }

  function plainDecoder(realName) {
    return makeDecoder(null, null, realName, null, null);
  }

  PDFStudy.fontDecoder = {
    buildDecoders, plainDecoder, glyphQueues, recoverDroppedItems, refineItems,
    findAsciiShift, isUnrecoverableGibberish, textLegibility,
  };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.fontDecoder;
  }
})(typeof window !== 'undefined' ? window : globalThis);
