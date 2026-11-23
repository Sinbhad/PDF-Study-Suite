/**
 * Hybrid Extractive Summarizer (TextRank + LexRank + Luhn + TF-IDF + MMR)
 * Prioritizes Conceptual Exposition, Theorems, Formulas & Algorithms while Filtering STEM/Publisher Noise.
 * Ranking kernels live in graph-rank.js and are re-exported here.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const damage = () => dep('summaryDamage', './summary-damage.js');

  function getDeps() {
    return {
      tokenizer: dep('tokenizer', './tokenizer.js'),
      noiseFilter: dep('noiseFilter', './noise-filter.js'),
      stemNoise: dep('stemNoise', './stem-noise.js'),
      stemCards: dep('stemCards', './stem-cards.js'),
      graphRank: dep('graphRank', './graph-rank.js'),
      statements: dep('summaryStatements', './summary-statements.js'),
    };
  }

  /** Worked-example algebra: "$\lim ... = ...$ Property 2 $= 19$ Simplify." or a line that is mostly formula. */
  function isDerivation(text) {
    const s = String(text || '').trim();
    const spans = s.match(/\$\$[\s\S]+?\$\$|\$[^$\n]+?\$/g) || [];
    const mathLen = spans.reduce((n, x) => n + x.length, 0);
    if (/^[\[(]|^\$\$|^\$[A-Z][a-z]+\$/.test(s) || (/^\$/.test(s) && /=/.test(s) && spans.length >= 2)) return true;
    if (/\((?:Sections?|Chapters?|Exercises?)\s+\d[^)]*\)\s+[A-Z]/.test(s)) return true; // list item glued to the next sentence
    if (/\b[a-z]{3,}\.\s+[a-z]{3,}\b/.test(s.replace(/\$[^$]*\$/g, 'X').replace(/\b(?:vs|etc|approx|resp)\./g, ''))) return true; // two glued fragments
    if ((spans.length >= 2 && mathLen / s.length > 0.5 && /=/.test(s)) || spans.filter((x) => /^\$\$/.test(x)).length >= 2) return true;
    return /\$\s+(?:Factor|Simplify|Multiply|Divide|Apply|Use|Substitute|Rewrite|Rationalize|Propert(?:y|ies)|Direct)\b[^$]{0,60}\.$/.test(s);
  }

  function isNoise(text) {
    const { noiseFilter, stemNoise } = getDeps();
    if (noiseFilter && (noiseFilter.isNoise(text) || noiseFilter.isGarbled(text))) return true;
    return Boolean(stemNoise && stemNoise.isFragment(text)) || isDerivation(text);
  }

  /** Jaccard overlap of two texts' content stems, for filtering redundant summary lines. */
  function stemJaccard(a, b, tokenize) {
    const wa = new Set(tokenize(String(a || '').replace(/\*\*|__/g, ' ').replace(/\$[^$]*\$/g, ' ')));
    const wb = new Set(tokenize(String(b || '').replace(/\*\*|__/g, ' ').replace(/\$[^$]*\$/g, ' ')));
    if (wa.size < 4 || wb.size < 4) return 0;
    let inter = 0;
    for (const w of wa) if (wb.has(w)) inter++;
    return inter / (wa.size + wb.size - inter);
  }

  /** True when `definition` merely says "X and Y are a <term>" rather than defining `<term>`. */
  function isInstancePredicate(term, definition) {
    const esc = String(term || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!esc) return false;
    const def = String(definition || '').replace(/\*\*|__/g, '').trim();
    if (new RegExp(`\\b(?:is|are|was|were)\\s+an?\\s+${esc}(?:[.!?,;]|$)`, 'i').test(def) && !/\b(?:called|termed|defined|known\s+as)\b/i.test(def)) return true;
    // Also reject a short bare-adjective modifier fragment ("Very thin and porous").
    return /^(?:very|extremely|quite|fairly|relatively)\s+[a-z]+(?:\s+(?:and|or)\s+[a-z]+)+$/i.test(def);
  }

  /** Distill a full textbook box/sentence to a concise clause without "Let p be..." preambles. */
  function distillDefinition(term, definition) {
    let s = String(definition || '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
    s = s.replace(/^(?:Let\s+[^.]{3,90}\.\s+)+/i, '');
    const esc = String(term || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (esc) {
      s = s.replace(new RegExp(`^(?:The\\s+|An?\\s+)?${esc}(?:\\s*\\([^)]*\\))?\\s+(?:is\\s+(?:defined\\s+(?:as|to\\s+be)|called)|are\\s+defined\\s+as)\\s+`, 'i'), '');
    }
    return s.replace(/^[a-z]/, (c) => c.toUpperCase()).trim();
  }

  /** Deduped { term, definition, page? } list: definition blocks first, then "is called / is defined as" statements. */
  function collectDefinitions(text, didacticBlocks, splitSentences) {
    const { stemNoise, stemCards } = getDeps();
    const dm = dep('definitionMiner', './definition-miner.js');
    const bb = dep('bookBlocks', './book-blocks.js');
    const kt = dep('keyTerms', './key-terms.js');
    const out = [];
    const seen = new Set();
    const said = [];
    const textKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60);
    const add = (rawTerm, definition, page) => {
      const term = String(rawTerm || '').replace(/^(?:in|into|at|on)\s+(?:the\s+|an?\s+)?/i, '').replace(/^[a-z]/, (c) => c.toUpperCase()).trim();
      const key = dm.termKey(term);
      // One entry per term, and one per defining sentence: a box and the sentence mined from it are the same definition
      if (!key || seen.has(key) || !definition || (kt && !kt.realTerm(term))) return;
      if (isInstancePredicate(term, definition)) return;
      if (said.some((k) => k && textKey(definition).includes(k.slice(0, 40)))) return;
      seen.add(key);
      said.push(textKey(definition));
      out.push(page ? { term, definition, page } : { term, definition });
    };
    for (const b of didacticBlocks || []) {
      if (!/^Definition/i.test(b.category || '') || !b.title) continue;
      // "Definition 4" is the box's number, not its term: the term is read from the box's own wording
      const named = String(b.title).replace(/^Definitions?\s+of\s+(?:the\s+|an?\s+)?/i, '');
      const term = /^Definitions?\s*\d/i.test(named) ? (bb ? bb.boxTerm(b.body || '') : '') : named;
      if (term) add(term, stemCards.didacticBack(b), b.pageNumber);
    }
    for (const d of dm.mineText(text, splitSentences)) {
      if (!stemNoise.isUnusableSentence(d.definition) && !isDerivation(d.sentence)) add(d.term, d.definition);
    }
    return out;
  }

  // Ranking weight of a sentence carrying a structural cue (the ranked `sentences` the quiz draws from).
  const CUE_WEIGHT = 1.32;

  const scoreLuhn = (...a) => getDeps().graphRank.scoreLuhn(...a);
  const scoreGraphCentrality = (...a) => getDeps().graphRank.scoreGraphCentrality(...a);

  function summarizeText(text, options = {}) {
    const { topK = 7, headings = [] } = options;
    const didacticBlocks = Array.isArray(options.didacticBlocks) ? options.didacticBlocks : [];
    const { tokenizer, stemNoise, stemCards, graphRank, statements } = getDeps();
    const { STOPWORDS, tokenize, cleanMarkdown, splitSentences, computeTfIdfVectors, cosineSim } = tokenizer;
    const { normalizeScores } = graphRank;

    // Inline list bullets are separate statements; a run-in question heading ("What Is Calculus? ...") is dropped.
    const rawSentences = splitSentences(text)
      .flatMap((s) => cleanMarkdown(s).split(/\s+•\s+/))
      .map((s) => s.replace(/^(?:[A-Z][\w'’-]*\s+){1,5}[\w'’-]+\?\s+(?=[A-Z])/, '').trim())
      .filter((s) => s.length >= 25 && !isNoise(s));
    const definitions = options.definitions || collectDefinitions(text, didacticBlocks, splitSentences);
    const blockNames = didacticBlocks.map((b) => String(b.title || '').replace(/^.*?\s[—–]\s/, ''));
    const keyTerms = dep('keyTerms', './key-terms.js').rank({ definitions, text, blockNames, titles: options.titles || [], max: 12 });
    const keyFormulas = stemCards
      ? stemCards.extractStemCards(text, splitSentences).filter((c) => c.category !== 'Definition').map((c) => ({
          category: c.category,
          title: c.front,
          body: c.back,
          formula: c.kind === 'formula' ? c.back : undefined,
        }))
      : [];

    const outline = options.outline ? bookOutlineOf(text, didacticBlocks, options.outline) : undefined;
    // The Summary's overview is the outline's own lead statements (complete, checked sentences, one per
    // section in reading order); ranking whole-scope sentences is for the quiz, which builds no outline.
    if (outline) {
      const kt = dep('keyTerms', './key-terms.js');
      const dm = dep('definitionMiner', './definition-miner.js');
      const pd = dep('proseDefinitions', './prose-definitions.js');
      const bo = dep('bookOutline', './book-outline.js');
      const META_RE = /^(?:(?:course|learning)\s+objectives?|overview|outline|agenda|summary|review|introduction|references)$/i;
      // Merge outline key terms and top ranked terms while avoiding partial-word repeats ("Binary" + "Binary search").
      const linked = (outline.terms || []).map((t) => t.term);
      const seenKeys = [];
      const seenT = new Set();
      const termId = (t) => (dm && dm.termKey ? dm.termKey(t) : String(t || '').toLowerCase());
      const within = (a, b) => a.length && b.length && a.every((w) => b.includes(w));
      for (const t of linked) {
        const k = termId(t);
        if (k && !seenT.has(k)) { seenT.add(k); seenKeys.push(k.split(' ')); }
      }
      const mergedKeyTerms = [...linked];
      for (const t of keyTerms || []) {
        if (mergedKeyTerms.length >= 10) break;
        const k = termId(t);
        const low = String(t || '').toLowerCase();
        if (!k || seenT.has(k) || META_RE.test(t) || (kt && !kt.realTerm(t, text))) continue;
        const head = k.split(' ');
        if (seenKeys.some((prev) => within(head, prev))) continue;
        seenT.add(k);
        seenKeys.push(head);
        mergedKeyTerms.push(t);
      }
      // Enrich top-level summary.definitions from concise prose & outline definitions without repeating full box paragraphs.
      const cf = dep('cardFields', './card-fields.js');
      const locate = cf && options.outline.lines ? cf.pageLocator(options.outline.lines) : null;
      const key = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const outlinePage = new Map();
      const outlineTexts = [];
      for (const sec of outline.sections || []) {
        for (const d of sec.definitions || []) {
          if (d.page) outlinePage.set(key(d.term), d.page);
          outlineTexts.push(d.text);
        }
        for (const b of sec.blocks || []) outlineTexts.push(b.body);
        for (const s of sec.statements || []) outlineTexts.push(s.text);
      }
      const readable = [];
      const seenDefTerms = new Set();
      const addDef = (rawTerm, rawDef, page, distill) => {
        const term = String(rawTerm || '').replace(/^(?:in|into|at|on)\s+(?:the\s+|an?\s+)?/i, '').replace(/^[a-z]/, (c) => c.toUpperCase()).trim();
        const k = termId(term);
        if (!k || seenDefTerms.has(k) || (kt && !kt.realTerm(term, text))) return;
        const cleaned = bo.withoutAside(rawDef);
        const defText = distill ? distillDefinition(term, cleaned) : cleaned;
        if (!defText || defText.length < 12 || isInstancePredicate(term, cleaned)) return;
        if (!page && !bo.usableDefinition({ term, definition: cleaned })) return;
        if (readable.some((prev) => stemJaccard(prev.definition, defText, tokenize) >= 0.78)) return;
        seenDefTerms.add(k);
        const resolvedPage = page || outlinePage.get(key(term)) || (locate && (locate(`${term} ${cleaned}`) || locate(cleaned))) || options.outline.startPage || null;
        readable.push({ term, definition: defText, page: resolvedPage });
      };
      for (const d of definitions) addDef(d.term, d.definition, d.page, true);
      if (pd && pd.mine) {
        for (const p of pd.mine(rawSentences, { isNoise })) {
          if (p.strength < 2 || !p.back || p.back.length < 15) continue;
          const cleanTerm = String(p.term || '').replace(/\s*\([^)]*\)$/, '').trim();
          if (statements && (statements.isMangled(p.back) || statements.mathDamage(p.back))) continue;
          addDef(cleanTerm, p.back, null, false);
        }
      }
      for (const sec of outline.sections || []) {
        for (const d of sec.definitions || []) addDef(d.term, d.text, d.page, true);
      }
      // Choose standalone high-value sentences that complement (not copy verbatim) the outline's section statements.
      const distinctPool = rawSentences.filter((s) => {
        if (statements && statements.rejectReason(s)) return false;
        if (outlineTexts.some((o) => stemJaccard(s, o, tokenize) >= 0.72)) return false;
        return !readable.some((d) => stemJaccard(s, d.definition, tokenize) >= 0.75);
      });
      let lead = [];
      if (distinctPool.length >= Math.min(topK, 3)) {
        const picked = distinctPool.slice(0, topK * 3);
        const { tokenized, vectors } = computeTfIdfVectors(picked);
        const scores = picked.map((s, i) => ({
          index: i,
          text: s,
          score: (statements && statements.hasCue(s) ? CUE_WEIGHT : 1.0) * (1 + (tokenized[i].length >= 10 && tokenized[i].length <= 35 ? 0.25 : 0)) + scoreLuhn(tokenized)[i] * 0.05,
        }));
        const chosen = [];
        const rest = [...scores].sort((a, b) => b.score - a.score);
        while (chosen.length < topK && rest.length) {
          let bi = 0;
          let bm = -Infinity;
          for (let i = 0; i < rest.length; i++) {
            const sim = chosen.reduce((mx, c) => Math.max(mx, cosineSim(vectors[rest[i].index], vectors[c.index])), 0);
            const mmr = 0.7 * rest[i].score - 0.3 * sim;
            if (mmr > bm) { bm = mmr; bi = i; }
          }
          chosen.push(rest.splice(bi, 1)[0]);
        }
        chosen.sort((a, b) => a.index - b.index);
        lead = chosen.map((c) => c.text);
      } else {
        lead = overviewOf(outline, topK);
      }
      // Populate keyFormulas from outline formulas (not section blocks, which already live in sec.blocks) when stemCards found none
      const formulas = keyFormulas.length ? keyFormulas : [];
      if (!formulas.length) {
        const seenF = new Set();
        for (const sec of outline.sections || []) {
          for (const f of sec.formulas || []) {
            const sig = `${f.title}|${f.body}`;
            if (seenF.has(sig)) continue;
            seenF.add(sig);
            formulas.push({ category: f.category || (f.kind === 'code' ? 'Code' : 'Formula'), title: f.title, body: f.body, ...(f.page ? { page: f.page } : {}), ...(f.kind === 'code' ? {} : { formula: f.body }) });
          }
        }
      }
      return damage().clean({ sentences: lead, keyTerms: mergedKeyTerms, didacticBlocks, keyFormulas: formulas, definitions: readable, outline });
    }
    if (rawSentences.length <= topK) {
      return { sentences: rawSentences, keyTerms, didacticBlocks, keyFormulas, definitions, outline };
    }

    const { tokenized, vectors } = computeTfIdfVectors(rawSentences);
    const headingWords = new Set(tokenize(headings.join(' ')).filter((w) => !STOPWORDS.has(w) && w.length > 2));
    const nLuhn = normalizeScores(scoreLuhn(tokenized));
    const nTextRank = normalizeScores(scoreGraphCentrality(vectors, cosineSim, 0));
    const nLexRank = normalizeScores(scoreGraphCentrality(vectors, cosineSim, 0.12));
    const nTfIdf = normalizeScores(
      vectors.map((vec, i) => Object.values(vec).reduce((a, b) => a + b, 0) / Math.max(8, Math.pow(tokenized[i].length, 0.7)))
    );

    const scored = rawSentences.map((s, i) => {
      const base = 0.35 * nTextRank[i] + 0.25 * nLexRank[i] + 0.2 * nLuhn[i] + 0.2 * nTfIdf[i];
      const relPos = i / rawSentences.length;
      const posWeight = i === 0 || relPos < 0.16 ? 1.25 : relPos > 0.85 ? 1.12 : 1.0;
      const overlap = tokenized[i].filter((w) => headingWords.has(w)).length;
      const headingWeight = headingWords.size > 0 ? 1 + 0.45 * (overlap / Math.min(5, headingWords.size)) : 1.0;
      // Structural cue ("is defined as", "means that", "in general" ...): the same rule for every subject.
      const cueBonus = statements && statements.hasCue(s) ? CUE_WEIGHT : 1.0;
      const danglingPenalty = stemNoise && (stemNoise.isDangling(s) || /^(?:In\s+such|Another|One\s+way)\b/.test(s)) ? 0.25 : 1.0;
      // Worked-example / proof narration ("you can apply Theorem 1.7 to conclude ...") explains one exercise, not the section.
      const narration = /\byou\s+can\s+(?:apply|conclude|rewrite|divide|write|use)\b|\b(?:Examples?|Exercises?)\s+\d|\bTo\s+prove\b|\bthe\s+proofs?\b/.test(s) ? 0.4 : 1.0;
      return { index: i, text: s, score: base * posWeight * headingWeight * cueBonus * danglingPenalty * narration };
    });

    const selected = [];
    const nonDefScored = scored.filter((item) => !definitions.some((d) => stemJaccard(item.text, d.definition, tokenize) >= 0.78));
    const candidates = [...(nonDefScored.length >= topK ? nonDefScored : scored)].sort((a, b) => b.score - a.score);
    const lambda = 0.72;
    while (selected.length < topK && candidates.length > 0) {
      let bestIdx = 0;
      let bestMmr = -Infinity;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i];
        const maxSim = selected.reduce((max, sel) => Math.max(max, cosineSim(vectors[cand.index], vectors[sel.index])), 0);
        const mmr = lambda * cand.score - (1 - lambda) * maxSim;
        if (mmr > bestMmr) {
          bestMmr = mmr;
          bestIdx = i;
        }
      }
      selected.push(candidates.splice(bestIdx, 1)[0]);
    }

    selected.sort((a, b) => a.index - b.index);
    return { sentences: selected.map((x) => x.text), keyTerms, didacticBlocks, keyFormulas, definitions, outline };
  }

  /**
   * Overview of a book outline: the first statement of each section, then second statements, in reading
   * order, up to topK. Every one already passed summary-statements.rejectReason in book-outline.js.
   */
  function overviewOf(outline, topK) {
    const secs = (outline.sections || []).map((s) => (s.statements || []).map((x) => x.text));
    const picked = [];
    for (let round = 0; picked.length < topK && secs.some((list) => list.length > round); round++) {
      secs.forEach((list, i) => { if (list[round] && picked.length < topK) picked.push({ text: list[round], i, round }); });
    }
    return picked.sort((a, b) => a.i - b.i || a.round - b.round).map((p) => p.text);
  }

  /**
   * The structured book summary (book-outline.js). scope: { parsedPdf?, pages?, startPage, endPage, title,
   * blocks?, tables?, lines? }; the raw pages give every statement its page and confirm headings by type size;
   * the extraction's tagged blocks, tables and line kinds (scope-builder.js) say what each line is.
   */
  function bookOutlineOf(text, didacticBlocks, scope) {
    const bo = dep('bookOutline', './book-outline.js');
    if (!bo) return undefined;
    const parsed = scope.parsedPdf;
    const pageOf = (n) => (parsed && parsed.pageCache && parsed.pageCache.get(n)) || ((parsed && parsed.pages) || []).find((p) => p && p.pageNumber === n);
    const pages = scope.pages || [];
    if (!pages.length && parsed && scope.startPage) {
      for (let n = scope.startPage; n <= (scope.endPage || scope.startPage); n++) if (pageOf(n)) pages.push(pageOf(n));
    }
    const blocks = scope.blocks && scope.blocks.length ? scope.blocks : didacticBlocks;
    // The page numbers printed in the book, for the lead line ("pages 146–168")
    const pp = dep('printedPages', '../pdf/printed-pages.js');
    const printed = pp && parsed ? { start: pp.printed(parsed, scope.startPage), end: pp.printed(parsed, scope.endPage) } : null;
    return bo.build(text, { pages, startPage: scope.startPage, endPage: scope.endPage, printed, didacticBlocks: blocks, tables: scope.tables, lines: scope.lines, title: scope.title });
  }

  /**
   * Deck summary: the defining statements come first (one per slide before a slide's second), then ranked
   * prose from plain content slides. Worked problems, Q&A slides and tables never feed the overview.
   */
  // A defined term is a name: a few words, never a clause ("Lameness is the 3rd most")
  const TERM_MAX_WORDS = 5;
  const realDefinition = (d) => {
    const term = String(d.term || '').replace(/\*\*/g, '').trim();
    const def = String(d.definition || '').replace(/\*\*/g, '').trim();
    if (!term || term.split(/\s+/).length > TERM_MAX_WORDS || /\b(?:is|are|was|were|the)\s*$|\b(?:is|are|was|were)\b/i.test(term)) return false;
    return !isInstancePredicate(term, def);
  };

  // Slide section/aspect headings that should never pass unvetted as keyTerms.
  const ORGANIZING_TITLE_END_RE = /\b(?:disease|diseases|therapy|therapies|drainage|lesion|lesions|anatomy|life\s+cycle|spectrum|exam|examination|workup|imaging|diagnostics?|testing|management|treatment|complications|etiology|pathogenesis|overview|review|summary|features|requirements?)$/i;

  function summarizeSlides(slides, topK = 8) {
    const model = dep('slideModel', './slide-model.js').normalize(slides);
    const sq = dep('slideQuiz', './slide-quiz.js');
    const dt = dep('deckTerms', './deck-terms.js');
    const kt = dep('keyTerms', './key-terms.js');
    const dm = dep('definitionMiner', './definition-miner.js');
    const qs = dep('quizSubjects', './quiz-subjects.js');
    const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const upFirst = (t) => String(t || '').replace(/^[a-z]/, (c) => c.toUpperCase());
    const META_TERM_RE = /^(?:(?:course|learning)\s+objectives?|overview|outline|agenda|summary|review|introduction|references)$/i;
    const definitions = model.definitions.filter(realDefinition).map((d) => ({ term: d.term, definition: upFirst(d.definition), page: d.page }));
    const seenDef = new Set(definitions.map((d) => norm(d.term)));
    if (dt && dt.labelledDefinition) {
      for (const s of model.slides) {
        if (s.contentKind === 'case' || s.contentKind === 'references' || s.contentKind === 'contact') continue;
        for (const b of s.bullets || []) {
          const parsed = dt.labelledDefinition(b);
          if (!parsed || seenDef.has(norm(parsed.term)) || !realDefinition(parsed)) continue;
          seenDef.add(norm(parsed.term));
          definitions.push({ term: parsed.term, definition: upFirst(parsed.definition), page: s.slideNumber });
        }
      }
    }
    const topical = model.slides.filter((s) => s.kind === 'content' && !s.isExample && ((s.bullets && s.bullets.length) || (s.tables && s.tables.length)));
    const overview = summarizeText(sq.studyText(slides), { topK, headings: topical.map((s) => s.title), titles: topical.map((s) => s.title), definitions });
    const outline = dep('deckOutline', './deck-outline.js').build(slides, { model });
    // One point per slide, in lecture order: the slide's defining statement when it has one, else the outline's
    // first point that reads as a statement (never a heading, a label or a scrap). The overview then takes
    // points spread over the whole lecture.
    const defining = new Map();
    model.slides.forEach((s) => {
      const d = (s.definitions || []).find(realDefinition);
      if (d) defining.set(s.slideNumber, /[.!?})\]]$/.test(d.statement) ? d.statement : `${d.statement}.`);
    });
    const points = [...defining].map(([page, text]) => ({ page, text }));
    deckStatements(outline).forEach((p) => {
      if (!defining.has(p.page) && !points.some((q) => norm(q.text).includes(norm(p.text).slice(0, 40)) || norm(p.text).includes(norm(q.text).slice(0, 40)))) points.push(p);
    });
    const lead = spread(points.sort((a, b) => a.page - b.page), topK).map((p) => p.text);
    const slideBreakdown = model.slides
      .filter((s) => s.kind !== 'title' && s.kind !== 'section' && (s.bullets.length || s.qa.length || s.table))
      .map((s) => ({
        slideNumber: s.slideNumber, title: s.title, kind: s.kind,
        // Every point of the slide: the topic-by-topic view (canvas pages) shows them all.
        takeaways: s.kind === 'table' ? [] : s.bullets.filter((t) => !s.qa.some((q) => q.question === t || q.answer === t)),
        ...(s.qa.length ? { qa: s.qa.map((q) => ({ question: q.question, answer: q.answer })) } : {}),
        ...(s.table ? { table: s.table } : {}),
      }));
    const linked = (outline.terms || []).map((t) => t.term).filter((t) => (!kt || kt.realTerm(t)) && !META_TERM_RE.test(t));
    const seenTerms = new Set(linked.map((t) => (dm && dm.termKey ? dm.termKey(t) : norm(t))));
    const mergedTerms = [...linked];
    const definedKeys = new Set(definitions.map((d) => norm(d.term)));
    for (const t of overview.keyTerms || []) {
      if (mergedTerms.length >= 12) break;
      const k = norm(t);
      const lk = dm && dm.termKey ? dm.termKey(t) : k;
      if (!k || seenTerms.has(lk) || META_TERM_RE.test(t) || (kt && !kt.realTerm(t))) continue;
      if (qs && qs.isGenericHeading(t, {})) continue;
      if (!definedKeys.has(k) && ORGANIZING_TITLE_END_RE.test(t) && model.slides.some((s) => norm(s.title || '') === k)) continue;
      if (!linked.length && model.slides.some((s) => norm(s.title || '') === k && qs && qs.isGenericHeading(s.title || '', {}))) continue;
      seenTerms.add(lk);
      mergedTerms.push(t);
    }
    // A glyph the extraction could not read ("¿") is never shown: summary-damage.js
    return damage().clean({
      overviewSentences: lead,
      keyTerms: mergedTerms,
      keyFormulas: overview.keyFormulas,
      definitions,
      slideBreakdown,
      didacticBlocks: [],
      outline,
    });
  }

  // A point that states something: six words or more, mostly in running (lower-case) words, not a label.
  const STATEMENT_MIN_WORDS = 6;
  const GENERIC_SUBJECT_WORDS = new Set(('disease diseases signs symptoms group groups prognosis therapy treatment diagnosis ' +
    'infection infections clinical acute chronic mild moderate severe general features effects causes types overview summary notes ' +
    'pathology pathogenesis administration transmission prevention control').split(' '));
  function readsAsStatement(text) {
    const t = String(text || '').replace(/\*\*|__/g, '').replace(/\$[^$]*\$/g, 'x').replace(/\s+/g, ' ').trim();
    const words = t.split(' ');
    if (words.length < STATEMENT_MIN_WORDS || /[:?]$/.test(t) || /¿|\s\|\s/.test(t)) return false;
    if (/\b(?:and|or|of|the|a|an|to|with|by|in|for|from|that|is|are|both)$/i.test(t) || /^[a-z]/.test(t)) return false;
    const lower = words.filter((w) => /^[a-z]/.test(w)).length;
    return lower / words.length >= 0.5;
  }

  /**
   * The first point of each slide in the deck outline that reads as a statement, in lecture order. A point
   * that does not name its subject ("Very poor absorption from the GI tract") is led by its topic's name.
   */
  function deckStatements(outline) {
    const out = [];
    const qs = dep('quizSubjects', './quiz-subjects.js');
    const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length > 3 && !GENERIC_SUBJECT_WORDS.has(w));
    for (const sec of (outline && outline.sections) || []) {
      for (const tp of sec.topics || []) {
        // The slide's name without its brand names or asides: "Epsiprantel (Cestex®)" -> "Epsiprantel"
        const nameOf = (t) => String(t || '').replace(/\*\*/g, '').replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
        for (const e of tp.slides || []) {
          const rawTitle = nameOf(e.title || tp.title || sec.title);
          const topicName = nameOf(tp.title);
          const subject = rawTitle.split(/\s+/).length > 6
            ? (qs && qs.specificOf(rawTitle, {})) || (!/\?\s*$/.test(topicName) ? topicName : '') || rawTitle
            : rawTitle;
          const texts = (e.bullets || []).flatMap((b) => {
            const kids = (b.children || []).map((c) => (typeof c === 'string' ? c : c.text));
            if (readsAsStatement(b.text)) return [b.text, ...kids];
            const parent = String(b.text || '').replace(/\*\*/g, '').replace(/:$/, '').trim();
            return kids.map((k) => (parent && parent.split(/\s+/).length <= 5 && readsAsStatement(k) ? `${parent}: ${k}` : k));
          });
          const first = texts.find(readsAsStatement);
          if (!first) continue;
          const text = String(first).replace(/\*\*/g, '').trim();
          const named = words(subject).some((w) => words(text).includes(w));
          out.push({ page: e.slide || e.page, text: named || !subject || /\?\s*$/.test(subject) || subject.split(' ').length > 6 ? text : `${subject} — ${text}` });
        }
      }
    }
    return out;
  }

  /** k items spread evenly over a list in order: the overview covers the whole lecture, not its first slides. */
  function spread(list, k) {
    if (list.length <= k) return list;
    return Array.from({ length: k }, (_, i) => list[Math.round((i * (list.length - 1)) / Math.max(1, k - 1))]);
  }

  PDFStudy.summarizer = { summarizeText, summarizeSlides, scoreLuhn, scoreGraphCentrality };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.summarizer;
})(typeof window !== 'undefined' ? window : globalThis);
