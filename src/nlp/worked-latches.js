/**
 * Worked Sequential Logic & Latches: deterministic parsing and simulation of SR (NOR), S'R' (NAND),
 * controlled SR, and D latches plus edge-triggered flip-flop clocking rules. Generates verified
 * multiple-choice questions for worked-questions.js and typed evaluations for typed-values.js.
 *
 * Dual-export: window.PDFStudy.workedLatches + CommonJS module.exports.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const hash = (s) => dep('workedQuestions', './worked-questions.js').hash(s);
  const shape = () => dep('typedShape', './typed-shape.js');

  const pageNote = (page) => (page ? ` (p. ${page})` : '');

  function srNorNext(prevQ, s, r) {
    if (s === 0 && r === 0) return { q: prevQ, qPrime: 1 - prevQ, state: 'hold', action: 'No-change (hold) state' };
    if (s === 1 && r === 0) return { q: 1, qPrime: 0, state: 'set', action: 'Set state (Q = 1)' };
    if (s === 0 && r === 1) return { q: 0, qPrime: 1, state: 'reset', action: 'Reset state (Q = 0)' };
    return { q: null, qPrime: 0, state: 'undefined', action: 'Undefined (forbidden) state' };
  }

  function srNandNext(prevQ, sBar, rBar) {
    if (sBar === 1 && rBar === 1) return { q: prevQ, qPrime: 1 - prevQ, state: 'hold', action: 'No-change (hold) state' };
    if (sBar === 0 && rBar === 1) return { q: 1, qPrime: 0, state: 'set', action: 'Set state (Q = 1)' };
    if (sBar === 1 && rBar === 0) return { q: 0, qPrime: 1, state: 'reset', action: 'Reset state (Q = 0)' };
    return { q: null, qPrime: 1, state: 'undefined', action: 'Undefined (forbidden) state' };
  }

  function controlledSrNext(prevQ, c, s, r) {
    if (c === 0) return { q: prevQ, qPrime: 1 - prevQ, state: 'hold', action: 'No-change (hold) state' };
    return srNorNext(prevQ, s, r);
  }

  function dLatchNext(prevQ, c, d) {
    if (c === 0) return { q: prevQ, qPrime: 1 - prevQ, state: 'hold', action: 'Retains previous state (hold)' };
    return d === 1
      ? { q: 1, qPrime: 0, state: 'set', action: 'Set state (Q = 1)' }
      : { q: 0, qPrime: 1, state: 'reset', action: 'Reset state (Q = 0)' };
  }

  const ACTIONS = ['Set state (Q = 1)', 'Reset state (Q = 0)', 'No-change (hold) state', 'Undefined (forbidden) state'];

  /** Extracts both standalone `header | row` text blocks and explicit table structures into a unified list. */
  function collectTables(text, tables) {
    const out = Array.isArray(tables) ? tables.map((t) => ({ header: t.header || [], rows: t.rows || [], pageNumber: t.pageNumber || null })) : [];
    const lines = String(text || '').split(/\n+/);
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/^(.+?)\s*\|\s*(.+)$/);
      if (!m || !/(?:next\s+state|\bQ'?|\bS'?\s*R'?)/i.test(lines[i])) continue;
      const rows = [];
      let j = i + 1;
      while (j < lines.length && /\|/.test(lines[j])) {
        const parts = lines[j].split('|').map((p) => p.trim());
        if (parts.length >= 2) rows.push(parts);
        j++;
      }
      if (rows.length >= 3) out.push({ header: m.slice(1).map((x) => x.trim()), rows, pageNumber: null });
      i = j - 1;
    }
    return out;
  }

  const bitRow = (row) => String((row || []).join(' ')).replace(/^[Qq]\s+(?=[01Xx]\s)/, '').match(/\b[01Xx]\b/g) || [];

  function findPage(lines, pattern, fallback) {
    if (Array.isArray(lines)) {
      const hit = lines.find((l) => l && l.pageNumber && pattern.test(String(l.text || '')));
      if (hit) return hit.pageNumber;
    }
    return fallback || null;
  }

  function makeCard(front, back, subtype, page, extra = {}) {
    return {
      front,
      back,
      kind: 'rule',
      sourceKind: 'rule',
      page,
      rule: { kind: 'latch', subtype, page, statement: back, ...extra },
    };
  }

  /** Recognizes granular latch tables and sequential timing rules from parsed section material. */
  function read(input = {}) {
    const text = String(input.text || '');
    const tables = collectTables(text, input.tables);
    const lines = input.lines || null;
    const startPage = input.startPage || (lines && lines[0] && lines[0].pageNumber) || null;
    const cards = [];

    const hasSrNorTable = tables.some((t) => {
      const head = t.header.join(' ').replace(/\s+/g, ' ');
      const bits = t.rows.map(bitRow);
      return /\bS\s+R\b/.test(head) && !/S'|C\s+S/.test(head) &&
        bits.some((b) => b.slice(0, 4).join('') === '1010') &&
        bits.some((b) => b.slice(0, 4).join('') === '0101');
    });
    const hasSrNorProse = /\bSR\b[^.]{0,30}\bNOR\b/i.test(text) && /\bundefined\s+state\b/i.test(text) && /\bset\b/i.test(text) && /\breset\b/i.test(text);
    if (hasSrNorTable || hasSrNorProse) {
      const page = findPage(lines, /cross-coupled\s+NOR|1\s+to\s+the\s+\$?S\$?\s+input/i, startPage);
      cards.push(makeCard('NOR SR latch state transitions', 'In a NOR SR latch, (1,0) sets Q = 1, (0,1) resets Q = 0, and (0,0) holds Q.', 'sr-nor', page));
      cards.push(makeCard('NOR SR latch undefined condition', 'In a NOR SR latch, applying S = 1 and R = 1 drives both outputs to 0 in an undefined state.', 'sr-nor-undef', page));
    }

    const hasSrNandTable = tables.some((t) => {
      const head = t.header.join(' ');
      const bits = t.rows.map(bitRow);
      return /S'\s*R'/.test(head) &&
        bits.some((b) => b.slice(0, 4).join('') === '0110') &&
        bits.some((b) => b.slice(0, 4).join('') === '1001');
    });
    const hasSrNandProse = /cross-coupled\s+NAND/i.test(text) && /\b0\b[^.]{0,60}\bset\s+state\b/i.test(text) && /\bundefined\b[^.]{0,40}\bboth\b[^.]{0,30}\b0\b/i.test(text);
    if (hasSrNandTable || hasSrNandProse) {
      const page = findPage(lines, /cross-coupled\s+NAND|S'\s*R'/i, startPage);
      cards.push(makeCard("NAND S'R' latch state transitions", "In a NAND S'R' latch, (0,1) sets Q = 1, (1,0) resets Q = 0, and (1,1) holds Q.", 'sr-nand', page));
      cards.push(makeCard("NAND S'R' latch undefined condition", "In a NAND S'R' latch, applying S' = 0 and R' = 0 drives both outputs to 1 (undefined).", 'sr-nand-undef', page));
    }

    const hasCtrlTable = tables.some((t) => {
      const head = t.header.join(' ').replace(/\s+/g, ' ');
      return /\bC\s+S\s+R\b/.test(head) && t.rows.some((r) => /reset/i.test(r.join(' '))) && t.rows.some((r) => /undefined/i.test(r.join(' ')));
    });
    if (hasCtrlTable || /\bSR\s+latch\s+with\s+(?:a\s+)?control\s+input\b/i.test(text)) {
      const page = findPage(lines, /control\s+input\s+\$?C\$?\s+acts|Next\s+state\s+of\s+Q/i, startPage);
      cards.push(makeCard('Controlled SR latch operation', 'In a controlled SR latch, C = 0 holds Q regardless of S and R, while C = 1 enables Set and Reset.', 'sr-ctrl', page));
    }

    if (/eliminate\s+the\s+(?:undesirable\s+)?undefined\s+state/i.test(text) && /\bD\$?\s+latch\b/i.test(text) && /\bcontrol\s+input\b/i.test(text)) {
      const page = findPage(lines, /eliminate\s+the\s+(?:undesirable\s+)?undefined\s+state|\bD\$?\s+input\s+is\s+sampled/i, startPage);
      cards.push(makeCard('D latch transparency', 'In a D latch, Q follows D while C = 1 and retains its stored value when C = 0.', 'd-latch-trans', page));
      cards.push(makeCard('D latch undefined-state elimination', 'A D latch wires D to S and its complement to R, making the undefined state unreachable.', 'd-latch-elim', page));
    }

    if (/\b(?:positive|negative)-edge(?:-triggered)?\b/i.test(text) && /\bclock\s+gating\b|\bclock\s+skew\b|\bdynamic\s+indicator\b|\bdirect\s+(?:set|reset)\b/i.test(text)) {
      if (/bubble\s+outside/i.test(text)) {
        const p = findPage(lines, /bubble\s+outside\s+the\s+block|dynamic\s+indicator/i, startPage);
        cards.push(makeCard('IEEE dynamic clock indicator', 'A bubble next to the dynamic clock indicator designates negative-edge triggering; no bubble designates positive-edge triggering.', 'ff-bubble', p));
      }
      if (/clock\s+skew/i.test(text) && /multiplexer/i.test(text)) {
        const p = findPage(lines, /\bclock\s+skew\b|\bmultiplexer\b/i, startPage);
        cards.push(makeCard('Flip-flop hold without clock skew', 'Feeding Q back into D through a multiplexer holds state without the clock skew caused by clock gating.', 'ff-skew', p));
      }
      if (/direct\s+(?:set|reset)/i.test(text) && /asynchronously/i.test(text)) {
        const p = findPage(lines, /\bdirect\s+(?:set|reset)\b|\bpreset\b/i, startPage);
        cards.push(makeCard('Flip-flop asynchronous direct inputs', 'Direct preset and clear inputs bypass C and act immediately (at logic 0 when active-low bubbles are drawn).', 'ff-direct', p));
      }
    }

    return cards;
  }

  const formatPair = ([a, b], labels) => `$${labels[0]} = ${a}, ${labels[1]} = ${b}$`;

  function buildCardQuestion(card, seed, variant, question) {
    const r = card.rule;
    switch (r.subtype) {
      case 'sr-nor': {
        const cases = [
          { s: 0, r: 0, action: 'No-change (hold) state' },
          { s: 1, r: 0, action: 'Set state (Q = 1)' },
          { s: 0, r: 1, action: 'Reset state (Q = 0)' },
        ];
        const pick = cases[(hash(`sr-nor|${seed}`) + variant) % cases.length];
        return question({
          kind: 'latch-nor-action', key: `${pick.s}${pick.r}`, label: 'SR Latch', card, seed,
          stem: `In a basic NOR $SR$ latch, which outcome occurs when $S = ${pick.s}$ and $R = ${pick.r}$?`,
          answer: pick.action,
          wrong: ACTIONS.filter((a) => a !== pick.action),
          explanation: `For a NOR $SR$ latch with $S = ${pick.s}, R = ${pick.r}$: ${srNorNext(0, pick.s, pick.r).action}.${pageNote(r.page)}`,
        });
      }
      case 'sr-nor-undef': {
        const pairTargets = [
          { s: 1, r: 1, ask: 'produces the undefined state where both NOR outputs become 0' },
          { s: 1, r: 0, ask: 'forces the NOR latch into the set state ($Q = 1$)' },
        ];
        const target = pairTargets[(hash(`sr-nor-in|${seed}`) + variant) % pairTargets.length];
        const allPairs = [[0, 0], [0, 1], [1, 0], [1, 1]].map((p) => formatPair(p, ['S', 'R']));
        const ans = formatPair([target.s, target.r], ['S', 'R']);
        return question({
          kind: 'latch-nor-input', key: `${target.s}${target.r}`, label: 'SR Latch', card, seed,
          stem: `Which $(S, R)$ combination ${target.ask}?`,
          answer: ans,
          wrong: allPairs.filter((p) => p !== ans),
          explanation: `${ans} ${target.ask}.${pageNote(r.page)}`,
        });
      }
      case 'sr-nand': {
        const actCases = [
          { sb: 1, rb: 1, ans: 'No-change (hold) state' },
          { sb: 0, rb: 1, ans: 'Set state (Q = 1)' },
          { sb: 1, rb: 0, ans: 'Reset state (Q = 0)' },
        ];
        const ac = actCases[(hash(`sr-nand-act|${seed}`) + variant) % actCases.length];
        return question({
          kind: 'latch-nand-action', key: `${ac.sb}${ac.rb}`, label: "S'R' Latch", card, seed,
          stem: `In an active-low NAND $\\overline{S}\\overline{R}$ latch, what does applying $\\overline{S} = ${ac.sb}$ and $\\overline{R} = ${ac.rb}$ produce?`,
          answer: ac.ans,
          wrong: ACTIONS.filter((a) => a !== ac.ans),
          explanation: `With $\\overline{S} = ${ac.sb}, \\overline{R} = ${ac.rb}$, the NAND $\\overline{S}\\overline{R}$ latch enters ${ac.ans}.${pageNote(r.page)}`,
        });
      }
      case 'sr-nand-undef': {
        const targets = [
          { sb: 0, rb: 0, ask: 'places an active-low $\\overline{S}\\overline{R}$ (NAND) latch into its undefined state' },
          { sb: 1, rb: 1, ask: 'holds the stored bit unchanged in a NAND $\\overline{S}\\overline{R}$ latch' },
        ];
        const t = targets[(hash(`sr-nand|${seed}`) + variant) % targets.length];
        const allPairs = [[0, 0], [0, 1], [1, 0], [1, 1]].map((p) => formatPair(p, ['\\overline{S}', '\\overline{R}']));
        const ans = formatPair([t.sb, t.rb], ['\\overline{S}', '\\overline{R}']);
        return question({
          kind: 'latch-nand-input', key: `${t.sb}${t.rb}`, label: "S'R' Latch", card, seed,
          stem: `Which combination ${t.ask}?`,
          answer: ans,
          wrong: allPairs.filter((p) => p !== ans),
          explanation: `Active-low NAND latch behavior: ${ans} gives ${srNandNext(0, t.sb, t.rb).action}.${pageNote(r.page)}`,
        });
      }
      case 'sr-ctrl': {
        const scenarios = [
          { c: 0, s: 1, r: 0, prevQ: 0, expect: 'Q = 0 (no change)' },
          { c: 0, s: 0, r: 1, prevQ: 1, expect: 'Q = 1 (no change)' },
          { c: 1, s: 1, r: 0, prevQ: 0, expect: 'Q = 1 (Set state)' },
          { c: 1, s: 0, r: 1, prevQ: 1, expect: 'Q = 0 (Reset state)' },
        ];
        const sc = scenarios[(hash(`ctrl-sr|${seed}`) + variant) % scenarios.length];
        const res = controlledSrNext(sc.prevQ, sc.c, sc.s, sc.r);
        const altLabel = sc.c === 0
          ? (sc.s === 1 ? 'Q = 1 (Set overrides C)' : 'Q = 0 (Reset overrides C)')
          : (sc.prevQ === 1 ? 'Q = 1 (holds previous)' : 'Q = 0 (holds previous)');
        const pool = [
          sc.expect,
          altLabel,
          res.q === 1 ? 'Q = 0 (Reset state)' : 'Q = 1 (Set state)',
          'Undefined state',
          'Q toggles each pulse',
        ];
        return question({
          kind: 'latch-ctrl-next', key: `${sc.c}${sc.s}${sc.r}${sc.prevQ}`, label: 'Controlled SR Latch', card, seed,
          stem: `A controlled $SR$ latch initially stores $Q = ${sc.prevQ}$. What happens when $C = ${sc.c}$, $S = ${sc.s}$, and $R = ${sc.r}$ are applied?`,
          answer: sc.expect,
          wrong: pool.filter((x) => x !== sc.expect),
          explanation: `With $C = ${sc.c}, S = ${sc.s}, R = ${sc.r}$ and initial $Q = ${sc.prevQ}$: ${res.action}.${pageNote(r.page)}`,
        });
      }
      case 'd-latch-trans': {
        const askEnabled = (seed + variant) % 2 === 0;
        return question({
          kind: 'latch-d-trans', key: askEnabled ? 'c1' : 'c0', label: 'D Latch', card, seed,
          stem: askEnabled
            ? 'In a gated $D$ latch, how does output $Q$ behave while $C = 1$?'
            : 'In a gated $D$ latch, what happens to output $Q$ once $C$ returns to 0?',
          answer: askEnabled ? 'Output Q continuously follows D' : 'Output Q retains the bit latched before C fell',
          wrong: askEnabled
            ? ['Output Q stays locked at its stored value', 'Output Q updates only on a falling edge of C', 'Output Q goes undefined whenever D = 1']
            : ['Output Q keeps tracking changes on D continuously', 'Output Q resets immediately to 0 regardless of D', 'Output Q enters an undefined state with D = 1'],
          explanation: `While $C = 1$, a $D$ latch is transparent ($Q$ follows $D$); when $C = 0$, $Q$ holds the value present at transition.${pageNote(r.page)}`,
        });
      }
      case 'd-latch-elim':
        return question({
          kind: 'latch-d-elim', key: 'elim', label: 'D Latch', card, seed,
          stem: 'Why is the undefined input condition unreachable in a gated $D$ latch?',
          answer: 'Complementary signals drive S and R from D',
          wrong: ['Equal fixed signals wire directly to S and R', 'Permanent clock gating blocks S during reset', 'Cross-coupled NOR feedback drops from the circuit'],
          explanation: `In a $D$ latch, $\\overline{R}$ receives $D$ and $\\overline{S}$ receives $\\overline{D}$, so $S$ and $R$ can never both equal 1.${pageNote(r.page)}`,
        });
      case 'ff-bubble': {
        const neg = variant % 2 === 0;
        return question({
          kind: 'ff-bubble', key: neg ? 'neg' : 'pos', label: 'Flip-Flops', card, seed,
          stem: neg
            ? 'On an IEEE flip-flop symbol, what does a bubble at the dynamic triangle input indicate?'
            : 'On an IEEE edge-triggered flip-flop symbol, what does a dynamic triangle without a bubble indicate?',
          answer: neg ? 'Negative-edge triggering on 1-to-0 transitions' : 'Positive-edge triggering on 0-to-1 transitions',
          wrong: neg
            ? ['Positive-edge triggering on 0-to-1 transitions', 'Transparent level latching while C = 1', 'Asynchronous preset active regardless of C']
            : ['Negative-edge triggering on 1-to-0 transitions', 'Transparent level latching while C = 1', 'Asynchronous clear overriding disabled C'],
          explanation: `A bubble adjacent to the dynamic indicator designates negative-edge triggering; its absence designates positive-edge triggering.${pageNote(r.page)}`,
        });
      }
      case 'ff-skew':
        return question({
          kind: 'ff-skew', key: 'mux-hold', label: 'Flip-Flops', card, seed,
          stem: 'How can a positive-edge $D$ flip-flop preserve its bit without clock skew?',
          answer: 'Multiplexer feedback routing Q back into D',
          wrong: ['Clock gating disabling C via an external gate', 'Series inverter inserted before the clock pin', 'Direct preset and clear held active together'],
          explanation: `Clock gating delays gated clock pulses (clock skew); routing $Q$ back to $D$ via a multiplexer keeps the clock unperturbed.${pageNote(r.page)}`,
        });
      case 'ff-direct':
        return question({
          kind: 'ff-direct', key: 'async', label: 'Flip-Flops', card, seed,
          stem: 'How do active-low preset and clear pins initialize a $D$ flip-flop asynchronously?',
          answer: 'Logic 0 updates Q immediately without waiting for C',
          wrong: ['Logic 1 holds Q fixed until a rising edge on C', 'Pins act only while control C remains enabled', 'Logic 0 puts Q into transparent data tracking'],
          explanation: `Direct set (preset) and direct reset (clear) operate asynchronously; active-low bubbles trigger immediately at logic 0 without waiting for the clock.${pageNote(r.page)}`,
        });
      default:
        return null;
    }
  }

  function build(cards, opts = {}) {
    const { seed = 0, variant = 0, question } = opts;
    const list = (cards || []).filter((c) => c && c.rule && c.rule.kind === 'latch');
    const out = list.map((c) => buildCardQuestion(c, seed, variant, question)).filter(Boolean);
    const shift = out.length ? variant * 3 % out.length : 0;
    return [...out.slice(shift), ...out.slice(0, shift)];
  }

  /** Synthesizes deterministic typed sequential-logic problems without overlapping answers across variants. */
  function typed(cards, opts = {}) {
    const { seed = 0, variant = 0 } = opts;
    const list = (cards || []).filter((c) => c && c.rule && c.rule.kind === 'latch');
    if (!list.length) return [];
    const out = [];
    const srNor = list.find((c) => c.rule.subtype === 'sr-nor');
    const srNorUndef = list.find((c) => c.rule.subtype === 'sr-nor-undef');
    const srNand = list.find((c) => c.rule.subtype === 'sr-nand');
    const srNandUndef = list.find((c) => c.rule.subtype === 'sr-nand-undef');
    const ctrlSr = list.find((c) => c.rule.subtype === 'sr-ctrl');
    const dLatch = list.find((c) => c.rule.subtype === 'd-latch-trans');

    // Variant 0 evaluates Q = '1'; variant 1 evaluates Q = '0' so Quiz and Test never share '0'/'1'.
    if (variant % 2 === 0 && (srNor || dLatch)) {
      const card = dLatch && seed % 2 === 1 ? dLatch : (srNor || dLatch);
      const isD = card === dLatch;
      const ans = isD ? dLatchNext(0, 1, 1).q : srNorNext(0, 1, 0).q;
      const q = shape().make({
        badge: 'Type the Answer • Worked', skill: 'worked', form: 'truth',
        question: isD
          ? 'In a gated $D$ latch initially at $Q = 0$, what is output $Q$ after setting $C = 1$ and $D = 1$? Type 1 or 0.'
          : 'In a NOR $SR$ latch initially at $Q = 0$, $S = 1, R = 0$ is applied and then inputs return to $S = 0, R = 0$. What is $Q$? Type 1 or 0.',
        answer: String(ans),
        accept: [],
        explanation: `${isD ? 'When C = 1, Q tracks D = 1' : '(S = 1, R = 0) sets Q = 1, and (0, 0) holds Q = 1'}.${pageNote(card.rule.page)}`,
        source: `latch-typed|${variant}|${card.front}`,
        factKey: `w|latch-q-typed|v0|${isD ? 'd' : 'sr'}`,
        page: card.rule.page || card.page || null,
      });
      if (q) out.push(q);
    } else if (variant % 2 === 1 && (ctrlSr || srNand || srNor)) {
      const card = ctrlSr || srNand || srNor;
      const sub = card.rule.subtype;
      const ans = sub === 'sr-ctrl' ? controlledSrNext(1, 1, 0, 1).q : sub === 'sr-nand' ? srNandNext(1, 1, 0).q : srNorNext(1, 0, 1).q;
      const prompt = sub === 'sr-ctrl'
        ? 'In a controlled $SR$ latch storing $Q = 1$, what is $Q$ after applying $C = 1, S = 0, R = 1$? Type 1 or 0.'
        : sub === 'sr-nand'
          ? 'In an active-low NAND $\\overline{S}\\overline{R}$ latch storing $Q = 1$, what is $Q$ after applying $\\overline{S} = 1, \\overline{R} = 0$? Type 1 or 0.'
          : 'In a NOR $SR$ latch storing $Q = 1$, what is $Q$ after applying $S = 0, R = 1$? Type 1 or 0.';
      const q = shape().make({
        badge: 'Type the Answer • Worked', skill: 'worked', form: 'truth',
        question: prompt,
        answer: String(ans),
        accept: [],
        explanation: `Applying the reset input drives output Q to ${ans}.${pageNote(card.rule.page)}`,
        source: `latch-typed|${variant}|${card.front}`,
        factKey: `w|latch-q-typed|v1|${sub}`,
        page: card.rule.page || card.page || null,
      });
      if (q) out.push(q);
    }

    // Forbidden 2-bit input pair: '11' for NOR (variant 0) vs '00' for NAND (variant 1).
    const forbidCard = variant % 2 === 0 ? (srNorUndef || srNor) : (srNandUndef || srNand);
    if (forbidCard) {
      const isNor = forbidCard === srNorUndef || forbidCard === srNor;
      const bits = isNor ? '11' : '00';
      const q = shape().make({
        badge: 'Type the Answer • Worked', skill: 'worked', form: 'bits',
        question: isNor
          ? 'Write the 2-bit input pair SR (2 bits, S first then R) that places a basic NOR $SR$ latch into its undefined state.'
          : 'Write the 2-bit input pair $\\overline{S}\\overline{R}$ (2 bits, S first then R) that places a basic NAND latch into its undefined state.',
        answer: bits,
        accept: [],
        explanation: `${isNor ? 'Applying S = 1, R = 1 drives both NOR outputs to 0 (undefined)' : "Applying S' = 0, R' = 0 drives both NAND outputs to 1 (undefined)"}.${pageNote(forbidCard.rule.page)}`,
        source: `latch-typed|${variant}|${forbidCard.front}`,
        factKey: `w|latch-forbid-typed|${isNor ? 'nor' : 'nand'}`,
        page: forbidCard.rule.page || forbidCard.page || null,
      });
      if (q) out.push(q);
    }

    return out;
  }

  const api = { read, build, typed, srNorNext, srNandNext, controlledSrNext, dLatchNext };
  PDFStudy.workedLatches = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
