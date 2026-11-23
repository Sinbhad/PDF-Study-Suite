/**
 * Worked Branches: the section's own decisions (branch-rules.js) run on a value, the key computed here.
 *   chain   "In the if / else if / else sequence of section 5.3 (p. 236), richter is 6.3. What is description
 *           afterwards?"  the other branches' strings as options; the value lies between two of the tests, or on one
 *   choice  "floor is 20. What does `if (floor > 13) {...} else {...}` set actualFloor to?"  the other branch's
 *           value, the value itself and one off as options
 *   build(cards, { seed, variant, question }) -> [question]   (question: worked-questions.js's finisher)
 *   runChain(rule, value) / runChoice(rule, value) -> what the code assigns
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const hash = (s) => dep('workedQuestions', './worked-questions.js').hash(s);
  const ce = () => dep('codeExpr', './code-expr.js');

  const COMPARE = { '>=': (a, b) => a >= b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '<': (a, b) => a < b, '==': (a, b) => a === b, '!=': (a, b) => a !== b };
  /** A value as the code writes its tests: "7.0" beside "richter >= 7.0", "90" beside "score >= 90". */
  const fmtFor = (rule) => (n) => (Number.isInteger(n) && /\d\.\d/.test(rule.code) ? n.toFixed(1) : String(Math.round(n * 10) / 10));
  const where = (rule) => `${rule.number ? `section ${rule.number} ` : ''}(p. ${rule.page})`;

  /** The branch a chain runs for `value`: { index, value } (index = tests.length for the final else). */
  function runChain(rule, value) {
    const at = rule.tests.findIndex((t) => COMPARE[rule.op](value, t));
    return at < 0 ? { index: rule.tests.length, value: rule.fallback } : { index: at, value: rule.values[at] };
  }

  /** What a two-way choice assigns for `value`, or null when its arithmetic cannot be worked out. */
  function runChoice(rule, value) {
    const taken = COMPARE[rule.op](value, rule.limit);
    const expr = (taken ? rule.yes : rule.no).replace(new RegExp(`\\b${rule.variable}\\b`, 'g'), String(value));
    return { taken, value: ce().arithmetic(expr) };
  }

  /** A value for the chain: between two tests (variant 0) or exactly on one (variant 1, a ">=" test then holds). */
  function chainValue(rule, salt, variant) {
    const sorted = [...rule.tests].sort((a, b) => a - b);
    const gap = 1 + (hash(salt) % (sorted.length - 1)); // never below the lowest or above the highest test
    const lo = sorted[gap - 1];
    const hi = sorted[gap];
    if (variant % 2 && /=/.test(rule.op)) return hi;
    return Math.round((lo + (hi - lo) * 0.3) * 10) / 10;
  }

  /** Candidate inputs spanning every region below, between and above the sorted branch thresholds. */
  function chainRegions(rule) {
    const sorted = [...rule.tests].sort((a, b) => a - b);
    const round1 = (n) => Math.round(n * 10) / 10;
    const stepLo = Math.max(0.5, (sorted[1] - sorted[0]) * 0.4);
    const stepHi = Math.max(0.5, (sorted[sorted.length - 1] - sorted[sorted.length - 2]) * 0.4);
    const regions = [round1(sorted[0] - stepLo)];
    for (let i = 1; i < sorted.length; i++) regions.push(round1(sorted[i - 1] + (sorted[i] - sorted[i - 1]) * 0.3));
    regions.push(round1(sorted[sorted.length - 1] + stepHi));
    return regions;
  }

  const MAX_CHAIN_STEM = 295;

  /**
   * Compact if/else-if prefix up to `branchIndex`: keeps every earlier guard verbatim (never skips an
   * earlier condition) and folds trailing branches into `; else { ... }` when the full chain would overflow.
   */
  function codeUpTo(rule, branchIndex) {
    const parts = [];
    for (let i = 0; i <= branchIndex && i < rule.tests.length; i++) {
      const kw = i === 0 ? 'if' : 'else if';
      parts.push(`${kw} (${rule.variable} ${rule.op} ${rule.tests[i]}) ${rule.target} = "${rule.values[i]}";`);
    }
    if (branchIndex >= rule.tests.length && rule.fallback) parts.push(`else ${rule.target} = "${rule.fallback}";`);
    else parts.push('else { ... }');
    return parts.join(' ');
  }

  function chainQuestion(card, seed, variant, question) {
    const rule = card.rule;
    const fmt = fmtFor(rule);
    const regions = chainRegions(rule);
    const makeStem = (code, val) => `For which value of \`${rule.variable}\` does \`${code}\` set \`${rule.target}\` to "${val}"?`;
    let value = chainValue(rule, `${seed}|${variant}`, variant);
    let run = runChain(rule, value);
    let code = rule.code;
    if (makeStem(code, run.value).length > MAX_CHAIN_STEM) {
      // Pick a branch whose prefix-with-guards fits comfortably inside MAX_CHAIN_STEM so the stem stays self-contained.
      const fitting = regions
        .map((r) => ({ r, run: runChain(rule, r), code: codeUpTo(rule, runChain(rule, r).index) }))
        .filter((x) => makeStem(x.code, x.run.value).length <= MAX_CHAIN_STEM);
      if (fitting.length) {
        const picked = fitting[(hash(`${seed}|${variant}`) + variant) % fitting.length];
        value = picked.r;
        run = picked.run;
        code = picked.code;
      } else {
        code = codeUpTo(rule, run.index);
      }
    }
    // Pick three distractors from distinct other branches so every option evaluates uniquely via runChain.
    const seenOutcomes = new Set([run.value]);
    const wrong = [];
    for (const cand of regions) {
      if (fmt(cand) === fmt(value)) continue;
      const out = runChain(rule, cand);
      if (seenOutcomes.has(out.value)) continue;
      seenOutcomes.add(out.value);
      wrong.push(fmt(cand));
    }
    if (wrong.length < 3) return null;
    const chosenWrong = wrong.slice(0, 3);
    const steps = [];
    for (let i = 0; i < rule.tests.length; i++) {
      const holds = COMPARE[rule.op](value, rule.tests[i]);
      steps.push(`${fmt(value)} ${rule.op} ${fmt(rule.tests[i])} is ${holds}`);
      if (holds) break;
    }
    const outcome = run.index < rule.tests.length ? `so that branch runs and no later test is tried` : `no test succeeds, so the final else runs`;
    return question({
      kind: 'branch-chain', key: `${rule.variable}=${fmt(value)}`, label: 'Trace', card, seed,
      stem: makeStem(code, run.value),
      answer: fmt(value), wrong: chosenWrong,
      explanation: `${steps.join('; ')}: ${outcome}, setting ${rule.target} to "${run.value}" (${where(rule).replace(/^\((.*)\)$/, '$1')}). Rule: the first branch whose test succeeds wins.`,
    });
  }

  function choiceQuestion(card, seed, variant, question) {
    const rule = card.rule;
    // Variant 0 takes the first branch, variant 1 the else branch.
    const offset = 2 + (hash(`${seed}|choice`) % 6);
    const above = /</.test(rule.op) ? variant % 2 === 1 : variant % 2 === 0;
    const value = above ? rule.limit + offset : rule.limit - offset;
    const run = runChoice(rule, value);
    if (run.value === null) return null;
    const other = ce().arithmetic((run.taken ? rule.no : rule.yes).replace(new RegExp(`\\b${rule.variable}\\b`, 'g'), String(value)));
    // Slips: the other branch, one off either way, the value unchanged, the test's own number.
    const wrong = [other, run.value + 1, run.value - 1, value, value + 1, rule.limit].filter((w) => w !== null && w !== run.value).map(String);
    return question({
      kind: 'branch-choice', key: `${rule.variable}=${value}`, label: 'Trace', card, seed,
      stem: `\`${rule.variable}\` is ${value}. What does \`${rule.code}\` set \`${rule.target}\` to?`,
      answer: String(run.value), wrong,
      explanation: `${value} ${rule.op} ${rule.limit} is ${run.taken}, so ${rule.target} = ${run.taken ? rule.yes : rule.no} = ${run.value} (${where(rule).replace(/^\((.*)\)$/, '$1')}).`,
    });
  }

  function compareJavaLex(a, b) {
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  function conceptQuestions(card, seed, variant, question) {
    const r = card.rule;
    const pNote = r.page ? ` (p. ${r.page})` : '';
    switch (r.subtype) {
      case 'string-equals': {
        const samples = [
          { word: 'Tomato', prefix: 'Tom', len: 3 },
          { word: 'Banana', prefix: 'Ban', len: 3 },
          { word: 'Citrus', prefix: 'Cit', len: 3 },
          { word: 'Orange', prefix: 'Ora', len: 3 },
        ];
        const s = samples[(hash(`streq|${seed}`) + variant) % samples.length];
        const useEqOp = (seed + variant) % 2 === 0;
        const sub = s.word.slice(0, s.len);
        const realEq = sub === s.prefix;
        const expr = useEqOp
          ? `new String("${s.word}").substring(0, ${s.len}) == "${s.prefix}"`
          : `"${s.word}".substring(0, ${s.len}).equals("${s.prefix}")`;
        const ans = useEqOp ? 'false (distinct object references)' : 'true (matching character values)';
        const wrong = useEqOp
          ? ['true (matching character values)', 'true (identical prefix text)', 'compile error (bad comparison)']
          : ['false (distinct object references)', 'false (prefix omits end index)', 'compile error (chained method)'];
        return question({
          kind: 'branch-streq', key: `${s.word}|${useEqOp}`, label: 'Strings', card, seed,
          stem: `What does the Java expression \`${expr}\` evaluate to?`,
          answer: ans, wrong,
          explanation: `${useEqOp
            ? `substring creates a separate String object, so == compares memory references (false even though "${sub}" matches "${s.prefix}")`
            : `String.equals compares character contents, and "${s.word}".substring(0, ${s.len}) is "${sub}", giving ${realEq}`}${pNote}.`,
        });
      }
      case 'compare-to': {
        const triples = [
          ['car', 'cart', 'cat'],
          ['Cat', 'car', 'dog'],
          ['99', 'Apple', 'apple'],
          ['B', 'a', 'ab'],
        ];
        const t = triples[(hash(`cmpto|${seed}`) + variant) % triples.length];
        const sorted = [...t].sort(compareJavaLex);
        const format = (arr) => arr.map((x) => `"${x}"`).join(' < ');
        const wrongs = [
          format([sorted[1], sorted[0], sorted[2]]),
          format([sorted[2], sorted[1], sorted[0]]),
          format([sorted[0], sorted[2], sorted[1]]),
        ];
        return question({
          kind: 'branch-cmpto', key: sorted.join('|'), label: 'Strings', card, seed,
          stem: `Under Java's \`compareTo\` ordering (digits before uppercase before lowercase), which order goes from smallest to largest?`,
          answer: format(sorted), wrong: wrongs,
          explanation: `Java compares UTF-16 character codes position by position (digits < A-Z < a-z; shorter prefixes first), giving ${format(sorted)}${pNote}.`,
        });
      }
      case 'null-empty': {
        const askNullTest = variant % 2 === 0;
        return question({
          kind: 'branch-null', key: askNullTest ? 'test' : 'diff', label: 'References', card, seed,
          stem: askNullTest
            ? 'In Java, which expression safely checks whether a String variable `name` refers to no object?'
            : 'What distinguishes a `null` String reference from the empty string `""` in Java?',
          answer: askNullTest ? '`name == null`' : 'A null reference points to no object; "" is a length-0 String object',
          wrong: askNullTest
            ? ['`name.equals(null)`', '`name.equals("")`', '`name.length() == 0`']
            : ['Calling length() returns 0 on both references safely', 'The empty string "" lacks any allocated String object', 'Using equals(null) compares empty string contents safely'],
          explanation: `Use == null to test whether a reference points to no object (calling a method on null throws NullPointerException); "" is an actual String of length 0${pNote}.`,
        });
      }
      case 'dangling-semi': {
        const base = 10 + ((hash(`semi|${seed}`) + variant * 3) % 5);
        const limit = base + 3;
        const delta = 2;
        const traced = base - delta;
        const code = `int n = ${base}; if (n > ${limit}); { n = n - ${delta}; }`;
        return question({
          kind: 'branch-semi', key: `${base}|${limit}`, label: 'Trace', card, seed,
          stem: `What is \`n\` after executing \`${code}\`?`,
          answer: String(traced),
          wrong: [String(base), String(limit), String(base + delta)],
          explanation: `The semicolon after if (n > ${limit}); ends an empty statement, so { n = n - ${delta}; } executes unconditionally, leaving n = ${traced}${pNote}.`,
        });
      }
      case 'float-epsilon': {
        return question({
          kind: 'branch-eps', key: variant % 2 === 0 ? 'abs' : 'exact', label: 'Floating-Point', card, seed,
          stem: variant % 2 === 0
            ? 'With `x = 1.0`, `y = 2.0`, and `EPSILON = 1E-14`, why is `(x - y <= EPSILON)` wrong as a near-equality test?'
            : 'Which Java expression reliably checks whether two `double` values `a` and `b` match within tolerance `EPSILON`?',
          answer: variant % 2 === 0
            ? 'Negative differences like -1.0 also satisfy <= EPSILON'
            : 'Condition: `Math.abs(a - b) <= EPSILON`',
          wrong: variant % 2 === 0
            ? ['Rounding increases positive x - y past double range', 'EPSILON converts both doubles into exact integers', 'Using <= rejects two equal negative doubles']
            : ['Condition: `Math.abs(a) - b <= EPSILON`', 'Condition: `(a - b) * 1.0 <= EPSILON`', 'Condition: `Math.abs(a + b) <= EPSILON`'],
          explanation: `Both signs of difference must be small, so Math.abs(x - y) <= EPSILON checks |x - y| <= EPSILON without accepting large negative differences${pNote}.`,
        });
      }
      default:
        return null;
    }
  }

  function build(cards, opts = {}) {
    const { seed = 0, variant = 0, question } = opts;
    const out = [];
    for (const card of (cards || []).filter((c) => c && c.rule && c.rule.kind === 'branch')) {
      if (card.rule.form === 'chain') out.push(chainQuestion(card, seed, variant, question));
      else if (card.rule.form === 'concept') out.push(conceptQuestions(card, seed, variant, question));
      else out.push(choiceQuestion(card, seed, variant, question));
    }
    return out.filter(Boolean);
  }

  const api = { build, runChain, runChoice, compareJavaLex };
  PDFStudy.workedBranches = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
