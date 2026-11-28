/**
 * Math Font Glyph Decoder (100% Offline, Non-AI)
 * PDF.js guesses Unicode for embedded math fonts that lack a ToUnicode map, and for Linotype
 * Mathematical Pi (Larson / Cengage), PostScript Symbol and TeX CM* fonts the guesses are often wrong
 * (Larson: prime shows as "≤", Δ as "⋅", π as "→", |x| as "∑x∑", Greek letters as control chars).
 * decodeChar() repairs one character from its font family plus, when known, its real glyph name.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const GREEK_UPPER = 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ';
  const GREEK_LOWER = 'αβγδεζηθικλμνξοπρστυφχψω';

  // Linotype Mathematical Pi glyph names ("H11032"); Greek runs alphabetically from H9001 / H9251.
  const PI_NAMES = {
    H11001: '+', H11002: '−', H11003: '×', H11004: '÷', H11005: '=', HS11005: '≠', H11006: '±', H11009: '∞',
    H11021: '<', H11022: '>', H11032: '′', H11033: '″', H11034: '°', H11080: '⋅', H11349: '≤', H11350: '≥',
    H11015: '/', H11341: '|', H11545: '+', H11546: '−', H11549: '=', H11557: '∞', H11625: '^',
    H20648: '‖', H20848: '∫', H20885: '∫', H20858: '∑', H20862: '/', H20864: '⟦', H20865: '⟧',
    H20849: '(', H20850: ')', H20898: '(', H20899: ')', H20851: '[', H20852: ']', H20900: '[', H20901: ']',
    H20871: '(', H20872: ')', H20877: '{', H20878: '}', H20902: '√', H20906: '√', H20903: ']',
    H17005: '△', H11028: '∠', H11938: 'ℝ', H5129: 'ℓ',
  };
  for (let i = 0; i < 24; i++) {
    PI_NAMES[`H${9001 + i}`] = GREEK_UPPER[i];
    PI_NAMES[`H${9251 + i}`] = GREEK_LOWER[i];
  }

  // Fallback when glyph names are unavailable: what PDF.js shows -> what Mathematical Pi draws
  const PI_FALLBACK = {
    One: { '≤': '′', '≥': '″', '≈': '°', '±': '⋅', '∞': '≤', '∘': '≥', '≠': '∞', '⋅': 'Δ', '←': 'α' },
    Three: { '∑': '|', '√': '/', '|': '√', '{': '(', '}': ')' },
    Four: { '∈': '+', '∉': '−', '⊂': '=' },
  };

  // Symbol-only "MATHPRO" subsets (no glyph names, no ToUnicode) draw the right arrow at code 0x53 ("S"):
  // "A S B" in a functional dependency is "A → B"; the narrow raised glyph at 0x23 ("#") is the AND dot of
  // "X ⋅ Y". Only codes seen standing for a symbol are listed. The glyph name, when present, is just the
  // standard-encoding name of that code ("numbersign"), so it confirms rather than contradicts the guess.
  // "c" between subscripted terms is the midline ellipsis of "X₁X₂ ⋯ Xₙ"; the inverted question and
  // exclamation marks are the logic AND and OR wedges ("the symbols ∧ and ∨").
  const MATHPRO_FALLBACK = { S: '→', '#': '⋅', c: '⋯', '¿': '∧', '¡': '∨' };
  const STANDARD_NAME = { S: 'S', '#': 'numbersign', c: 'c', '¿': 'questiondown', '¡': 'exclamdown' };

  // Wingdings (the original face, not Wingdings 2 / 3) arrows reach PDF.js as private-use U+F0xx and were
  // dropped, losing "cause → effect" flow arrows between words. Bullet glyphs stay dropped (layout finds bullets).
  const WINGDINGS_ARROWS = { 0xf0e0: '→', 0xf0e8: '→', 0xf0df: '←', 0xf0e7: '←', 0xf0e1: '↑', 0xf0e2: '↓', 0xf0f0: '⇒' };

  // Adobe Symbol / CMEX private-use pieces of tall delimiters and radicals
  const PUA = {
    0xf8e5: '', 0xf8e6: '', 0xf8e7: '', 0xf8eb: '(', 0xf8ec: '', 0xf8ed: '', 0xf8ee: '[', 0xf8ef: '', 0xf8f0: '',
    0xf8f1: '⎧', 0xf8f2: '⎨', 0xf8f3: '⎩', 0xf8f4: '⎪', 0xf8f5: '', 0xf8f6: ')', 0xf8f7: '', 0xf8f8: '', 0xf8f9: ']',
    0xf8fa: '', 0xf8fb: '', 0xf8fc: '⎫', 0xf8fd: '⎬', 0xf8fe: '⎭', 0xf8e8: '®', 0xf8e9: '©', 0xf8ea: '™',
  };

  // Standard / TeX glyph names PDF.js may leave unmapped in CM*, MT*, Euclid and Symbol subsets
  const NAMED = {
    minus: '−', plusminus: '±', multiply: '×', divide: '÷', periodcentered: '⋅', dotmath: '⋅', bullet: '•',
    lessequal: '≤', greaterequal: '≥', notequal: '≠', approxequal: '≈', equivalence: '≡', similar: '∼',
    arrowright: '→', arrowleft: '←', arrowdblright: '⇒', arrowdblleft: '⇐', arrowdblboth: '⇔', arrowboth: '↔',
    infinity: '∞', partialdiff: '∂', gradient: '∇', nabla: '∇', element: '∈', notelement: '∉', suchthat: '∋',
    propersubset: '⊂', reflexsubset: '⊆', propersuperset: '⊃', reflexsuperset: '⊇', union: '∪', intersection: '∩',
    universal: '∀', existential: '∃', emptyset: '∅', logicalnot: '¬', logicaland: '∧', logicalor: '∨',
    integral: '∫', integraltext: '∫', integraldisplay: '∫', summation: '∑', summationtext: '∑',
    summationdisplay: '∑', product: '∏', producttext: '∏', productdisplay: '∏', radical: '√', radicalbig: '√',
    radicalBig: '√', radicalbigg: '√', radicalBigg: '√', prime: '′', minute: '′', second: '″',
    angbracketleft: '⟨', angbracketright: '⟩', angleleft: '⟨', angleright: '⟩', floorleft: '⌊', floorright: '⌋',
    ceilingleft: '⌈', ceilingright: '⌉', bar: '|', bardbl: '‖', braceleft: '{', braceright: '}',
    parenleftbig: '(', parenrightbig: ')', parenleftBig: '(', parenrightBig: ')', parenleftbigg: '(',
    parenrightbigg: ')', bracketleftbig: '[', bracketrightbig: ']', braceleftbig: '{', bracerightbig: '}',
    braceleftBig: '{', bracerightBig: '}', braceleftbigg: '{', bracerightbigg: '}', bracelefttp: '{',
    therefore: '∴', aleph: 'ℵ', weierstrass: '℘', Rfractur: 'ℜ', Ifractur: 'ℑ', degree: '°', ellipsis: '…',
    circlemultiply: '⊗', circleplus: '⊕', perpendicular: '⊥', angle: '∠', mapsto: '↦', arrowup: '↑', arrowdown: '↓',
  };

  // STIX calligraphic capitals sit in the private-use area from U+E22D (A) to U+E246 (Z) and reach PDF.js
  // with a control-character code, so "𝒫(S)" (the power set) read "(S)". Mapped to the Unicode script
  // capitals; only the STIX calligraphy / script faces use these names.
  const SCRIPT_CAPITALS = '𝒜ℬ𝒞𝒟ℰℱ𝒢ℋℐ𝒥𝒦ℒℳ𝒩𝒪𝒫𝒬ℛ𝒮𝒯𝒰𝒱𝒲𝒳𝒴𝒵';
  const STIX_CALLIGRAPHY = {};
  [...SCRIPT_CAPITALS].forEach((ch, i) => { STIX_CALLIGRAPHY[`uni${(0xe22d + i).toString(16).toUpperCase()}`] = ch; });

  // Standard Adobe PostScript glyph names for custom-encoded text fonts missing ToUnicode
  const ADOBE_TEXT = {
    space: ' ', nbspace: ' ', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6',
    seven: '7', eight: '8', nine: '9', period: '.', comma: ',', colon: ':', semicolon: ';', hyphen: '-',
    endash: '–', emdash: '—', parenleft: '(', parenright: ')', bracketleft: '[', bracketright: ']',
    quotedblleft: '“', quotedblright: '”', quoteleft: '‘', quoteright: '’', quotesingle: "'", quotedbl: '"',
    slash: '/', backslash: '\\', question: '?', exclam: '!', plus: '+', equal: '=', less: '<', greater: '>',
    percent: '%', dollar: '$', ampersand: '&', asterisk: '*', at: '@', numbersign: '#', underscore: '_',
    asciicircum: '^', asciitilde: '~', grave: '`', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl',
    f_i: 'fi', f_l: 'fl', f_f: 'ff', f_f_i: 'ffi', f_f_l: 'ffl',
    eacute: 'é', egrave: 'è', ecircumflex: 'ê', edieresis: 'ë', aacute: 'á', agrave: 'à', acircumflex: 'â',
    adieresis: 'ä', atilde: 'ã', aring: 'å', oacute: 'ó', ograve: 'ò', ocircumflex: 'ô', odieresis: 'ö',
    otilde: 'õ', uacute: 'ú', ugrave: 'ù', ucircumflex: 'û', udieresis: 'ü', iacute: 'í', igrave: 'ì',
    icircumflex: 'î', idieresis: 'ï', ntilde: 'ñ', ccedilla: 'ç', germandbls: 'ß',
    Eacute: 'É', Egrave: 'È', Aacute: 'Á', Agrave: 'À', Adieresis: 'Ä', Oacute: 'Ó', Odieresis: 'Ö',
    Uacute: 'Ú', Udieresis: 'Ü', Ntilde: 'Ñ', Ccedilla: 'Ç',
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ',
    iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', rho: 'ρ',
    sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
    Alpha: 'Α', Beta: 'Β', Gamma: 'Γ', Delta: 'Δ', Epsilon: 'Ε', Zeta: 'Ζ', Eta: 'Η', Theta: 'Θ',
    Iota: 'Ι', Kappa: 'Κ', Lambda: 'Λ', Mu: 'Μ', Nu: 'Ν', Xi: 'Ξ', Omicron: 'Ο', Pi: 'Π', Rho: 'Ρ',
    Sigma: 'Σ', Tau: 'Τ', Upsilon: 'Υ', Phi: 'Φ', Chi: 'Χ', Psi: 'Ψ', Omega: 'Ω',
  };

  /** Resolves a standard Adobe glyph name ("A", "zero", "fi", "uni0041", "u00E9") to Unicode text, or null. */
  function glyphNameToText(glyph) {
    if (!glyph) return null;
    const raw = String(glyph).trim();
    if (!raw || raw === '.notdef') return null;
    // Strip PostScript variant suffix ("A.sc", "zero.oldstyle", "fi.alt")
    const g = raw.replace(/\.[A-Za-z0-9_]+$/, '');
    if (/^[A-Za-z]$/.test(g)) return g;
    if (ADOBE_TEXT[g] !== undefined) return ADOBE_TEXT[g];
    if (NAMED[g] !== undefined) return NAMED[g];
    const uni = g.match(/^(?:uni([0-9A-Fa-f]{4})|u([0-9A-Fa-f]{4,5}))$/);
    if (uni) {
      const cp = parseInt(uni[1] || uni[2], 16);
      if (cp >= 0x20 && cp <= 0x10ffff && !(cp >= 0x7f && cp <= 0x9f) && !(cp >= 0xd800 && cp <= 0xf8ff) && cp !== 0xfffd) {
        const s = String.fromCodePoint(cp);
        return LIGATURES[s] || s;
      }
    }
    return null;
  }

  const LIGATURES = { 'ﬀ': 'ff', 'ﬁ': 'fi', 'ﬂ': 'fl', 'ﬃ': 'ffi', 'ﬄ': 'ffl', 'ﬅ': 'st', 'ﬆ': 'st' };
  const MATH_FAMILY_RE = /mathematicalpi|symbol|^cm(?:sy|mi|ex|bsy|mib|r)|^ms(?:bm|am)|^mt(?:mi|sy|ex|extra)|euclid|stix|math/i;

  const DINGBAT_FAMILY_RE = /wingding|webding|dingbat|marlett|zapf|symbol|mtextra/i;

  /** "LNKEAO+MathematicalPi-One" -> { base: 'MathematicalPi-One', pi: 'One', isMath: true } */
  function familyInfo(realName) {
    const base = String(realName || '').replace(/^[A-Z]{6}\+/, '');
    const pi = /MathematicalPi(?:LTStd)?-?(One|Two|Three|Four|Five|Six)/i.exec(base);
    return {
      base,
      pi: pi ? pi[1][0].toUpperCase() + pi[1].slice(1).toLowerCase() : null,
      // STIXGeneral is the STIX text face (running prose), unlike STIXMath / STIXSizeOne
      isMath: MATH_FAMILY_RE.test(base) && !/^STIXGeneral/i.test(base),
      mathPro: /MATHPRO\d*$/i.test(base),
      calligraphy: /^STIX(?:Math)?(?:Calligraphy|Script)/i.test(base),
      wingdings: /^Wingdings(?:-Regular)?$/i.test(base),
      dingbat: DINGBAT_FAMILY_RE.test(base),
    };
  }

  /** Repairs one character. glyph: real glyph name when the loader could resolve it (else null). */
  function decodeChar(ch, fam, glyph, opts) {
    if (LIGATURES[ch]) return LIGATURES[ch];
    // MATHPRO subsets carry only a standard-encoding guess ("S"), never a real symbol name
    if (fam && fam.mathPro && MATHPRO_FALLBACK[ch] && (!glyph || glyph === ch || glyph === STANDARD_NAME[ch])) return MATHPRO_FALLBACK[ch];
    const forceGlyph = Boolean(opts && opts.forceGlyph);
    if (glyph) {
      const g = String(glyph);
      if (fam && fam.calligraphy && STIX_CALLIGRAPHY[g]) return STIX_CALLIGRAPHY[g];
      if (fam && fam.pi && PI_NAMES[g] !== undefined) return PI_NAMES[g];
      if (fam && fam.pi && /^HS?\d+$/.test(g)) return PI_NAMES[g.replace(/^HS/, 'H')] || (ch.charCodeAt(0) < 32 ? '' : ch);
      if (NAMED[g] !== undefined && (ch.charCodeAt(0) < 32 || /[\uE000-\uF8FF]/.test(ch) || fam.isMath || forceGlyph)) return NAMED[g];
      const cp0 = ch.charCodeAt(0);
      const isSymbolPua = cp0 >= 0xf020 && cp0 <= 0xf0ff;
      const badChar = cp0 < 32 || (cp0 >= 0x7f && cp0 <= 0x9f) || /[\uE000-\uF8FF\uFFFD]/.test(ch);
      // Never map dingbat/symbol fonts or Microsoft Symbol-encoded PUA (U+F020..U+F0FF bullets) to Latin letters
      const allowTextName = !(fam && (fam.dingbat || fam.isMath || fam.pi)) && (!isSymbolPua || forceGlyph);
      if (allowTextName && (badChar || forceGlyph)) {
        const resolved = glyphNameToText(g);
        if (resolved !== null) return resolved;
      }
    } else if (fam && fam.pi && PI_FALLBACK[fam.pi] && PI_FALLBACK[fam.pi][ch]) {
      return PI_FALLBACK[fam.pi][ch];
    }
    const cp = ch.codePointAt(0);
    if (fam && fam.wingdings && WINGDINGS_ARROWS[cp]) return WINGDINGS_ARROWS[cp];
    if (PUA[cp] !== undefined) return PUA[cp];
    if (cp >= 0xe000 && cp <= 0xf8ff) return '';
    if (cp < 32 || (cp >= 0x7f && cp <= 0x9f) || cp === 0xfffd) return ' ';
    return ch;
  }

  /** Decodes a whole PDF.js item string; glyphOf(ch, index) may return the glyph name for that char. */
  function decodeString(str, fam, glyphOf, opts) {
    let out = '';
    let i = 0;
    for (const ch of String(str || '')) {
      out += decodeChar(ch, fam || { isMath: false }, glyphOf ? glyphOf(ch, i) : null, opts);
      i++;
    }
    return out;
  }

  PDFStudy.mathGlyphs = { decodeChar, decodeString, familyInfo, glyphNameToText, PI_NAMES, NAMED, PUA, MATH_FAMILY_RE };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PDFStudy.mathGlyphs;
  }
})(typeof window !== 'undefined' ? window : globalThis);
