/**
 * List Questions: a slide's labelled list asked as a choice between its members and the members of its sibling
 * lists (the lists under the other labels of the same heading on the same slide):
 *   NOT       Which of these is NOT listed under "Practical blocks — Head"?   3 members, 1 member of "— Abdomen"
 *   belongs   Which of these is listed under "Practical blocks — Head"?       1 member, 3 members of the siblings
 * The asked list holds at least MIN_MEMBERS short items. An outsider comes only from a sibling list, and only when no
 * list the scope prints under the asked label (on any slide) holds it or a word of it, so the key says what the
 * source says. Options are short names of one shape (no "Label: value" lines, no sentences).
 *   candidates(cards, { seed }) -> [question]
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const shuffle = (...a) => dep('stemDistractors', './stem-distractors.js').deterministicShuffle(...a);
  const qf = () => dep('quizFacts', './quiz-facts.js');
  const subjects = () => dep('quizSubjects', './quiz-subjects.js');

  const MIN_MEMBERS = 4;
  const MAX_ITEM_WORDS = 6;
  const LENGTH_TELL_RATIO = 2.2; // an outsider far longer or shorter than the members stands out
  const LENGTH_TELL_CHARS = 14;
  const PREPOSITION_RE = /^(?:in|on|at|for|with|without|during|after|before|outside|inside|under|from|within)\b/i;

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = (s) => String(s || '').split(/\s+/).filter(Boolean);
  /** The list a card's back holds ("• Cornual Nerve Block\n• Auriculopalpebral"), or [] when it is not a bullet list. */
  function itemsOf(card) {
    const lines = String(card.back || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2 || !lines.every((l) => /^•\s*\S/.test(l))) return [];
    const items = lines.map((l) => l.replace(/^•\s*/, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/(\S)\s+\*([^*]+)\*/g, '$1 ($2)')
      .replace(/\*+/g, '')
      .replace(/\s+/g, ' ').trim());
    // Short names only: a "Label: value" line, a sentence or a bracketed note is a point, not a member.
    if (items.some((x) => words(x).length > MAX_ITEM_WORDS || /[:;.!?]$|:\s/.test(x) || /^\(/.test(x))) return [];
    return items;
  }

  /** "Local Blocks – Practical Blocks — Head" -> { head: "Local Blocks – Practical Blocks", label: "Head" } */
  function split(front) {
    const parts = String(front || '').split(/\s+—\s+/);
    return parts.length >= 2 ? { head: parts.slice(0, -1).join(' — ').trim(), label: parts[parts.length - 1].trim() } : null;
  }

  const sameLength = (a, members) => {
    const longest = Math.max(...members.map((m) => m.length));
    const shortest = Math.min(...members.map((m) => m.length));
    return a.length <= Math.max(longest * LENGTH_TELL_RATIO, longest + LENGTH_TELL_CHARS) && a.length * LENGTH_TELL_RATIO >= shortest;
  };

  function candidates(cards, opts = {}) {
    const seed = opts.seed || 0;
    const lists = [];
    for (const card of cards || []) {
      if (!card || card.sourceKind !== 'label') continue;
      const parts = split(card.front);
      const items = parts ? itemsOf(card) : [];
      if (items.length) lists.push({ card, ...parts, items, page: card.pageNumber || card.page || null });
    }
    // Everything the scope lists under each label: an outsider must be in none of them.
    const underLabel = new Map();
    for (const l of lists) underLabel.set(norm(l.label), [...(underLabel.get(norm(l.label)) || []), ...l.items]);
    const out = [];
    for (const asked of lists.filter((l) => l.items.length >= MIN_MEMBERS)) {
      if (subjects() && subjects().isGenericHeading(asked.head, {}) && (PREPOSITION_RE.test(asked.label) || subjects().isGenericHeading(asked.label, {}))) continue;
      const siblings = lists.filter((l) => l !== asked && l.page === asked.page && norm(l.head) === norm(asked.head) && norm(l.label) !== norm(asked.label));
      const listed = underLabel.get(norm(asked.label)) || asked.items;
      const listedStems = new Set(listed.flatMap((x) => qf().contentStems(x)));
      const outsiders = [...new Map(siblings.flatMap((l) => l.items).map((x) => [norm(x), x])).values()]
        .filter((x) => !qf().contentStems(x).some((w) => listedStems.has(w)) && sameLength(x, asked.items));
      if (!outsiders.length) continue;
      const where = `"${asked.head} — ${asked.label}"`;
      const source = `${asked.card.front}: ${String(asked.card.back).replace(/\s*\n\s*/g, ' ')}`;
      const extra = {
        skill: 'definition', category: 'List', subject: asked.head, source, page: asked.page, pageNumber: asked.page,
      };
      const membersShown = shuffle(asked.items, asked.card.front, seed).slice(0, 3);
      const outsider = shuffle(outsiders, `${asked.card.front}|out`, seed)[0];
      const notStem = `Which item is NOT listed under ${where}?`;
      out.push({
        type: 'multiple_choice', badge: 'Multiple Choice • List', question: notStem,
        options: shuffle([outsider, ...membersShown], notStem, seed), answer: outsider,
        explanation: `${where} lists ${asked.items.join(', ')} (slide ${asked.page}); ${outsider} is listed under "${asked.head} — ${siblings.find((l) => l.items.includes(outsider)).label}".`,
        factKey: `l|not|${norm(asked.card.front)}`, ...extra,
      });
      if (outsiders.length >= 3) {
        const member = shuffle(asked.items, `${asked.card.front}|in`, seed)[0];
        const wrong = shuffle(outsiders, `${asked.card.front}|outs`, seed).slice(0, 3);
        const inStem = `Which item is listed under ${where}?`;
        out.push({
          type: 'multiple_choice', badge: 'Multiple Choice • List', question: inStem,
          options: shuffle([member, ...wrong], inStem, seed), answer: member,
          explanation: `${where} lists ${asked.items.join(', ')} (slide ${asked.page}); the others are listed under its other labels.`,
          factKey: `l|in|${norm(asked.card.front)}`, ...extra,
        });
      }
    }
    return out;
  }

  const TOPIC_SHORTHAND_RE = /\+\/-|\bw\/|>>|<<|\b[12]°|\baka\b|[…]|:\s*$/i;
  const TOPIC_BAD_OPEN_RE = /^(?:pros|cons|it|they|this|these|those|he|she|also|see|note|remember|e\.g\.|i\.e\.)\b/i;
  const TOPIC_ASPECT_RE = /^(?:anesthesia|analgesia|technique|clinical\s+signs?|treatment|pathogenesis|pathology|prevention|diagnosis|complications?|biosecurity|prognosis|etiology|in\s+vivo|outside\s+of|renal\s+disease|tick\s+vectors?|outer\s+surface)/i;
  const isSubsetStems = (a, b) => {
    const [small, large] = a.size <= b.size ? [a, b] : [b, a];
    if (!small.size) return false;
    for (const w of small) if (!large.has(w)) return false;
    return true;
  };

  const HEAD_TELL_SAME = 3;

  /** Last content word stem of an option label, used to catch 3-same vs 1-other head-noun tells. */
  const headStemOf = (label) => {
    const stems = qf().contentStems(String(label || '').replace(/\([^)]*\)/g, ''));
    return stems.length ? stems[stems.length - 1] : '';
  };

  function hasHeadTell(answer, wrongs) {
    if (wrongs.length < HEAD_TELL_SAME) return false;
    const ansHead = headStemOf(answer);
    const wHeads = wrongs.map(headStemOf);
    return Boolean(wHeads[0]) && wHeads.every((h) => h === wHeads[0]) && ansHead !== wHeads[0];
  }

  /** Clean single-line clinical/topic MCQs from deck list & concrete label cards lacking prose peers. */
  function topicQuestions(scope, opts = {}) {
    if (!scope || !scope.isDeck) return [];
    const sn = dep('stemNoise', './stem-noise.js');
    const seed = opts.seed || 0;
    const byEntity = new Map();
    for (const c of scope.allCards || []) {
      if (!c || c.table || (c.sourceKind !== 'list' && c.sourceKind !== 'label')) continue;
      let rawEntity = '';
      if (c.sourceKind === 'list') {
        const m = String(c.front || '').match(/^What are the key points of "([^"]+)"\??$/i);
        if (!m) continue;
        rawEntity = m[1].trim();
      } else {
        const parts = split(c.front);
        if (!parts) continue;
        if (subjects() && subjects().isGenericHeading(parts.head, scope)) {
          if (subjects().isGenericHeading(parts.label, scope) || /^(?:pros|cons|notes|summary|other|review)$/i.test(parts.label)) continue;
          rawEntity = parts.label;
        } else if (TOPIC_ASPECT_RE.test(parts.label)) {
          rawEntity = parts.head;
        } else {
          continue;
        }
      }
      const display = rawEntity.replace(/\s*\(aka\s+[^)]+\)/i, '').replace(/\s+/g, ' ').trim();
      if (display.length < 6 || display.length > 36 || words(display).length > 5 || !/^[A-Z]/.test(display)) continue;
      if (PREPOSITION_RE.test(display) || /[:;.!?]$|^\(/.test(display) || /^(?:a|an|the|caused|used|when|if|also)\b/i.test(display)) continue;
      if (subjects() && subjects().isGenericHeading(display, scope)) continue;
      if (sn && sn.isExampleTalk(display)) continue;
      const ansStems = qf().contentStems(display);
      if (!ansStems.length) continue;
      if (scope.counts && display.split(/\s+/).some((tok) => /^[A-Za-z]{4,}$/.test(tok) && !scope.counts.has(tok.toLowerCase()))) continue;
      const lines = String(c.back || '').split('\n').map((l) => l.replace(/^[•\-–]\s*/, '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*+/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
      for (const line of lines) {
        if (line.length < 24 || line.length > 120 || words(line).length < 5) continue;
        if (TOPIC_SHORTHAND_RE.test(line) || TOPIC_BAD_OPEN_RE.test(line)) continue;
        if (sn && (sn.hasExtractionDebris(line) || sn.hasUnresolvedReference(line))) continue;
        const lineSet = new Set(qf().contentStems(line));
        if (lineSet.size < 4 || ansStems.some((w) => lineSet.has(w))) continue;
        const k = norm(display);
        const entry = byEntity.get(k) || { display, stems: new Set(ansStems), items: [] };
        entry.items.push({ line, lineSet, source: `${c.front}: ${line}`, page: c.pageNumber || c.page || null });
        byEntity.set(k, entry);
      }
    }
    const entities = [...byEntity.values()];
    if (entities.length < 4) return [];
    const out = [];
    for (const ent of entities) {
      const pool = entities.filter((o) => {
        if (o === ent) return false;
        if (isSubsetStems(o.stems, ent.stems)) return false;
        const gap = Math.abs(o.display.length - ent.display.length);
        return gap <= 8;
      });
      if (pool.length < 3) continue;
      for (const item of ent.items) {
        const cleanPool = pool.filter((o) => ![...o.stems].some((w) => item.lineSet.has(w)) && !(scope.claims && scope.claims.says(o.display, item.line)));
        if (cleanPool.length < 3) continue;
        const picked = shuffle(cleanPool, `${ent.display}|${item.line}`, seed).slice(0, 3).map((o) => o.display);
        const lens = [ent.display, ...picked].map((s) => s.length);
        if (Math.max(...lens) - Math.min(...lens) > 9) continue;
        if (hasHeadTell(ent.display, picked)) continue;
        const optsList = [ent.display, ...picked];
        const stem = `Which concept or procedure matches this finding?\n"${item.line}"`;
        out.push({
          type: 'multiple_choice', badge: 'Multiple Choice • Fact', question: stem,
          options: shuffle(optsList, stem, seed), answer: ent.display,
          explanation: `${ent.display}: ${item.line}.`,
          factKey: `lt|${norm(ent.display)}|${norm(item.line)}`,
          source: item.source, subject: ent.display, page: item.page, pageNumber: item.page,
        });
        break;
      }
    }
    return out;
  }

  const api = { candidates, itemsOf, topicQuestions };
  PDFStudy.listQuestions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
