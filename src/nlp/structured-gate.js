/**
 * Structured Gate: which of the questions that slide-quiz.js and block-quiz.js build may be asked, and in
 * what form. Those builders read a deck's definitions and lecture Q&A, or a book's theorem blocks; this
 * module only keeps or reshapes what they return:
 *   - a question with a link in it, a "define the term" prompt for something that is not a term or whose
 *     definition contains the term or points outside itself, or a reveal with no real answer is dropped
 *   - a question with filler or recognition debris in its stem or answer (quiz-content.js) is dropped
 *   - a lecture question that could only be revealed becomes multiple choice when the lecturer's answers
 *     to questions of the same kind ("How is X treated?" / "How is Y treated?") can stand beside it
 *   - every True/False they build keeps or swaps a sibling's part, and is tagged as such
 *
 * gate(built, { isTerm, counts, seedOffset }) -> questions
 *   isTerm(term)  the scope's own term test; counts: quizContent.wordCounts of the whole scope
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const content = () => dep('quizContent', './quiz-content.js');
  const qf = () => dep('quizFacts', './quiz-facts.js');
  const os = () => dep('optionSets', './option-sets.js');
  const shuffle = (...a) => dep('stemDistractors', './stem-distractors.js').deterministicShuffle(...a);

  const URL_RE = /https?:\/\/|www\.[a-z]/i;
  const MIN_REVEAL_ANSWER_CHARS = 12;
  const MAX_STEM_BODY_CHARS = 280;
  const BULLET_GLYPH_RE = /[•▪◦‣■□●○◆►▸·]|(?:^|\n)\s*[-*–]\s+\S/;
  const NOTE_SEPARATOR_RE = /\s(?:-|=|->|→)\s/g;

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sn = () => dep('stemNoise', './stem-noise.js');
  const mt = () => dep('mathText', './math-text.js');

  /** Splits text into sentences without breaking inside $...$ math spans. */
  function splitSentencesSafe(text) {
    const parts = String(text || '').split(/(?<=[.!?])\s+(?=[A-Z$"(])/);
    const out = [];
    for (const part of parts) {
      const open = out.length && (out[out.length - 1].replace(/\\\$/g, '').match(/\$/g) || []).length % 2 === 1;
      if (open) out[out.length - 1] += ` ${part}`;
      else out.push(part);
    }
    return out;
  }

  /**
   * Trims a multi-sentence theorem/block stem when PDF grouping appended unrelated trailing prose
   * pushing it past 280 chars or introducing prose-as-math debris.
   */
  function trimBlockQuestion(q) {
    if (!q || q.type !== 'multiple_choice' || q.skill !== 'theorem') return q;
    const match = String(q.question || '').match(/^([^\n]+\n)"([\s\S]*)"\s*$/);
    if (!match) return q;
    const body = match[2];
    const noise = sn();
    const needsTrim = body.length > MAX_STEM_BODY_CHARS || (noise && noise.hasExtractionDebris(body));
    if (!needsTrim) return q;
    const sents = splitSentencesSafe(body);
    if (sents.length < 2) return q;
    let trimmed = '';
    for (const sent of sents) {
      const next = trimmed ? `${trimmed} ${sent}` : sent;
      if (next.length > MAX_STEM_BODY_CHARS || (noise && noise.hasExtractionDebris(sent))) break;
      if (mt() && !mt().isBalanced(next)) break;
      trimmed = next;
    }
    if (!trimmed || trimmed.length < 60 || trimmed === body) return q;
    const escape = (s) => s.replace(body, trimmed);
    return {
      ...q,
      question: `${match[1]}"${trimmed}"`,
      source: q.source === body ? trimmed : escape(String(q.source || '')),
      explanation: escape(String(q.explanation || '')),
    };
  }

  /** slide-quiz and block-quiz build every True/False by keeping or swapping a sibling's part. */
  function tagSwap(q) {
    const swapped = q.type === 'true_false' && (q.options || []).join('|') === 'True|False';
    return swapped ? { ...q, construction: 'sibling_swap' } : q;
  }

  /**
   * A structured question is dropped when its answer is a link, when a "define the term" prompt names
   * something that is not a term ("Lameness is the 3rd most"), or when a self-graded lecture question
   * has no real answer to reveal.
   */
  function isSound(q, acceptTerm) {
    if (URL_RE.test(String(q.answer)) || URL_RE.test(String(q.question))) return false;
    if (q.type !== 'reveal') return true;
    const answer = String(q.answer || '').trim();
    if (answer.length < MIN_REVEAL_ANSWER_CHARS || /\?\s*$/.test(answer)) return false;
    if (q.badge !== 'Define the Term') return true;
    const term = (String(q.question).match(/"([^"]+)"/) || [])[1];
    return Boolean(term) && acceptTerm(term);
  }

  /**
   * Filler or recognition debris in the stem or answer, or a "define the term" prompt whose definition
   * contains the term itself or points outside itself ("Hemorrhage and edema are a space-occupying lesion").
   */
  function isFiller(q, counts) {
    const C = content();
    const noise = sn();
    const first = String(q.question || '').split('\n')[0];
    const body = String(q.question || '').slice(first.length);
    const stemQuoted = String(q.question || '').match(/\n"([\s\S]*)"\s*$/);
    const stemBody = stemQuoted ? stemQuoted[1] : (body || first).trim();
    const answer = Array.isArray(q.answer) ? q.answer.join(' ') : String(q.answer || '');
    const isLectureQ = q.badge === 'Lecture Question';
    if (stemBody.length > 300 || (!isLectureQ && BULLET_GLYPH_RE.test(stemBody))) return true;
    const stripped = stemBody.replace(/\$[^$\n]+\$/g, ' ').replace(/`[^`]*`/g, ' ');
    if (!isLectureQ && (stripped.match(NOTE_SEPARATOR_RE) || []).length >= 2) return true;
    if (noise && (noise.hasExtractionDebris(stemBody) || noise.isExampleTalk(stemBody))) return true;
    if (C.isFillerText(body || first) || (q.type !== 'true_false' && C.isFillerText(answer))) return true;
    if (C.isGarbled(`${body} ${answer}`, counts)) return true;
    if (q.badge !== 'Define the Term') return false;
    const term = (first.match(/"([^"]+)"/) || [])[1] || '';
    return !qf().isStandalone(answer) || Boolean(term && new RegExp(`\\b${escapeRe(term)}`, 'i').test(answer));
  }

  /**
   * A lecture question that slide-quiz.js could only ask as "reveal the answer" becomes multiple choice
   * when the lecturer's answers to other questions of the same kind can stand beside its own answer:
   * nearest slides first, comparable length.
   */
  function withLectureChoices(questions, seedOffset) {
    const isLecture = (q) => q.badge === 'Lecture Question' && q.type !== 'true_false';
    const oneLine = (q) => qf().isStandalone(String(q.answer || ''));
    // An answer that repeats a word of its own question would be picked for that word alone.
    const echoes = (q) => {
      const asked = new Set(qf().contentStems(String(q.question).split('\n')[0]));
      return qf().contentStems(q.answer).some((w) => asked.has(w));
    };
    const answered = questions.filter((q) => isLecture(q) && oneLine(q));
    // Only the answer to a question of the same kind ("How is X treated?" beside "How is Y treated?") is
    // the same kind of thing; the answer to any other lecture question would be a give-away.
    const frame = dep('factQuestions', './fact-questions.js').sameFrame;
    const distance = (a, q) => Math.abs((a.page || 0) - (q.page || 0));
    return questions.map((q) => {
      if (!isLecture(q) || q.type !== 'reveal' || !oneLine(q) || echoes(q)) return q;
      const others = answered.filter((o) => o !== q && frame(q.question, o.question)).sort((a, b) => distance(a, q) - distance(b, q));
      const set = os().statementSet(q.answer, others.map((o) => o.answer));
      if (!set) return q;
      return { ...q, type: 'multiple_choice', answer: set.answer, options: shuffle([set.answer, ...set.distractors], q.question, seedOffset) };
    });
  }

  function gate(built, ctx) {
    const cleaned = (built || []).map(trimBlockQuestion);
    const kept = cleaned.filter((q) => isSound(q, ctx.isTerm) && !isFiller(q, ctx.counts));
    return withLectureChoices(kept, ctx.seedOffset).map(tagSwap);
  }

  const api = { gate, isSound, isFiller, withLectureChoices, tagSwap };
  PDFStudy.structuredGate = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
