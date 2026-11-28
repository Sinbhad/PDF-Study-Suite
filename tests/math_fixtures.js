/**
 * Math Extraction Fixtures (node tests/math_fixtures.js, or tests/quality.html): glyph repair for
 * Mathematical Pi / Symbol / PUA fonts, super/subscripts, rule-based stacked fractions, lim / ∑ / ∫ bounds,
 * radicals and code rows, all emitted as `$...$` / `$$...$$` TeX per the TeX math contract.
 */
(function (root) {
  const IS_NODE = typeof module !== 'undefined' && module.exports && typeof require === 'function';
  const W = 612;
  const H = 792;
  const FONTS = new Map([
    ['r', 'AAAAAA+Times-Roman'], ['i', 'AAAAAA+Times-Italic'], ['p1', 'AAAAAA+MathematicalPi-One'],
    ['p3', 'AAAAAA+MathematicalPi-Three'], ['c', 'AAAAAA+Courier'], ['s', 'AAAAAA+Symbol'],
  ]);

  function load() {
    if (IS_NODE) {
      ['math-glyphs', 'math-tex', 'font-decoder', 'page-rules', 'math-line', 'formula-builder', 'span-format',
        'column-layout', 'line-builder', 'pdf-loader'].forEach((m) => require(`../src/pdf/${m}.js`));
    }
    return root.PDFStudy;
  }

  /** Item at viewport x / baseline y; width defaults to 0.5em per char. */
  function it(str, x, y, f = 'r', size = 10, width) {
    return { str, fontName: f, transform: [size, 0, 0, size, x, H - y], width: width || str.length * size * 0.5 };
  }

  const lines = (S, items, rules = []) => S.pdfLoader.reconstructLines(items, {}, W, H, { fontNames: FONTS, rules });
  const fmt = (ls) => ls.map((l) => l.formattedText);

  function checkGlyphs(S, check) {
    const G = S.mathGlyphs;
    const one = G.familyInfo('X+MathematicalPi-One');
    check('MathPi fallback: ≤ is a prime, ⋅ is Delta, ≠ is infinity', G.decodeString('f≤ ⋅x ≠', one) === 'f′ Δx ∞');
    check('MathPi glyph names: π, ≠ (HS11005), ε', G.decodeChar('→', one, 'H9266') === 'π' && G.decodeChar('=', one, 'HS11005') === '≠' &&
      G.decodeChar('\u0005', one, 'H9255') === 'ε');
    check('MathPi-Three: ∑ glyph is an absolute-value bar, | is a radical', G.decodeString('∑x∑ |x', G.familyInfo('MathematicalPi-Three')) === '|x| √x');
    check('ligatures + PUA brace + control chars', G.decodeString('ﬁnd \uF8F1\u0001', { isMath: false }) === 'find ⎧ ');
    check('Symbol font keeps real arrows', G.decodeString('x→c', G.familyInfo('Symbol')) === 'x→c');
    const ls = lines(S, [it('If', 72, 100), it('f', 84, 100, 'i'), it('≤', 87, 100, 'p1', 10, 3), it('(x)', 90, 100, 'r'),
      it('is defined everywhere.', 110, 100)]);
    check('prime decoded inside prose: If $f\'(x)$ ...', /^If \$f'\(x\)\$ is defined everywhere\.$/.test(ls[0].formattedText), ls[0].formattedText);
  }

  function checkScripts(S, check) {
    const ls = lines(S, [it('y', 72, 100, 'i'), it('=', 80, 100, 'p1'), it('x', 92, 100, 'i'), it('2', 97, 96.8, 'r', 6.5),
      it('+', 103, 100, 'p1'), it('a', 114, 100, 'i'), it('n', 119, 102.5, 'i', 6.5)]);
    check('superscript + subscript -> one display formula', ls.length === 1 && ls[0].formattedText === '$$y = x^{2} + a_{n}$$', fmt(ls).join(' | '));
    check('plain text keeps a readable form', ls[0].text === 'y = x^2 + a_n', ls[0].text);
  }

  function checkFraction(S, check) {
    // dy/dx = (x + 1)/(x - 1): numerators above a rule, denominators below, "=" on the axis
    const items = [it('dy', 72, 104, 'i'), it('dx', 72, 117, 'i'), it('=', 86, 110.7, 'p1'),
      it('x', 98, 104, 'i'), it('+', 104, 104, 'p1'), it('1', 114, 104), it('x', 98, 117, 'i'), it('−', 104, 117, 'p1'), it('1', 114, 117)];
    const rules = [{ x0: 71, x1: 83, y: 107.5 }, { x0: 97, x1: 120, y: 107.5 }];
    const ls = lines(S, items, rules);
    check('stacked fractions collapse into one line', ls.length === 1, fmt(ls).join(' | '));
    check('fractions serialize as \\frac', ls[0] && ls[0].formattedText === '$$\\frac{dy}{dx} = \\frac{x + 1}{x - 1}$$', ls[0] && ls[0].formattedText);
    const none = lines(S, items, []);
    check('without a rule nothing is invented (rows stay apart)', none.length >= 2);
  }

  function checkOperators(S, check) {
    const lim = lines(S, [it('lim', 72, 100, 'r', 10, 13), it('x', 71, 106.5, 'i', 6.5, 3), it('→', 74.5, 106.5, 's', 6.5, 6),
      it('c', 81, 106.5, 'i', 6.5, 3), it('f', 88, 100, 'i'), it('(x)', 92, 100), it('=', 108, 100, 'p1'), it('L', 120, 100, 'i')]);
    check('lim under-script -> \\lim_{x \\to c}', lim.length === 1 && lim[0].formattedText === '$$\\lim_{x \\to c}f(x) = L$$', fmt(lim).join(' | '));
    const sum = lines(S, [it('∑', 72, 104, 's', 17.5, 10), it('n', 75, 90, 'i', 6.5, 3), it('i', 71, 109, 'i', 6.5, 2), it('=', 73.5, 109, 'p1', 6.5, 4),
      it('1', 78, 109, 'r', 6.5, 3), it('a', 86, 100, 'i'), it('i', 91, 102.5, 'i', 6.5, 2)]);
    check('display ∑ with bounds -> \\sum_{i = 1}^{n}', sum.length === 1 && sum[0].formattedText === '$$\\sum_{i = 1}^{n}a_{i}$$', fmt(sum).join(' | '));
    const int = lines(S, [it('That is,', 72, 100), it('∫', 120, 100, 'p3', 10, 4), it('b', 125, 94, 'i', 6.5, 3), it('a', 125, 103, 'i', 6.5, 3),
      it('f', 131, 100, 'i'), it('(x)', 135, 100), it('dx', 150, 100, 'i'), it('exists.', 165, 100)]);
    check('inline ∫ keeps both bounds on its line', int.length === 1 && /\$\\int_\{a\}\^\{b\}f\(x\)dx\$ exists\.$/.test(int[0].formattedText), fmt(int).join(' | '));
    const rad = lines(S, [it('y', 72, 100, 'i'), it('=', 80, 100, 'p1'), it('|', 92, 100, 'p3', 10, 8), it('x', 101, 100, 'i'), it('+', 107, 100, 'p1'),
      it('4', 117, 100)], [{ x0: 100, x1: 123, y: 91.5 }]);
    check('radical + vinculum -> \\sqrt{x + 4}', rad.length === 1 && rad[0].formattedText === '$$y = \\sqrt{x + 4}$$', fmt(rad).join(' | '));
  }

  function checkCodeAndProse(S, check) {
    const code = lines(S, [it('for (int i = 0; i < n; i++) {', 72, 100, 'c')]);
    check('monospace row -> inline code, never TeX', code[0].formattedText === '`for (int i = 0; i < n; i++) {`' && code[0].isCode, code[0].formattedText);
    const javaCall = lines(S, [it('j = T.size() - 1', 72, 100)]);
    check('method-call statement classified as code', javaCall[0].formattedText === '`j = T.size() - 1`' && javaCall[0].isCode, javaCall[0].formattedText);
    const prose = lines(S, [it('The derivative of a function measures its rate of change at a point.', 72, 100)]);
    check('plain prose untouched', prose[0].formattedText === 'The derivative of a function measures its rate of change at a point.', prose[0].formattedText);
    const big = lines(S, [it('O(n log n)', 72, 100, 'r'), it('time.', 130, 100)]);
    check('no $ for upright words-only rows', !/\$/.test(big[0].formattedText) || /\\log/.test(big[0].formattedText), big[0].formattedText);
  }

  function checkComplex2D(S, check) {
    const exp = lines(S, [it('y', 60, 100, 'i'), it('=', 66, 100, 'p1'), it('x', 76, 100, 'i'), it('10', 81, 96.8, 'r', 6.5, 6.5),
      it('+', 90, 100, 'p1'), it('3', 100, 100), it('x', 105, 100, 'i'), it('2/3', 110, 96.8, 'r', 6.5, 8.5)]);
    check('multi-char exponents stay raised: x^{10} + 3x^{2/3}', exp[0].formattedText === '$$y = x^{10} + 3x^{2/3}$$', exp[0].formattedText);
    const inlinePow = lines(S, [it('operations in 10', 72, 100, 'r', 10, 68), it('−11', 140.5, 96.5, 'r', 6.5, 10), it('second.', 153, 100)]);
    check('detached base in prose -> $10^{-11}$', /in \$10\^\{-11\}\$ second\.$/.test(inlinePow[0].formattedText), inlinePow[0].formattedText);
    const inv = lines(S, [
      it('1', 325, 206), it('|', 310, 219.5, 'p3', 8.6, 9.8), it('1', 320, 220), it('−', 328, 220, 'p1'),
      it('x', 339, 220, 'i'), it('2', 344, 216.8, 'r', 6.5, 3.5), it('=', 353, 213, 'p1'),
      it('arcsec', 364, 213, 'r', 10, 25), it('∑', 392, 208.5, 'p3', 16, 3.3), it('u', 395.5, 206, 'i'),
      it('∑', 400.5, 208.5, 'p3', 16, 3.3), it('a', 395.5, 219.5, 'i'),
    ], [{ x0: 310, x1: 349, y: 212.4 }, { x0: 320, x1: 349, y: 214.6 }, { x0: 392, x1: 404, y: 209.6 }]);
    check('fraction over radical + arcsec |u|/a', inv.length === 1 &&
      inv[0].formattedText === '$$\\frac{1}{\\sqrt{1 - x^{2}}} = \\arcsec\\frac{|u|}{a}$$', fmt(inv).join(' | '));
    const pw = lines(S, [
      it('f', 72, 115, 'i'), it('(x)', 76, 115), it('=', 90, 115, 'p1'),
      it('\uF8F1', 102, 106, 'r', 12, 5), it('\uF8F2', 102, 118, 'r', 12, 5), it('\uF8F3', 102, 130, 'r', 12, 5),
      it('4,', 112, 106), it('x', 136, 106, 'i'), it('<', 144, 106, 'p1'), it('4', 154, 106),
      it('x,', 112, 124, 'i'), it('x', 136, 124, 'i'), it('≥', 144, 124, 's'), it('4', 154, 124),
    ]);
    check('CMEX stacked brace -> \\begin{cases}', pw.length === 1 &&
      pw[0].formattedText === '$$f(x) = \\begin{cases} 4, & x < 4 \\\\ x, & x \\ge 4 \\end{cases}$$', fmt(pw).join(' | '));
    // Stacked \int rows emitted out of vertical order must never steal the upper row's lower bound
    const stackedInt = lines(S, [
      it('∫', 218, 199.4, 'p3', 28, 7.8), it('b', 226, 185.9, 'i', 6.5, 3.5), it('a', 223, 206.6, 'i', 6.5, 3.5),
      it('g(x)dx = 2', 233, 197.6, 'i', 10, 48),
      it('∫', 218, 164.9, 'p3', 28, 7.8), it('b', 226, 151.4, 'i', 6.5, 3.5), it('a', 223, 172.1, 'i', 6.5, 3.5),
      it('f(x)dx = 1', 233, 163.1, 'i', 10, 48),
    ]);
    check('stacked \\int rows keep separate _{a}^{b} bounds', stackedInt.length === 2 &&
      stackedInt[0].formattedText.startsWith('$$\\int_{a}^{b}') && stackedInt[1].formattedText.startsWith('$$\\int_{a}^{b}'), fmt(stackedInt).join(' | '));
    const proseLim = lines(S, [
      it('converges, then lim', 278.6, 338.1, 'r', 10, 80.7), it('n', 343.6, 344.1, 'i', 6.5, 3.5),
      it('→', 347.4, 344.1, 's', 6.5, 6.9), it('≠', 354.7, 345.1, 'p1', 7.8, 7),
      it('a', 364.2, 338.1, 'i'), it('n', 369.2, 340.6, 'i', 6.5, 3.5), it('=', 375.7, 338.1, 'p1'), it('0.', 387, 338.1),
    ]);
    check('prose-attached lim + 7.8pt \\infty -> \\lim_{n \\to \\infty}a_{n} = 0.', proseLim.length === 1 &&
      /then \$\\lim_\{n \\to \\infty\}a_\{n\} = 0\.\$$/.test(proseLim[0].formattedText), fmt(proseLim).join(' | '));
    const slidePoly = lines(S, [
      it('Let', 105, 194.7, 'r', 15, 23), it('f (x)', 133.6, 194.7, 'r', 15, 33), it('=', 172, 194.7, 'r', 15, 12),
      it('a', 189.5, 194.7, 'r', 15, 9), it('n', 198.5, 200.3, 'r', 10, 6.3), it('x', 204.8, 194.7, 'r', 15, 9),
      it('n', 213.7, 189.1, 'r', 10, 6.3), it(', is', 225, 194.7, 'r', 15, 25),
      it('O(x', 255, 194.7, 'r', 15, 27.5), it('n', 282.5, 189.1, 'r', 10, 6.3), it(')', 288.8, 194.7, 'r', 15, 6.8), it('.', 295.6, 194.7, 'r', 15, 5.4),
    ]);
    check('15pt slide polynomial & O(x^{n}). never pull ) or . into sup', /\$f \(x\) = a_\{n\}x\^\{n\}\$/.test(slidePoly[0].formattedText) &&
      /\$O\(x\^\{n\}\)\$\.$/.test(slidePoly[0].formattedText), slidePoly[0].formattedText);
  }

  /** Complement bars drawn as short rules over letters (synthetic geometry: letters 0.65em wide). */
  function checkComplements(S, check) {
    const text = (ls) => ls.map((l) => l.text).join(' | ');
    // Prose: the previous line sits just above the bar but runs far past it, so it is no numerator
    const prose = lines(S, [
      it('two inputs and two useful states. When the', 72, 100, 'r', 10, 228),
      it('latch holds 1,', 72, 112, 'r', 10, 60), it('Q', 136, 112, 'i', 10, 7), it('= 1 and', 146, 112, 'r', 10, 32),
      it('Q', 181, 112, 'i', 10, 7), it('= 0 in the set state.', 191, 112, 'r', 10, 86),
    ], [{ x0: 181.1, x1: 187.9, y: 103.6 }]);
    check('bar under a line of prose -> Q\' (the line above is not a numerator)', prose.length === 2 && /Q = 1 and Q' = 0/.test(prose[1].text), text(prose));
    // Two table rows: a bar over the lower row's second X lies between the rows
    const rows = lines(S, [
      it('X', 93, 200, 'i', 9, 6.5), it('+', 104, 200, 'r', 9, 5), it('X', 113.6, 200, 'i', 9, 6.5), it('=', 124, 200, 'r', 9, 5), it('X', 134, 200, 'i', 9, 6.5),
      it('X', 93, 211.6, 'i', 9, 6.5), it('+', 104, 211.6, 'r', 9, 5), it('X', 113.6, 211.6, 'i', 9, 6.5), it('=', 124, 211.6, 'r', 9, 5), it('1', 134, 211.6, 'r', 9, 4.5),
    ], [{ x0: 113.8, x1: 120, y: 204.1 }]);
    check('bar between two table rows is a complement, not a fraction', rows.length === 2 && rows[0].text === 'X + X = X' && rows[1].text === "X + X' = 1", text(rows));
    // A double bar is two strokes about a point apart: X̿
    const dbl = lines(S, [it('X', 93, 300, 'i', 9, 6.5), it('=', 104, 300, 'r', 9, 5), it('X', 113, 300, 'i', 9, 6.5)],
      [{ x0: 93.2, x1: 99.4, y: 291.6 }, { x0: 93.2, x1: 99.4, y: 292.5 }]);
    check('double bar -> X\'\' = X', dbl.length === 1 && dbl[0].text === "X'' = X", text(dbl));
    // One item "XY" with the bar over its Y only
    const part = lines(S, [it('XY', 150, 400, 'i', 10, 13), it('+', 167, 400, 'r', 10, 5), it('XY', 176, 400, 'i', 10, 13)], [{ x0: 182.6, x1: 189, y: 391.8 }]);
    check('bar over part of one item is cut at a glyph boundary -> XY + XY\'', part.length === 1 && part[0].text === "XY + XY'", text(part));
    // A bar over X + Y with an operator under it
    const sum = lines(S, [it('X', 100, 500, 'i', 10, 7), it('+', 111, 500, 'r', 10, 5.5), it('Y', 120, 500, 'i', 10, 7), it('= 1', 131, 500, 'r', 10, 14)],
      [{ x0: 100.2, x1: 126.8, y: 491.7 }]);
    check('bar over X + Y -> (X + Y)\'', sum.length === 1 && /^\(X \+ Y\)' = 1$/.test(sum[0].text) && /\\overline\{X \+ Y\}/.test(sum[0].formattedText), `${text(sum)} ${fmt(sum)}`);
    // A bar that ends mid-glyph cannot be placed: the letters are marked damaged, never printed bare
    const lost = lines(S, [it('XYZ', 150, 600, 'i', 10, 19.5), it('= 1', 172, 600, 'r', 10, 14)], [{ x0: 153.3, x1: 166.3, y: 591.8 }]);
    check('unplaceable bar marks its letters as damaged (¿)', lost.length === 1 && /¿/.test(lost[0].text), text(lost));
    // A function-table header over its rule is no fraction: S R Q Q̄ / 1 0 1 0 Set state
    const table = lines(S, [
      it('S', 290, 700, 'i', 8, 4.4), it('R', 300, 700, 'i', 8, 6), it('Q', 318, 700, 'i', 8, 6.7), it('Q', 330, 700, 'i', 8, 6.7),
      it('1', 290, 712, 'r', 8, 4), it('0', 300, 712, 'r', 8, 4), it('1', 318, 712, 'r', 8, 4), it('0', 330, 712, 'r', 8, 4), it('Set state', 344, 712, 'r', 8, 33),
    ], [{ x0: 330.5, x1: 336.4, y: 692.6 }, { x0: 286, x1: 390, y: 706 }]);
    check('function-table header and row stay rows; the header Q gets its bar', table.length === 2 && table[0].text === "S R Q Q'" && /^1 0 1 0 Set state$/.test(table[1].text), text(table));
    const G = S.mathGlyphs;
    check('MATHPRO narrow 0x23 is the AND dot; inverted ? and ! are AND / OR wedges',
      G.decodeChar('#', G.familyInfo('PearsonMATHPRO02'), 'numbersign') === '⋅' && G.decodeChar('¿', G.familyInfo('PearsonMATHPRO18'), 'questiondown') === '∧' &&
      G.decodeChar('¡', G.familyInfo('PearsonMATHPRO18'), 'exclamdown') === '∨');
    check('STIX calligraphic capital P (power set) decodes from its private-use name', G.decodeChar('\u0004', G.familyInfo('ABCDEF+STIXMathCalligraphy-Regular'), 'uniE23C') === '𝒫' &&
      S.mathTex.texOf('𝒫(S)') === '\\mathcal{P}(S)', S.mathTex.texOf('𝒫(S)'));
    check('STIXGeneral is a text face, not a math font', !G.familyInfo('AAAAJV+STIXGeneral-Regular').isMath && G.familyInfo('AAAABF+STIXMath-Regular').isMath);
  }

  function checkCurrencyAndQuotes(S, check) {
    const pq = lines(S, [
      it('See why “', 72, 100), it('q', 112, 100, 'i', 10, 6), it(' is true for ', 120, 100),
      it('p”', 176, 100, 'i', 10, 10), it('.', 187, 100),
    ]);
    const spansIn = pq[0] ? (pq[0].formattedText.match(/\$([^$]+)\$/g) || []) : [];
    check('typographic quotes stay outside $...$ spans',
      pq.length === 1 && !spansIn.some((m) => /[“”"]/.test(m)) && pq[0].formattedText === 'See why “$q$ is true for $p$”.',
      pq[0] && pq[0].formattedText);
    const arc = lines(S, [it('“arcsin', 72, 100, 'r', 10, 34), it('x”', 110, 100, 'i', 10, 11)]);
    check('leading quote detaches cleanly so trig fn becomes $\\arcsin x$',
      arc.length === 1 && arc[0].formattedText === '“$\\arcsin x$”', arc[0] && arc[0].formattedText);
    const price = lines(S, [
      it('Delivery costs', 72, 100), it('$12.80', 142, 100), it('plus', 176, 100), it('$', 200, 100), it('100', 206, 100), it('deposit.', 226, 100),
    ]);
    check('prose currency ($12.80, $100) never opens a math span',
      price.length === 1 && !price[0].hasMath && !/\$[^$\d]/.test(price[0].formattedText) &&
      price[0].formattedText.includes('$12.80') && price[0].formattedText.includes('$100'),
      price[0] && price[0].formattedText);
    const wrappedPrice = lines(S, [
      it('Net loss', 72, 100), it('($12.80)', 120, 100), it('or', 165, 100), it('−$12.80', 180, 100, 'p1', 10, 38),
      it('range', 226, 100), it('$12.80–$15.00', 260, 100), it('for', 330, 100), it('x', 350, 100, 'i', 10, 6), it('items.', 360, 100),
    ]);
    check('parenthesised/signed/range currency stays prose while inline variable $x$ stays math',
      wrappedPrice.length === 1 && wrappedPrice[0].formattedText.includes('($12.80)') &&
      wrappedPrice[0].formattedText.includes('$12.80–$15.00') && wrappedPrice[0].formattedText.includes('for $x$ items.'),
      wrappedPrice[0] && wrappedPrice[0].formattedText);
    const splitCur = lines(S, [
      it('Fee', 72, 100, 'r', 10, 18), it('($', 96, 100, 'r', 10, 10), it('12.80)', 106.5, 100, 'r', 10, 30),
    ]);
    check('split "($" + "12.80)" currency never opens a math span',
      splitCur.length === 1 && !splitCur[0].hasMath && splitCur[0].formattedText.includes('($12.80)'),
      splitCur[0] && splitCur[0].formattedText);
    check('mathTex escapes literal $ inside TeX spans', S.mathTex.texOf('$') === '\\$', S.mathTex.texOf('$'));
    const highExp = lines(S, [
      it('set', 72, 100, 'r', 10.5, 16), it('to 10', 92, 100, 'r', 10.5, 25),
      it('−14', 118, 95.79, 'r', 8.4, 14), it('when checking.', 135, 100, 'r', 10.5, 65),
    ]);
    check('high raised exponent (-14 at 4.21pt above 10.5pt base) stays attached as 10^{-14}',
      highExp.length === 1 && highExp[0].formattedText.includes('$10^{-14}$'), highExp[0] && highExp[0].formattedText);
    const nestedParen = lines(S, [
      it('For example,', 72, 100, 'r', 10, 56), it('∀', 132, 100, 's', 10, 6), it('x', 138, 100, 'i', 10, 5),
      it('∈', 145, 100, 's', 10, 7), it('S', 154, 100, 'i', 10, 6), it('(', 160, 100, 'r', 10, 3),
      it('P', 163, 100, 'i', 10, 6), it('(', 169, 100, 'r', 10, 3), it('x', 172, 100, 'i', 10, 5),
      it(')) denotes', 177, 100, 'r', 10, 42),
    ]);
    check('nested closing parens balance cleanly inside $\\forall x \\in S(P(x))$',
      nestedParen.length === 1 && nestedParen[0].formattedText.includes('$\\forall x \\in S(P(x))$ denotes'),
      nestedParen[0] && nestedParen[0].formattedText);
  }

  function runMathChecks() {
    const S = load();
    const results = [];
    const check = (name, ok, detail = '') => results.push({ name: `[math] ${name}`, ok: Boolean(ok), detail });
    [checkGlyphs, checkScripts, checkFraction, checkOperators, checkCodeAndProse, checkComplex2D, checkComplements, checkCurrencyAndQuotes].forEach((fn) => {
      try {
        fn(S, check);
      } catch (err) {
        check(`${fn.name} threw`, false, err && err.stack ? err.stack : String(err));
      }
    });
    return { results, passed: results.every((r) => r.ok) };
  }

  function formatResults(report) {
    return report.results.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? `  (${r.detail})` : ''}`)
      .concat([report.passed ? 'PASS' : 'FAIL']).join('\n');
  }

  const api = { runMathChecks, formatResults };
  root.MathFixtures = api;
  if (IS_NODE) {
    module.exports = api;
    if (require.main === module) {
      const report = runMathChecks();
      console.log(formatResults(report));
      process.exit(report.passed ? 0 : 1);
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
