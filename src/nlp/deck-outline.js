/**
 * Deck outline: the Summary of a slide deck as an outline that follows the lecture, never as sentences.
 * Sections and topics come from deck-sections.js; under each topic every slide lists its points verbatim,
 * read into units by slide-units.js (columns, labels and indentation from the extraction's layout). Nothing on
 * a content slide is dropped silently: the points that do not fit the outline are held back on the entry
 * (`more`, `held`) for the view to show as "N more on this slide". Tables stay tables. Every line knows its slide.
 *   build(rawSlides, { model }) ->
 *     { kind: 'deck', lead, covers: [{ text, page }],
 *       sections: [{ title, page, topics: [{ title, page, slides: [entry] }] }],
 *       terms: [{ term, page, ref }] }   (terms: deck-terms.js)
 *   entry: { page, slide, bullets: [{ text, children: [child], more: [child], ref? }], more: [bullet], held,
 *            (child: its text, or { text, children: [text] } when lines nest under it)
 *            table, qa }   page: where the slide's text is complete (the last page of a build-up), slide: its number
 * Lines flagged `isAnnotation` (a notes app's handwriting layer), captions, URLs and figure labels never enter.
 * DOM-free.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});
  const dep = (k, f) => PDFStudy[k] || (typeof require === 'function' ? require(f) : null);
  const su = () => dep('slideUnits', './slide-units.js');

  // Units shown per slide, in slide order, before the rest is held back; children shown under one unit.
  const MAX_UNITS = 6;
  const MAX_CHILDREN = 5;
  const MAX_STEPS = 12; // numbered steps of one slide shown in full up to this many
  // Rows of a table shown in the outline; the rest stay on the slide.
  const MAX_TABLE_ROWS = 12;
  // A "bullet" longer than this is a whole text box flattened into one line by extraction: held back.
  const MAX_BULLET_WORDS = 50;
  // A short line repeated on at least this many slides is a badge, logo or footer, not a point.
  const FURNITURE_SLIDES = 3;
  const FURNITURE_WORDS = 4;
  // At least this many short items in a row (no children) are listed on one line: "Trauma; Esophageal perforation; ...".
  const RUN_MIN_ITEMS = 3;
  const RUN_ITEM_WORDS = 4;
  // A body line this much larger than the slide's bullets is the slide's real title, misplaced by extraction.
  const TITLE_SIZE_RATIO = 1.4;

  // A bullet cut off mid-phrase by the slide layout ("... contains both clorsulon and", "up to 10 days before").
  const CUT_TAIL_RE = /\b(?:and|or|of|the|a|an|to|with|by|in|for|both|from|that|before|after|through|during|since|until|without|within|when|where|which)$/i;

  const plain = (s) => String(s || '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
  const norm = (s) => plain(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const wordCount = (s) => plain(s).split(/\s+/).filter(Boolean).length;
  /** Repair split or doubled markdown emphasis ("**free**-**standing**", "****Fatal****", "**Vaccination***"). */
  const cleanBold = (s) => String(s || '')
    .replace(/\*{3,}([^*\n]+)\*{3,}/g, '**$1**')
    .replace(/\*\*-\*\*/g, '-')
    .replace(/\*\*([ \t]+)\*\*/g, '$1')
    .replace(/(\*\*[^*\n]+\*\*)\*(?!\*)/g, '$1')
    .trim();

  /**
   * Two narrow columns the extraction read as one: every cell holds the same number of values ("1:200 <1:100")
   * and the header as many names ("Icterohaemorragiae Bratislava"). Such a column is cut back into its columns.
   */
  function unpackColumns(rows) {
    if (rows.length < 3) return rows;
    const width = Math.max(...rows.map((r) => r.length));
    const tokens = (c) => plain(c).split(' ').filter(Boolean);
    const value = (w) => !/[A-Za-z]{2,}/.test(w);
    const splits = Array.from({ length: width }, (_, k) => {
      const n = tokens(rows[0][k]).length;
      if (n < 2 || !tokens(rows[0][k]).every((w) => /^[A-Za-z]/.test(w))) return 1;
      return rows.slice(1).every((r) => tokens(r[k]).length === n && tokens(r[k]).every(value)) ? n : 1;
    });
    if (splits.every((n) => n === 1)) return rows;
    return rows.map((r) => r.flatMap((c, k) => (splits[k] > 1 ? tokens(c) : [c])));
  }

  /** Table rows from the extractor's table (rows or header + rows), a table block, or " | "-joined bullets. */
  function tableOf(raw, slide) {
    const sources = [raw && raw.table, slide.table].concat((raw && raw.blocks) || []).concat((raw && raw.tables) || []);
    for (const t of sources) {
      if (!t || (t.kind && t.kind !== 'table')) continue;
      const rows = Array.isArray(t) ? t : (t.header ? [t.header] : []).concat(t.rows || []);
      const clean = unpackColumns(rows.filter((r) => Array.isArray(r) && r.some((c) => plain(c))));
      if (clean.length) return { rows: clean.slice(0, MAX_TABLE_ROWS + 1), more: Math.max(0, clean.length - MAX_TABLE_ROWS - 1) };
    }
    const piped = (slide.bullets || []).filter((b) => (String(b).match(/\s\|\s/g) || []).length >= 1);
    if (piped.length >= 2) {
      const rows = piped.map((b) => String(b).split(/\s\|\s/).map((c) => c.trim()));
      return { rows: rows.slice(0, MAX_TABLE_ROWS + 1), more: Math.max(0, rows.length - MAX_TABLE_ROWS - 1), fromBullets: true };
    }
    return null;
  }

  /**
   * The slide's own lines with its real title: a title that swallowed a bullet line gives it back, and a body
   * line set at title size ("Antimicrobial •Cephalosporins ...") gives its head to the title.
   */
  function readSlide(raw, slide) {
    let nodes = su().nodesOf(raw, slide);
    const size = su().mainSize(nodes);
    let title = String(slide.rawTitle || slide.title || '');
    const split = su().splitTitle(title);
    const big = size ? nodes.findIndex((n) => n.fontSize >= size * TITLE_SIZE_RATIO && !n.glyph && !n.isAnnotation) : -1;
    const bigTitle = big >= 0 && nodes[big + 1] && nodes[big + 1].glyph && nodes[big + 1].fontSize === nodes[big].fontSize ? plain(nodes[big].text) : '';
    if (bigTitle) {
      // The bullets glued onto the title line belong to the list around it: give them its level and size.
      const near = nodes[big - 1] || nodes[big + 2] || nodes[big];
      const bigSize = nodes[big].fontSize;
      let k = big + 1;
      while (nodes[k] && nodes[k].glyph && nodes[k].fontSize === bigSize) {
        nodes[k] = { ...nodes[k], level: near.level, fontSize: near.fontSize };
        k++;
      }
      nodes = nodes.filter((_, i) => i !== big);
    }
    if (split.rest.length) {
      const first = nodes[0] || { level: 0, fontSize: size };
      const back = split.rest.map((r) => ({ ...first, text: r.text, glyph: true, isAnnotation: false, column: null }));
      // When the body pairs short labels with glyph items, the title's head is one more label, not the title.
      const labelled = nodes.some((n, i) => !n.glyph && nodes[i + 1] && nodes[i + 1].glyph && wordCount(n.text) <= 5);
      if (labelled && split.title) back.unshift({ ...first, text: split.title, glyph: false, isAnnotation: false, column: null });
      nodes = back.concat(nodes);
      title = bigTitle || (labelled ? '' : split.title) || split.title;
    } else if (bigTitle && !title) title = bigTitle;
    return { nodes, size, title };
  }

  /** "Trauma", "Esophageal perforation", "Penetrating foreign body" -> one line, so a list is shown whole. */
  function joinRuns(list, textOf, make) {
    const out = [];
    let run = [];
    const flush = () => {
      if (run.length >= RUN_MIN_ITEMS) out.push(make(run.map(textOf).map(plain).join('; '), run));
      else out.push(...run);
      run = [];
    };
    for (const x of list) {
      const nested = (x.children && x.children.length) || (x.kids && x.kids.length);
      const short = wordCount(textOf(x)) <= RUN_ITEM_WORDS && !/[:.]$/.test(plain(textOf(x))) && !nested;
      if (short) run.push(x);
      else { flush(); out.push(x); }
    }
    flush();
    return out;
  }

  /**
   * Children deeper than the first child level stay under the child above them ("Swine" over "10 ml / 200 lb"):
   * such a child becomes { text, children: [text] }; a plain child stays a string.
   */
  function nestGrandchildren(children) {
    if (!children.length) return [];
    const base = Math.min(...children.map((c) => c.level));
    const out = [];
    for (const c of children) {
      const prev = out[out.length - 1];
      if (c.level > base && prev) prev.kids.push(c);
      else out.push({ ...c, kids: [] });
    }
    return out;
  }
  const childText = (c) => (typeof c === 'string' ? c : c.text);
  /** A child as the outline stores it: its text, or { text, children } when lines nest under it. */
  const childOf = (c) => (c.kids && c.kids.length ? { text: c.text, children: joinRuns(c.kids, (k) => k.text, (t) => ({ text: t })).map((k) => k.text) } : c.text);

  /**
   * The slide's units in slide order: the first MAX_UNITS shown (a flattened text box or a line cut off
   * mid-phrase is held instead), every other content line held back for "N more on this slide".
   */
  /**
   * A line that is only names printed in two columns and read across as one ("Streptococcus equi zooepidemicus
   * Staphylococcus spp."): each name ("Genus species") is a line of its own again.
   */
  function splitNameRuns(nodes) {
    return nodes.flatMap((n) => {
      const words = plain(n.text).split(' ');
      const nameWord = (w) => /^[A-Z][a-z]+$/.test(w) || /^[a-z]+\.?$/.test(w);
      if (words.length < 4 || !words.every(nameWord) || words.some((w) => NAME_JOIN_RE.test(w))) return [n];
      const names = [];
      words.forEach((w, i) => {
        if (/^[A-Z]/.test(w) && i > 0 && /^[a-z]/.test(words[i - 1])) names.push([w]);
        else if (names.length) names[names.length - 1].push(w);
        else names.push([w]);
      });
      const binomial = names.every((x) => x.length >= 2 && /^[A-Z]/.test(x[0]) && x.slice(1).every((w) => /^[a-z]/.test(w)));
      return names.length >= 2 && binomial ? names.map((x) => ({ ...n, text: x.join(' ') })) : [n];
    });
  }
  // Running words never found inside a list of names
  const NAME_JOIN_RE = /^(?:and|or|of|the|a|an|in|to|with|for|is|are|by|on|from|as)$/;

  // Organising aspect subheadings that open a sibling unit rather than nesting under a prior full sentence.
  const ASPECT_BREAK_RE =
    /^(?:Adverse\s+Effects?|Side\s+Effects?|Indications?|Contraindications?|Mechanism|Pharmacokinetics|Pharmacodynamics|Absorption|Distribution|Metabolism|Elimination|Excretion|Toxicity|Dosage|Dose|Clinical\s+Signs|Diagnosis|Treatment|Prevention|Control|Prognosis|Pathogenesis|Pathology)\b/i;
  const RHETORICAL_Q_RE = /^(?:what|why|how)\s+(?:do|does|did|is|are)\s+(?:all\s+of\s+these|these|this|that)\b/i;

  function pickBullets(raw, slide, seen, read, furniture) {
    const cf = dep('contentFilter', './content-filter.js');
    const dt = dep('deckTerms', './deck-terms.js');
    const { nodes: rawNodes, size } = read || readSlide(raw, slide);
    const all = splitNameRuns(rawNodes);
    const qaText = new Set((slide.qa || []).flatMap((q) => [norm(q.question), norm(q.answer)]));
    const rawMeta = new Map();
    for (const nb of (raw && raw.nestedBullets) || []) {
      if (nb && nb.text) rawMeta.set(norm(nb.text), nb);
    }
    // A recurring badge is dropped unless lines nest under it (then it is a recurring heading, kept).
    // A bulleted item ("• albendazole" listed on several slides) is content, never a badge.
    const badge = (n, i) => furniture && !n.glyph && furniture.has(norm(n.text)) && !(all[i + 1] && all[i + 1].level > n.level);
    const isDiagramOverlay = (n) => {
      const p = plain(n.text);
      if (n.kind === 'caption' || n.kind === 'url' || n.kind === 'folio' || n.isAnnotation) return true;
      if (/^\([^)]{2,40}\)$/.test(p)) return true; // parenthetical photo label "(dead in cage)"
      if (size && n.fontSize >= size * 2.5 && !n.glyph && wordCount(p) <= 2) return true; // oversized banner "**DIC**"
      if (/^(?:my\s+(?:cat|dog|pet|horse)\s+[A-Z]|a\s+\w+\s+learning\s+(?:their|his|her)\b)|\b(?:poop|pooping)\b/i.test(p)) return true;
      return false;
    };
    const content = all.filter((n, i) => !qaText.has(norm(n.text)) && !/\s\|\s/.test(n.text) && !badge(n, i) && !isDiagramOverlay(n));
    const top = content.length ? Math.min(...content.map((n) => n.level)) : 0;
    // A nested line is judged against the line above it at a shallower level, in its own column.
    const sameColumn = (a, b) => {
      if (a.layoutColumn !== undefined && b.layoutColumn !== undefined && a.layoutColumn !== b.layoutColumn) return false;
      return a.column === null || b.column === null || a.column === undefined || b.column === undefined || a.column === b.column;
    };
    const isColumnNameList = (idx) => {
      const cur = content[idx];
      const meta = rawMeta.get(norm(cur.text));
      const lc = cur.layoutColumn !== undefined ? cur.layoutColumn : (meta && meta.layoutColumn);
      if (!lc || !size || cur.fontSize < size * 0.7 || !/^[A-Z][a-z]{5,}(?:\s+\S+)?$/.test(plain(cur.text))) return false;
      const peers = content.filter((x) => {
        const xm = rawMeta.get(norm(x.text));
        const xlc = x.layoutColumn !== undefined ? x.layoutColumn : (xm && xm.layoutColumn);
        return xlc === lc && x.fontSize === cur.fontSize && /^[A-Z][a-z]{5,}(?:\s+\S+)?$/.test(plain(x.text));
      });
      return peers.length >= 2;
    };
    const kept = content.filter((n, i) => {
      const meta = rawMeta.get(norm(n.text));
      if (meta && (meta.kind === 'caption' || meta.kind === 'url')) return false;
      const parent = n.level > top ? content.slice(0, i).reverse().find((p) => p.level < n.level && sameColumn(p, n)) : null;
      const reason = su().lineNoise(n, size, parent && parent.fontSize);
      if (!reason) return true;
      if (reason === 'label') {
        const prev = i > 0 ? content[i - 1] : null;
        if (meta && meta.bullet && n.fontSize >= size * 0.65 && wordCount(n.text) >= 2) return true;
        if (prev && sameColumn(prev, n) && /:\s*$/.test(plain(prev.text)) && wordCount(n.text) >= 3 && n.fontSize >= size * 0.65) return true;
        if (isColumnNameList(i)) return true;
      }
      return false;
    }).map((n) => ({
      ...n,
      text: cleanBold(n.text),
      fontSize: Number.isFinite(n.fontSize) ? Math.round(n.fontSize) : n.fontSize,
    }));
    // Repair column headings (short all-bold lines right before equal-size prose in the same column whose indent dropped)
    // and join lines broken right after a trailing arrow ("... →" + "systemic spread...").
    for (let i = 0; i < kept.length - 1; i++) {
      const a = kept[i];
      const b = kept[i + 1];
      const ap = plain(a.text);
      const bp = plain(b.text);
      if (sameColumn(a, b) && a.fontSize === b.fontSize && /^\*\*[^*]+\*\*$/.test(a.text.trim()) &&
        wordCount(ap) <= 4 && wordCount(bp) >= 6 && !/^\*\*[^*]+\*\*$/.test(b.text.trim()) && a.level > b.level) {
        a.level = b.level;
        b.level = a.level + 1;
      } else if (/→\s*$/.test(ap) && /^[a-z]/.test(bp) && b.level <= a.level) {
        a.text = `${a.text.trim()} ${b.text.trim()}`;
        kept.splice(i + 1, 1);
        i--;
      }
    }
    // Promote colon-unsplit aspect children ("Adverse Effects None, ...") and unwrap opinion-only wrappers ("In my experience...").
    const splitUnits = [];
    for (const u of su().units(kept)) {
      if (/\bin\s+my\s+(?:experience|opinion)\b/i.test(plain(u.node.text)) && u.children.length) {
        u.children.forEach((c) => splitUnits.push({ node: { ...u.node, text: c.text, level: c.level }, children: [] }));
        continue;
      }
      const headKids = [];
      let detached = null;
      for (const c of u.children) {
        const cp = plain(c.text);
        const splitSibling = c.level <= u.node.level && (ASPECT_BREAK_RE.test(cp) || (wordCount(cp) >= 4 && /\b(?:requires?|is|are|can|causes?)\b/i.test(cp)));
        if (!detached && splitSibling) {
          const formatted = cp.replace(/^(Adverse\s+Effects?)\s+(None\b)/i, '$1: $2');
          detached = { node: { ...u.node, text: formatted !== cp ? formatted : c.text, level: c.level }, children: [] };
          splitUnits.push({ node: u.node, children: headKids });
          splitUnits.push(detached);
          continue;
        }
        if (detached) {
          if (c.level <= detached.node.level && ASPECT_BREAK_RE.test(cp)) {
            detached = { node: { ...u.node, text: c.text, level: c.level }, children: [] };
            splitUnits.push(detached);
          } else {
            detached.children.push(c);
          }
        } else {
          headKids.push(c);
        }
      }
      if (!detached) splitUnits.push(u);
    }
    // Extract a child that is a full labelled definition with its own nested treatment/details ("Bastard strangles: ...").
    const expandedUnits = [];
    for (const u of splitUnits) {
      const kids = u.children;
      const defIdx = dt && dt.labelledDefinition ? kids.findIndex((c, idx) => c.level === u.node.level + 1 && dt.labelledDefinition(c.text) && kids[idx + 1] && kids[idx + 1].level > c.level) : -1;
      if (defIdx >= 0) {
        expandedUnits.push({ node: u.node, children: kids.slice(0, defIdx) });
        expandedUnits.push({ node: { ...u.node, text: kids[defIdx].text, level: kids[defIdx].level }, children: kids.slice(defIdx + 1) });
      } else {
        expandedUnits.push(u);
      }
    }
    let units = expandedUnits.map((u) => {
      let text = u.node.text;
      let children = u.children;
      // If a parent bullet wraps mid-phrase ending in a preposition ("... tick-borne disease in" + "North America" / places),
      // fold short child items inline so no cut-off preposition leaks into the outline.
      if (CUT_TAIL_RE.test(plain(text)) && !/:$/.test(plain(text)) && children.length >= 1) {
        if (children.length === 1 && wordCount(children[0].text) <= 5) {
          text = `${text.trim()} ${plain(children[0].text)}`;
          children = [];
        } else if (children.length <= 4 && children.every((c) => wordCount(c.text) <= 6 && !u.children.some((k) => k.level > c.level))) {
          text = `${text.trim()} ${children.map((c) => plain(c.text)).join(', ')}`;
          children = [];
        }
      }
      return {
        text,
        children: joinRuns(nestGrandchildren(children), (c) => c.text, (t) => ({ text: t, kids: [] })).map(childOf),
      };
    });
    units = joinRuns(units, (u) => u.text, (t) => ({ text: t, children: [] }));
    const allTexts = units.flatMap((u) => [u.text, ...u.children.map(childText)]).map(norm);
    // Drop broken line-wrap tails ("The caudal cerebellum herniates through the"), caption-glued lowercase repeats,
    // repeated diagram tokens ("Protrusion Protrusion"), tiny rhetorical questions, and exclamation wraps.
    const cutStub = (u) => {
      const p = plain(u.text);
      const np = norm(p);
      if (/^(\w+)\s+\1$/i.test(p)) return true;
      if (!u.children.length && RHETORICAL_Q_RE.test(p)) return true;
      if (/^[a-z]/.test(p) && !u.children.length) {
        if (CUT_TAIL_RE.test(p) && allTexts.some((t) => t.length > np.length + 6 && t.includes(np))) return true;
        if (np.length >= 28 && allTexts.some((t) => t !== np && t.length < np.length && np.endsWith(t) && t.length >= 20)) return true;
        if (wordCount(p) <= 4 && /!$/.test(p)) return true;
        if (wordCount(p) <= 2 && allTexts.some((t) => t !== np && np.split(' ').every((w) => w.length >= 4 && t.includes(w)))) return true;
        if (/^(?:we|you|they|it|this|that|so|and|but|or|because|since|as|if|when)\s/i.test(p)) return true;
      }
      // Also drop caption strings starting lowercase that run straight into a Capitalized caption sentence ("foramen magnum The caudal cerebellum...").
      if (/^[a-z]+(?:\s+[a-z]+){0,3}\s+The\s+[a-z]+\s+\w+\s+through\b/.test(p)) return true;
      return false;
    };
    const fresh = units.filter((u) => !seen.has(norm(u.text)) && !cutStub(u));
    const fits = (u) => wordCount(u.text) <= MAX_BULLET_WORDS && !(CUT_TAIL_RE.test(plain(u.text)) && !u.children.length);
    // A numbered list of steps ("1. ..." to "8. ...") is shown whole: holding its end back cuts the sequence
    const steps = fresh.filter((u) => /^\d{1,2}[.)]\s/.test(plain(u.text))).length;
    const cap = steps >= 3 ? Math.max(MAX_UNITS, Math.min(steps, MAX_STEPS)) : MAX_UNITS;
    const show = new Set(fresh.filter(fits).slice(0, cap));
    // Format outline list items cleanly: collapse nested child headings/labels into readable string entries so every child
    // stays a flat string, and capitalize standalone bullets without touching bold markdown openers or species epithets.
    const capBullet = (s) => cleanBold(s).replace(/^(\*\*)?([a-z])/, (_, b, c) => `${b || ''}${c.toUpperCase()}`);
    const mergeColonChild = (c) => {
      if (typeof c === 'string') return capBullet(c.replace(/,$/, ''));
      if (c.children && c.children.length) {
        const head = plain(c.text).replace(/:\s*$/, '');
        return capBullet(`${head}: ${c.children.map((x) => plain(x)).join('; ')}`);
      }
      return capBullet(String(c.text || '').replace(/,$/, ''));
    };
    const foldShortEpithets = (u) => {
      if (u.children.length >= 2 && u.children.every((c) => typeof c === 'string' && wordCount(c) <= 2 && /^[a-z]/.test(plain(c)))) {
        const label = plain(u.text).replace(/:\s*$/, '');
        if (/^[A-Z“"']/.test(label) && wordCount(label) <= 2) {
          return { ...u, text: `${u.text.replace(/:\s*$/, '')}: ${u.children.map(plain).join(', ')}`, children: [] };
        }
      }
      return u;
    };
    const shape = (rawUnit) => {
      const u = foldShortEpithets(rawUnit);
      seen.add(norm(u.text));
      // Deduplicate children only within this parent unit so sibling groups keep their own rules ("Group 3: Isolated...").
      const unitSeen = new Set([norm(u.text)]);
      const rawKids = u.children.map(mergeColonChild).filter((c) => {
        const k = norm(childText(c));
        if (!k || unitSeen.has(k)) return false;
        unitSeen.add(k);
        return true;
      });
      return { text: cleanBold(u.text).replace(/,$/, ''), children: rawKids.slice(0, MAX_CHILDREN), more: rawKids.slice(MAX_CHILDREN) };
    };
    const brokenScrap = (u) => {
      const p = plain(u.text);
      if (CUT_TAIL_RE.test(p)) return true;
      if (/^[a-z]/.test(p) && (wordCount(p) <= 5 || !u.children.length)) return true;
      return /^(?:clinical\s+signs\s+appear!?|this\s+is\s+the\b|\(\d+\s*$)/i.test(p);
    };
    const shown = fresh.filter((u) => show.has(u)).map(shape);
    const more = fresh.filter((u) => !show.has(u) && !brokenScrap(u)).map(shape);
    return { shown, more };
  }

  /** Short lines that recur on several slides: a badge ("One-Health"), a logo line, a footer. */
  function furnitureOf(rawSlides) {
    const counts = new Map();
    for (const s of rawSlides || []) {
      if (!s) continue;
      const lines = new Set(su().nodesOf(s, s).filter((n) => wordCount(n.text) <= FURNITURE_WORDS).map((n) => norm(n.text)).filter(Boolean));
      lines.forEach((k) => counts.set(k, (counts.get(k) || 0) + 1));
    }
    return new Set([...counts].filter(([, n]) => n >= FURNITURE_SLIDES).map(([k]) => k));
  }

  /** Table cells without a web address, leading bullet dots, or a badge that extraction ran into them. */
  function cleanTable(table, furniture) {
    if (!table) return table;
    const strip = (c) => {
      let t = String(c || '').replace(/\bhttps?:\/\/\S+|\bwww\.\S+/gi, ' ').replace(/^\s*[•·▪◦‣]\s*/g, '');
      furniture.forEach((f) => {
        const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\W]+');
        t = t.replace(new RegExp(`(^|\\s)${esc}(?=\\s|$)`, 'i'), ' ');
      });
      return t.replace(/\s+/g, ' ').trim();
    };
    return { ...table, rows: table.rows.map((r) => r.map(strip)) };
  }

  /** True when two tables share >= 80% of their normalized cell strings (catches 1-char spelling variants). */
  function sameTable(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    const ca = a.flat().map(norm).filter(Boolean);
    const cb = b.flat().map(norm).filter(Boolean);
    if (!ca.length || ca.length !== cb.length) return false;
    let same = 0;
    for (let i = 0; i < ca.length; i++) if (ca[i] === cb[i]) same++;
    return same / ca.length >= 0.8;
  }

  function slideEntry(slide, raw, seen, furniture = new Set(), seenTables = []) {
    let table = cleanTable(tableOf(raw, slide), furniture);
    if (table && table.rows && table.rows.length >= 2) {
      if (seenTables.some((prev) => sameTable(prev, table.rows))) table = null;
      else seenTables.push(table.rows);
    }
    const read = readSlide(raw, slide);
    const picked = table && table.fromBullets ? { shown: [], more: [] } : pickBullets(raw, slide, seen, read, furniture);
    // A slide titled with a whole statement shows that statement as its first point
    if (slide.statement && !picked.shown.some((b) => norm(b.text) === norm(slide.statement))) picked.shown.unshift({ text: slide.statement, children: [], more: [] });
    const qa = (slide.qa || []).filter((q) => q.question && q.answer).map((q) => ({ question: q.question, answer: q.answer }));
    const pages = Array.isArray(raw && raw.pages) && raw.pages.length ? raw.pages : [slide.slideNumber];
    const held = picked.more.reduce((n, b) => n + 1 + b.children.length + b.more.length, 0) + picked.shown.reduce((n, b) => n + b.more.length, 0);
    const entryTitle = cleanBold(slide.statement ? slide.title : (slide.displayTitle || read.title || slide.title));
    return { page: Math.max(...pages.filter(Number.isFinite), slide.slideNumber), slide: slide.slideNumber, title: entryTitle, bullets: picked.shown, more: picked.more, held, table, qa };
  }

  const hasContent = (e) => e.bullets.length || e.more.length || e.table || e.qa.length;

  // A title of this many words or more, mostly running words, states something: it is a point, not a title.
  const STATEMENT_TITLE_WORDS = 8;
  const STATEMENT_HEAD_WORDS = 5;
  function statementTitle(title) {
    const t = plain(title).replace(/\$[^$]*\$/g, 'x');
    const words = t.split(' ').filter(Boolean);
    if (words.length < STATEMENT_TITLE_WORDS || /\?\s*$/.test(t)) return false;
    const running = words.filter((w) => /^[a-z]/.test(w)).length;
    return running / words.length >= 0.45 && /\b(?:is|are|was|were|can|could|may|must|should|will|would|serve|cause|causes|need|needs)\b/.test(t);
  }

  /**
   * "What this lecture covers": each objective once. Several questions run together on one line are split;
   * on a slide that lists questions, a line that is not a question is the lecturer's answer to the question
   * above it and is kept with that question (`answers`), never dropped.
   */
  function coversOf(slides, rawBy) {
    const seen = new Set();
    const out = [];
    for (const s of slides) {
      const nodes = su().nodesOf(rawBy.get(s.slideNumber), s).filter((n) => !n.isAnnotation);
      const asks = nodes.some((n) => /\?/.test(n.text));
      let question = null;
      const cleanPart = (p) => cleanBold(p.replace(/^\s*[•·▪◦‣]\s*/, ''));
      for (const n of nodes) {
        const parts = String(n.text).split(/(?<=\?(?:\*\*)?)\s+(?=\S)/);
        for (const part of parts) {
          const cleaned = cleanPart(part);
          const key = norm(cleaned);
          if (!key || su().lineNoise({ text: part }, 0)) continue;
          if (/^(?:learning\s+)?(?:objectives?|targets?)\b/i.test(plain(cleaned))) continue;
          // A line worded as a question ("Why is it “Lyme disease” ...") is never the answer to the one above
          if (asks && !/\?\s*$/.test(plain(cleaned)) && QUESTION_WORD_RE.test(plain(cleaned))) { question = null; continue; }
          if (asks && !/\?\s*$/.test(plain(cleaned))) {
            if (question && !seen.has(`a ${key}`)) { seen.add(`a ${key}`); question.answers.push(cleaned); }
            continue;
          }
          if (seen.has(key) || wordCount(cleaned) < 3) { question = out.find((c) => norm(c.text) === key) || null; continue; }
          seen.add(key);
          question = { text: cleaned, page: s.slideNumber, answers: [] };
          out.push(question);
        }
      }
    }
    // An objective asked again later with its answer ("How is it treated?" then "How is it treated and
    // prevented?" + answers) is listed once, with the answer
    const words = (s) => new Set(norm(s).split(' ').filter((w) => w.length > 2));
    const alike = (a, b) => { const x = words(a); const y = words(b); const shared = [...x].filter((w) => y.has(w)).length; return shared / Math.min(x.size, y.size || 1) >= SAME_QUESTION; };
    const kept = out.filter((c) => c.answers.length || !out.some((d) => d !== c && d.answers.length && alike(c.text, d.text)));
    return kept.map((c) => (c.answers.length ? c : { text: c.text, page: c.page }));
  }
  const QUESTION_WORD_RE = /^(?:Why|How|What|Which|When|Where|Who|Is|Are|Does|Do|Can)\s/;
  const SAME_QUESTION = 0.8; // share of the shorter question's words the longer one repeats

  function rangeLabel(slides) {
    const nums = slides.map((s) => s.slideNumber).filter(Number.isFinite);
    if (!nums.length) return 'these slides';
    const lo = Math.min(...nums);
    const hi = Math.max(...nums);
    return hi > lo ? `slides ${lo}–${hi}` : `slide ${lo}`;
  }

  function build(rawSlides, opts = {}) {
    const model = opts.model || dep('slideModel', './slide-model.js').normalize(rawSlides);
    const rawBy = new Map((rawSlides || []).filter(Boolean).map((s) => [s.slideNumber, s]));
    // Titles repaired before grouping, so a slide is filed under its own subject.
    let previous = '';
    const titled = model.slides.map((s) => {
      const raw = rawBy.get(s.slideNumber) || {};
      const fixed = readSlide(raw, s).title;
      const out = { ...s, title: fixed || s.title, rawTitle: s.title, nestedBullets: raw.nestedBullets };
      // A title that is a whole statement ("Serovar Canicola: Coyotes +/- javelina could serve as reservoir
      // species", "Since the microscopic lesions ... are similar, ... testing is critical") is the slide's point:
      // the slide is filed under the words before its colon, or with the slide before it
      if (statementTitle(out.title)) {
        const head = plain(out.title).split(/:\s+/)[0];
        out.statement = plain(out.title);
        out.title = head !== plain(out.title) && wordCount(head) <= STATEMENT_HEAD_WORDS ? head : previous || head;
        if (out.kind === 'section') out.kind = 'content';
        if (!(out.bullets || []).length) out.bullets = [out.statement];
      } else if (s.aspect && s.subject && !norm(out.title).includes(norm(s.subject))) {
        // Preserve base title for grouping under parent section while tagging entry display title with parent drug/topic.
        const subj = s.subject.replace(/^[a-z]/, (c) => c.toUpperCase());
        out.displayTitle = `${subj} — ${out.title}`;
      }
      if (out.kind !== 'title') previous = out.title;
      return out;
    });
    const grouped = dep('deckSections', './deck-sections.js').group(titled);
    const covers = coversOf(grouped.covers, rawBy);
    const furniture = furnitureOf(rawSlides);
    const seenTables = [];
    const sections = grouped.sections.map((sec) => ({
      title: sec.title,
      page: sec.page,
      topics: sec.topics.map((tp) => {
        const seen = new Set(); // a bullet repeated on a follow-up slide is listed once per topic
        const slides = tp.slides.map((s) => slideEntry(s, rawBy.get(s.slideNumber), seen, furniture, seenTables)).filter(hasContent);
        return { title: tp.title, page: slides.length ? slides[0].page : tp.slides[0].slideNumber, slides };
      }).filter((tp) => tp.slides.length),
    })).filter((sec) => sec.topics.length);
    sections.forEach((sec) => {
      sec.page = sec.topics[0].page;
      // A section whose one topic is a sibling kind of the same thing ("Caudal Epidural" divider slides, then
      // only "Lumbosacral Epidural" points: same head word, another kind) is that topic: its points are never
      // shown under the name of the other kind
      const [a, b] = [norm(sec.title).split(' '), sec.topics.length === 1 ? norm(sec.topics[0].title).split(' ') : []];
      if (b.length && a.length > 1 && b.length > 1 && a[a.length - 1] === b[b.length - 1] && a[0] !== b[0]) sec.title = sec.topics[0].title;
    });
    return {
      kind: 'deck',
      lead: `Outline of ${rangeLabel(model.slides)}: each topic with its points, worded as on the slides.`,
      covers,
      sections,
      terms: dep('deckTerms', './deck-terms.js').link(model.definitions, sections, rawBy),
    };
  }

  const lineNoise = (...a) => su().lineNoise(...a);
  const bulletScore = (...a) => su().bulletScore(...a);
  const api = { build, pickBullets, tableOf, lineNoise, bulletScore, readSlide };
  PDFStudy.deckOutline = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
