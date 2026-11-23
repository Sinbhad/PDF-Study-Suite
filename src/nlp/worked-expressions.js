/**
 * Worked Expressions: "What is the value of `7 <= 3 + 4`?" for a programming section whose table lists the
 * relational operators and shows an assignment between two values as an error (relational rule cards,
 * rule-cards.js). The key is computed by code-expr.js; the options are always true, false, the compile error and a run-time error, so
 * the student has to evaluate the expression. Pure and DOM-free.
 *   build(cards, { seed, variant, question }) -> [question]   (question: worked-questions.js's finisher)
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const ce = () => dep('codeExpr', './code-expr.js');
  const hash = (s) => dep('workedQuestions', './worked-questions.js').hash(s);

  // Short labels: an option much longer than the others is a tell
  const ERROR = 'compile error';
  const RUNTIME = 'run-time error';
  const PER_SET = 2;
  const pageNote = (page) => (page ? ` (p. ${page})` : '');

  /** "a OP b + c" with small numbers, true or false as `want` says. */
  function instance(op, want, salt) {
    for (let k = 0; k < 40; k++) {
      const h = hash(`${salt}|${k}`);
      const a = 2 + (h % 8);
      const b = 1 + ((h >>> 4) % 6);
      const c = 1 + ((h >>> 8) % 6);
      const sign = (h >>> 12) & 1 ? '+' : '-';
      const expr = `${a} ${op} ${b} ${sign} ${c}`;
      if (ce().evaluate(expr) === want) return expr;
    }
    return null;
  }

  function findPage(lines, re, fallback) {
    if (Array.isArray(lines)) {
      const hit = lines.find((l) => l && l.pageNumber && re.test(String(l.text || '')));
      if (hit) return hit.pageNumber;
    }
    return fallback || null;
  }

  /** Classifies a relation schema's normal-form violation from its columns, keys, FDs, and cell atomicity. */
  function classifyViolation(schema) {
    if (schema.multivalued) return '1NF';
    const pk = schema.pk || [];
    const prime = new Set(schema.candidateKeys.flat());
    for (const fd of schema.fds || []) {
      const isSuperkey = schema.candidateKeys.some((ck) => ck.every((k) => fd.det.includes(k)));
      if (isSuperkey) continue;
      if (pk.length > 1 && fd.det.length < pk.length && fd.det.every((a) => pk.includes(a)) && !fd.dep.every((a) => prime.has(a))) {
        return '2NF';
      }
      if (!fd.det.some((a) => pk.includes(a)) && !fd.dep.every((a) => prime.has(a))) return '3NF';
      return 'BCNF';
    }
    return 'BCNF';
  }

  /** Recognizes relational DB dependency, key, normal-form, and anomaly rules from parsed textbook prose. */
  function readRelational({ text, lines, startPage } = {}) {
    const t = String(text || '');
    const basePage = startPage || (lines && lines[0] && lines[0].pageNumber) || null;
    const out = [];
    const pushCard = (subtype, front, back, re) => {
      const page = findPage(lines, re, basePage);
      out.push({
        front, back, category: 'Rule', kind: 'rule', sourceKind: 'rule', page,
        rule: { kind: 'db', subtype, page, statement: back },
      });
    };
    if (/decomposition\s+rule/i.test(t) && /union\s+rule/i.test(t)) {
      pushCard('fd-union', 'Functional dependency union rule',
        'If A -> B and A -> C both hold, then the union rule gives A -> (B, C).',
        /union\s+rule/i);
      pushCard('fd-decomp', 'Functional dependency decomposition rule',
        'A -> (B, C) splits on the right into A -> B and A -> C, whereas composite determinants on the left never split.',
        /decomposition\s+rule/i);
    }
    if (/determinant\s+is\s+unique/i.test(t) && /\bcandidate\s+key\b/i.test(t)) {
      pushCard('det-key', 'Determinant uniqueness and candidate keys',
        'A determinant has unique values across all rows only when it is a candidate key (determines every other column).',
        /determinant\s+is\s+unique/i);
    }
    if (/\b1NF\b|\bfirst\s+normal\s+form\b/i.test(t) && /\b2NF\b|\bsecond\s+normal\s+form\b/i.test(t)) {
      pushCard('nf-1nf', 'First Normal Form atomicity rule',
        'Every cell of a 1NF relation holds a single atomic value rather than multi-valued lists.',
        /\b1NF\b|first\s+normal\s+form/i);
      pushCard('nf-2nf', 'Second Normal Form partial-dependency rule',
        'A 2NF relation allows no non-key attribute to depend functionally on only a subset of a composite primary key.',
        /\b2NF\b|second\s+normal\s+form/i);
    }
    if (/\b3NF\b|\bthird\s+normal\s+form\b/i.test(t) && /\bBCNF\b|\bBoyce-Codd\b/i.test(t)) {
      pushCard('nf-3nf', 'Third Normal Form transitive-dependency rule',
        'A 3NF relation eliminates transitive dependencies in which one non-key column determines another.',
        /\b3NF\b|third\s+normal\s+form/i);
      pushCard('nf-bcnf', 'Boyce-Codd Normal Form requirement',
        'A relation is in BCNF when every determinant is a candidate key.',
        /\bBCNF\b|\bBoyce-Codd\b/i);
    }
    if (/\bdeletion\s+anomaly\b/i.test(t) && /\binsertion\s+anomaly\b/i.test(t) && /\bupdate\s+anomaly\b/i.test(t)) {
      pushCard('anom-del', 'Deletion anomaly condition',
        'Deleting one entity row inadvertently removes the sole stored fact about another entity.',
        /deletion\s+anomaly/i);
      pushCard('anom-ins', 'Insertion and update anomaly conditions',
        'Unnormalized relations either prevent inserting an independent entity without a dummy key or require redundant multi-row updates.',
        /insertion\s+anomaly|update\s+anomaly/i);
    }
    return out;
  }

  function buildDbQuestions(cards, seed, variant, question) {
    const out = [];
    for (const card of cards) {
      const r = card.rule;
      switch (r.subtype) {
        case 'fd-union':
        case 'fd-decomp': {
          const askUnion = r.subtype === 'fd-union';
          const vars = askUnion
            ? (variant % 2 === 0 ? ['P', 'Q', 'R', 'S'] : ['A', 'B', 'C', 'D'])
            : (variant % 2 === 0 ? ['W', 'X', 'Y', 'Z'] : ['K', 'L', 'M', 'N']);
          const [a, b, c, d] = vars;
          out.push(question({
            kind: 'db-fd', key: `${r.subtype}|${a}${b}${c}${d}`, label: 'Dependencies', card, seed,
            stem: askUnion
              ? `If functional dependencies $${a} \\to ${b}$ and $${a} \\to ${c}$ hold, which dependency follows by the union rule?`
              : `Given functional dependencies $${a} \\to (${b}, ${c})$ and $(${b}, ${d}) \\to ${c}$, which dependency validly follows?`,
            answer: askUnion
              ? `$${a} \\to (${b}, ${c})$`
              : `$${a} \\to ${b}$`,
            wrong: askUnion
              ? [`$(${b}, ${c}) \\to ${a}$`, `$${b} \\to ${c}$`, `$${c} \\to (${a}, ${b})$`]
              : [`$${b} \\to ${c}$`, `$${d} \\to ${c}$`, `$${b} \\to ${a}$`],
            explanation: `${askUnion ? 'By the union rule, shared determinants combine on the right' : 'Decomposition splits attributes only on the right-hand side, never on a composite left-hand determinant'}${pageNote(r.page)}.`,
          }));
          break;
        }
        case 'det-key': {
          out.push(question({
            kind: 'db-key', key: `det|${variant % 2}`, label: 'Keys', card, seed,
            stem: variant % 2 === 0
              ? 'Relation $R(K, A, D, M)$ satisfies $K \\to (A, D, M)$ and $D \\to M$. Why may values of $D$ repeat across rows?'
              : 'In relation $R(K, A, D, M)$ where $K \\to (A, D, M)$ and $D \\to M$, which attribute is a candidate key?',
            answer: variant % 2 === 0
              ? 'Column $D$ determines only $M$, not all attributes'
              : 'Attribute $K$ (determines every other column)',
            wrong: variant % 2 === 0
              ? ['Column $D$ breaks 1NF atomicity across entries', 'Column $K$ fails to determine all non-key fields', 'Column $M$ serves as the composite primary key']
              : ['Attribute $D$ (determines column $M$)', 'Attribute $M$ (only a dependent column)', 'Attribute pair $(D, M)$ (only non-key fields)'],
            explanation: `A determinant is unique in a relation only when it determines every other column (candidate key): here $K$ does, whereas $D$ determines only $M$${pageNote(r.page)}.`,
          }));
          break;
        }
        case 'nf-1nf':
        case 'nf-2nf':
        case 'nf-3nf': {
          const ruleLabel = {
            '1NF': 'Atomic single-valued entries',
            '2NF': 'Full-composite attribute dependence',
            '3NF': 'Direct non-key independence',
            BCNF: 'Superkey left-hand requirement',
          };
          const schemaBySub = {
            'nf-1nf': {
              key: '1nf',
              schema: { cols: ['ID', 'Name', 'Phones'], pk: ['ID'], candidateKeys: [['ID']], multivalued: true, fds: [] },
              stem: 'A table stores multiple phone numbers separated by commas inside one cell of row `ID = 400`. Which relational design rule fails?',
              explain: 'Multiple values inside a single cell violate 1NF (First Normal Form) atomicity',
            },
            'nf-2nf': {
              key: '2nf',
              schema: { cols: ['Order', 'SKU', 'Desc'], pk: ['Order', 'SKU'], candidateKeys: [['Order', 'SKU']], multivalued: false, fds: [{ det: ['SKU'], dep: ['Desc'] }] },
              stem: 'Relation `ORDER_ITEM(Order, SKU, Desc)` has multi-column primary key `(Order, SKU)` and link `SKU -> Desc`. Which relational design rule fails?',
              explain: 'A non-key attribute (Desc) depends on only part of the composite primary key (SKU), violating 2NF',
            },
            'nf-3nf': {
              key: '3nf',
              schema: { cols: ['Equip', 'Dept', 'Building'], pk: ['Equip'], candidateKeys: [['Equip']], multivalued: false, fds: [{ det: ['Dept'], dep: ['Building'] }] },
              stem: 'Relation `ASSET(Equip, Dept, Building)` has primary key `Equip` and chain `Equip -> Dept -> Building`. Which relational design rule fails?',
              explain: 'A non-key attribute Building depends transitively on primary key Equip via non-key Dept, violating 3NF',
            },
          };
          const chosen = schemaBySub[r.subtype];
          const fail = classifyViolation(chosen.schema);
          const allForms = ['1NF', '2NF', '3NF', 'BCNF'];
          out.push(question({
            kind: 'db-nf', key: chosen.key, label: 'Normal Forms', card, seed,
            stem: chosen.stem,
            answer: ruleLabel[fail],
            wrong: allForms.filter((f) => f !== fail).map((f) => ruleLabel[f]),
            explanation: `${chosen.explain}${pageNote(r.page)}.`,
          }));
          break;
        }
        case 'nf-bcnf': {
          const schema = {
            cols: ['Stu', 'Maj', 'Adv'],
            pk: ['Stu', 'Maj'],
            candidateKeys: [['Stu', 'Maj'], ['Stu', 'Adv']],
            multivalued: false,
            fds: [{ det: ['Adv'], dep: ['Maj'] }],
          };
          const fail = classifyViolation(schema);
          const ruleLabel = {
            '1NF': 'Atomic single-valued entries',
            '2NF': 'Full-composite attribute dependence',
            '3NF': 'Direct non-key independence',
            BCNF: 'Superkey left-hand requirement',
          };
          out.push(question({
            kind: 'db-bcnf', key: 'bcnf', label: 'Normal Forms', card, seed,
            stem: 'In relation `ADVISE(Student, Major, Advisor)` with candidate keys `(Student, Major)` and `(Student, Advisor)` plus link `Advisor -> Major`, which relational design rule fails?',
            answer: ruleLabel[fail],
            wrong: ['1NF', '2NF', '3NF'].map((f) => ruleLabel[f]),
            explanation: `Advisor is a determinant of Major but is not a candidate key, so BCNF is violated even though Major is prime${pageNote(r.page)}.`,
          }));
          break;
        }
        case 'anom-del':
        case 'anom-ins': {
          const isDel = r.subtype === 'anom-del';
          const askIns = !isDel && variant % 2 === 0;
          const key = isDel ? 'del' : askIns ? 'ins' : 'upd';
          const stem = isDel
            ? 'Removing the last student row assigned to `Dr. Reed` in an unnormalized table also erases `Dr. Reed`\'s office phone. Which problem occurs?'
            : askIns
              ? 'A database cannot store a newly hired advisor until at least one student is enrolled with that advisor. Which problem occurs?'
              : 'Changing one advisor\'s office number in an unnormalized table requires editing five separate rows or risking mismatch. Which problem occurs?';
          const answer = isDel ? 'Deletion anomaly' : askIns ? 'Insertion anomaly' : 'Update anomaly';
          const wrongs = ['Deletion anomaly', 'Insertion anomaly', 'Update anomaly', 'Domain anomaly'];
          out.push(question({
            kind: 'db-anomaly', key, label: 'Anomalies', card, seed,
            stem,
            answer,
            wrong: wrongs.filter((w) => w !== answer),
            explanation: `${answer}: ${card.back}${pageNote(r.page)}.`,
          }));
          break;
        }
        default:
          break;
      }
    }
    return out.filter(Boolean);
  }

  function build(cards, opts) {
    const { seed = 0, variant = 0, question } = opts;
    const dbCards = (cards || []).filter((c) => c.rule && c.rule.kind === 'db');
    const dbQs = buildDbQuestions(dbCards, seed, variant, question);
    const ruled = (cards || []).filter((c) => c.rule && c.rule.kind === 'relational' && c.rule.assignmentError);
    const card = ruled[0];
    if (!card) return dbQs;
    // The assignment question comes from the card about the error (a flag on one card leaves the other's questions)
    const errorCard = ruled.find((c) => c !== card) || card;
    const { ops, page, assignmentError } = card.rule;
    const out = [];
    // Four options, as every choice question has: true, false and the two failures (only the compile error is ever
    // right). The practice test leads with the assignment instead of a comparison.
    const extra = [RUNTIME];
    for (let i = 0; i < PER_SET; i++) {
      const salt = `rel|${seed}|${variant}|${i}`;
      const o = ops[(hash(salt) + i) % ops.length];
      const want = (hash(`${salt}|want`) + i + variant) % 2 === 0;
      const expr = instance(o.op, want, salt);
      if (!expr) continue;
      const value = ce().evaluate(expr);
      const [left, right] = expr.split(` ${o.op} `);
      out.push(question({
        kind: 'relational', key: expr, label: 'Evaluate', card, seed,
        stem: `What is the value of the expression \`${expr}\`?`,
        answer: String(value), wrong: [String(!value), ERROR, ...extra],
        explanation: `${right} is ${ce().arithmetic(right)}, and ${o.op} tests “${o.meaning.toLowerCase()}”${pageNote(page)}: ${left} ${o.op} ${ce().arithmetic(right)} is ${value}.`,
      }));
    }
    // An assignment between two values, as the section's table shows it: it does not compile
    const a = 2 + (hash(`asg|${seed}|${variant}`) % 7);
    const b = 2 + (hash(`asg2|${seed}|${variant}`) % 4);
    const expr = `${a * b} = ${a} * ${b}`;
    if (ce().evaluate(expr) === 'error') {
      out.push(question({
        kind: 'relational-error', key: expr, label: 'Evaluate', card: errorCard, seed,
        stem: `What is the value of the expression \`${expr}\`?`,
        answer: ERROR, wrong: ['true', 'false', ...extra],
        explanation: `A single = assigns a value; it does not compare. The section's table shows \`${assignmentError.expr}\` as an error${assignmentError.note ? `: “${assignmentError.note}”` : ''}${pageNote(assignmentError.page)}.`,
      }));
    }
    const kept = out.filter(Boolean);
    const relQs = variant % 2 ? [...kept.slice(-1), ...kept.slice(0, -1)] : kept;
    return [...relQs, ...dbQs];
  }

  const api = { build, readRelational, classifyViolation };
  PDFStudy.workedExpressions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
