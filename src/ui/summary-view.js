/**
 * Summary view. When the summary carries an outline (summarizer: deck-outline.js / book-outline.js) it is
 * rendered by summary-outline.js: a lead sentence, linked key terms and the material's own sections, every
 * line with its "View p. N" / "Slide N" link. Otherwise
 * (canvas topics, older saved results) the earlier single column of key formulas, theorem/definition
 * blocks (3px category rule, no boxes), definitions, key concepts, takeaways and slide-by-slide breakdown.
 * Both end in a one-click "Quiz this section" action. Formatted text and math only: no page images.
 * Optional data rendered when present: summary.definitions [{term, definition, page?}], and per
 * slide kind / qa {question, answer} / definitions / table {rows} / pages.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const THEOREMISH = /theorem|formula|rule|law|lemma|corollary|algorithm|property|identity|principle|test/i;
  const SV = () => PDFStudy.studyViews;
  const RB = () => PDFStudy.richBlocks;
  const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

  function catClass(cat) {
    if (/example|exercise|note|remark|solution/i.test(cat)) return 'example';
    if (/guideline|summary|strategy|procedure|step/i.test(cat)) return 'guideline';
    return THEOREMISH.test(cat) ? 'theorem' : 'definition';
  }
  const math = (tex) => (PDFStudy.mathRenderer ? PDFStudy.mathRenderer.renderMath(tex, true) : SV().escapeHtml(tex));
  const texOf = (raw) => String(raw || '').replace(/^\$\$?|\$\$?$/g, '').trim();

  function section(title, count, inner, cls = '') {
    if (!inner) return '';
    return `<section class="sec ${cls}"><h3 class="sec-title">${title}${count ? `<span class="sec-count">${count}</span>` : ''}</h3>${inner}</section>`;
  }

  /** Block formulas that are not already written out in the body. */
  function extraFormulas(blk) {
    const body = norm(blk.body);
    const seen = new Set();
    return [].concat(blk.formulas || [], blk.formula ? [blk.formula] : []).map((raw) => {
      const tex = texOf(raw);
      const key = norm(tex);
      if (!key || seen.has(key) || body.includes(key)) return '';
      seen.add(key);
      return math(tex);
    }).join('');
  }

  function dblock(blk) {
    const sv = SV();
    const cat = String(blk.category || 'Definition');
    const title = norm(blk.title) === norm(cat) ? '' : sv.titled('h4', 'dblock-title', blk.title, 180);
    const body = sv.block(blk.body);
    const formulas = extraFormulas(blk);
    if (!title && !body && !formulas) return '';
    const page = blk.pageNumber || blk.page || (blk.bbox || blk.clip || blk.sourceBbox || {}).page;
    return `<article class="dblock cat-${catClass(cat)}">
        <div class="dblock-head"><span class="badge">${sv.escapeHtml(cat)}</span>${sv.pageJump(page)}</div>
        ${title}${body}${formulas ? `<div class="prose">${formulas}</div>` : ''}
      </article>`;
  }

  function defList(defs) {
    const sv = SV();
    const seen = new Set();
    const rows = (defs || []).map((d) => {
      const term = sv.rich(d && d.term);
      const text = sv.rich(d && d.definition);
      const key = norm(d && d.term);
      if (!term || !text || seen.has(key)) return '';
      seen.add(key);
      return `<div class="def"><dt>${term}</dt><dd>${text}${sv.pageJump(d.page || d.pageNumber)}</dd></div>`;
    }).join('');
    return rows ? `<dl class="deflist">${rows}</dl>` : '';
  }

  function formulaRows(list) {
    const sv = SV();
    return (list || []).map((f) => {
      const tex = texOf(typeof f === 'string' ? f : f.tex || f.formula);
      if (!tex) return '';
      const label = typeof f === 'string' ? '' : sv.rich(f.title || f.label);
      // A "formula" that still holds `$` after unwrapping is prose with inline math: render it as text.
      const body = /\$/.test(tex) ? sv.block(typeof f === 'string' ? f : f.tex || f.formula) : math(tex);
      return `<div class="formula-row">${label ? `<p class="formula-label">${label}</p>` : ''}${body}</div>`;
    }).join('');
  }

  function slideLabel(e) {
    const p = e.pages;
    const nums = Array.isArray(p) ? p.map(Number).filter(Number.isFinite) : p && Number.isFinite(p.start) ? [p.start, p.end || p.start] : [];
    const lo = nums.length ? Math.min(...nums) : e.slideNumber;
    const hi = nums.length ? Math.max(...nums) : e.slideNumber;
    return hi > lo ? `Slides ${lo}–${hi}` : `Slide ${lo}`;
  }

  /** qa: one { question, answer } or a list of them (summary-outline.js renders both views' Q&A). */
  const qaHtml = (qa, titleText) => PDFStudy.summaryOutline.qaHtml(qa, titleText);

  function slideHtml(entry, slides) {
    const sv = SV();
    const src = slides.get(entry.slideNumber) || {};
    const e = { kind: src.kind, qa: src.qa, definitions: src.definitions, table: src.table, pages: src.pages, ...entry };
    const title = sv.titled('h4', 'slide-title', e.title, 220);
    // A takeaway that just restates one of the slide's definitions is shown once, as the definition.
    const defTexts = (e.definitions || []).map((d) => norm(d && d.definition)).filter(Boolean);
    const restated = (b) => defTexts.some((d) => norm(b).includes(d) || d.includes(norm(b)));
    const items = (e.takeaways || []).filter((b) => !restated(b)).map((b) => sv.rich(b)).filter(Boolean);
    const body = [
      items.length ? `<div class="prose"><ul>${items.map((b) => `<li>${b}</li>`).join('')}</ul></div>` : '',
      defList(e.definitions),
      e.table ? RB().table(e.table.rows || e.table) : '',
      qaHtml(e.qa, e.title),
    ].join('');
    if (!title && !body) return '';
    const kindTag = { question: 'Question', table: 'Table', section: 'Section' }[e.kind] || '';
    return `<article class="slide${e.kind === 'section' || e.kind === 'title' ? ' is-section' : ''}">
        <div class="slide-head"><span class="label nums">${sv.escapeHtml(e.topicLabel || slideLabel(e))}</span>${kindTag ? `<span class="tag">${kindTag}</span>` : ''}${sv.pageJump(e.slideNumber)}</div>
        ${title}${body}${PDFStudy.slideNotes ? PDFStudy.slideNotes.html(e.slideNumber) : ''}
      </article>`;
  }

  const MAX_EXERCISE_LINES = 60;

  /**
   * Collapsed practice-exercises disclosure for textbook scopes (scopeObj.exerciseText).
   * Rendered strictly in the UI layer so exercises never enter summaries, flashcards, quizzes,
   * practice tests, or summary IR schemas.
   */
  function exercisesHtml(exerciseText) {
    let raw = exerciseText;
    if (raw === undefined) {
      const st = PDFStudy.main && PDFStudy.main.appState;
      if (!st || st.activeMode !== 'book' || !st.lastScopeObj) return '';
      raw = st.lastScopeObj.exerciseText;
    }
    const text = String(raw || '').trim();
    if (!text) return '';
    const cleaned = PDFStudy.summaryDamage && PDFStudy.summaryDamage.mend ? PDFStudy.summaryDamage.mend(text) : text;
    const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    const shown = lines.slice(0, MAX_EXERCISE_LINES);
    const body = SV().block(shown.join('\n'));
    if (!body) return '';
    const remaining = lines.length - shown.length;
    const more = remaining > 0
      ? `<p class="sum-note">${remaining} more exercise line${remaining === 1 ? '' : 's'} in the book. Open the Reader tab to view the full set.</p>`
      : '';
    const meta = `${lines.length}&nbsp;line${lines.length === 1 ? '' : 's'}`;
    return `<section class="sec sum-exercises" aria-label="Practice exercises"><details class="sum-sec">
        <summary class="sum-sec-head"><span class="sum-sec-title">Practice exercises in this section</span><span class="sum-sec-meta">${meta}</span></summary>
        <div class="sum-sec-body">${body}${more}</div>
      </details></section>`;
  }

  /** emptySummary: the summary itself is empty, so the call to action only shows if there is something to offer. */
  function quizCta(emptySummary) {
    const st = PDFStudy.main && PDFStudy.main.appState;
    if (!st) return '';
    const quizN = (st.generated.quiz || []).length;
    const cardN = (st.generated.flashcards || []).length;
    if (emptySummary && !quizN && !cardN) return '';
    const what = { all_slides: 'all slides', single_slide: 'this slide', chapter: 'this chapter', custom_range: 'these pages' }[st.selectedScope.type] || 'this section';
    const sub = quizN ? `${quizN} question${quizN === 1 ? '' : 's'} from what you just read.` : 'There is not enough material here for quiz questions yet.';
    return `<aside class="cta" aria-label="Next steps">
        <div><p class="cta-title">Ready to test yourself?</p><p class="cta-sub">${sub}</p></div>
        <div class="cta-actions">
          ${cardN ? `<button class="btn btn-secondary" type="button" data-go-tab="flashcards">Review ${cardN} flashcard${cardN === 1 ? '' : 's'}</button>` : ''}
          <button class="btn btn-primary" type="button" id="quizScopeBtn" data-go-tab="quiz" ${quizN ? '' : 'disabled'}>Quiz ${what}</button>
        </div>
      </aside>`;
  }

  function renderSummaryView(container, data, scopeTitle) {
    if (!container) return;
    const sv = SV();
    const d = data || {};
    const exercises = exercisesHtml();
    // Canvas topics (byTopic) keep the topic-by-topic view, which shows their recognised pairs.
    const outline = d.outline && !d.byTopic ? outlineHtml(d.outline) : '';
    if (outline) {
      container.innerHTML = sv.viewHead('Summary', scopeTitle) + outline + exercises + quizCta(false);
      sv.bindPageJumps(container);
      PDFStudy.summaryOutline.bindTermLinks(container);
      return;
    }
    const blocks = (d.didacticBlocks || []).concat((d.keyFormulas || []).filter((f) => f && typeof f === 'object' && !f.tex && !f.formula && f.body));
    const pick = (test) => blocks.filter(test).map(dblock).filter(Boolean);
    const isDef = (b) => /definition/i.test(b.category || 'Definition');
    const theorems = pick((b) => !isDef(b) && catClass(b.category || '') === 'theorem');
    const defBlocks = pick(isDef);
    const others = pick((b) => !isDef(b) && catClass(b.category || '') !== 'theorem');
    // A mined definition that a Definition block already states in full is shown once, as the block.
    const blockBodies = blocks.filter(isDef).map((b) => norm(b.body)).filter(Boolean);
    const defs = defList((d.definitions || []).filter((x) => !blockBodies.some((b) => b.includes(norm(x && x.definition)) || norm(x && x.definition).includes(b))));
    const defCount = (defs.match(/class="def"/g) || []).length + defBlocks.length;
    const terms = (d.keyTerms || []).map((t) => sv.rich(t)).filter(Boolean);
    const points = (d.sentences || d.overviewSentences || []).map((s) => sv.rich(s)).filter(Boolean);
    const st = PDFStudy.main && PDFStudy.main.appState;
    const slideMap = new Map(((st && st.slideDeck && st.slideDeck.slides) || []).map((s) => [s.slideNumber, s]));
    // topics of a canvas page are numbered as topics: they all sit on the same page
    const slides = (d.slideBreakdown || []).map((e, i) => slideHtml(d.byTopic ? { ...e, topicLabel: `Topic ${i + 1}` } : e, slideMap)).filter(Boolean);
    const formulas = formulaRows(d.keyFormulas);

    const body = [
      section('Key formulas', 0, formulas),
      section('Theorems and rules', theorems.length, theorems.join('')),
      section('Definitions', defCount, defs + defBlocks.join('')),
      section('Guidelines and examples', others.length, others.join('')),
      section('Key concepts', 0, terms.length ? `<ul class="term-list">${terms.map((t) => `<li class="term">${t}</li>`).join('')}</ul>` : ''),
      section('Key takeaways', 0, points.length ? `<div class="prose"><ul>${points.map((s) => `<li>${s}</li>`).join('')}</ul></div>` : ''),
      section(d.byTopic ? 'Topic by topic' : 'Slide by slide', slides.length, slides.join('')),
    ].join('');

    container.innerHTML = sv.viewHead('Summary', scopeTitle) +
      (body || sv.whyEmpty('summary', 'Nothing to summarise here', 'Pick a section with full paragraphs of text. Headings and exercise lists do not summarise well.')) +
      exercises +
      quizCta(!body);
    sv.bindPageJumps(container);
  }

  /** The outline view lives in summary-outline.js; re-exported here for callers of the earlier API. */
  const outlineHtml = (o) => PDFStudy.summaryOutline.outlineHtml(o);

  PDFStudy.summaryView = { renderSummaryView, dblock, defList, slideHtml, outlineHtml, exercisesHtml };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.summaryView;
})(typeof window !== 'undefined' ? window : globalThis);
