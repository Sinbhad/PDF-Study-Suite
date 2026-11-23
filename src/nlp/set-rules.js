/**
 * Set Rules: the set relations a section defines precisely enough for a program to decide them, read from its
 * definition boxes and sentences (never from its title). Pure and DOM-free.
 *   read(sentences) -> { subset, proper, powerset } each { statement, page } | null
 *     subset    "The set A is a subset of B ... if and only if every element of A is also an element of B."
 *     proper    "... A is a subset of B but A ≠ B, we write A ⊂ B and say that A is a proper subset of B."
 *     powerset  "the power set of S is the set of all subsets of the set S"
 *   sentences: [{ text, page }] (section-rules.js: running text and definition boxes)
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const SUBSET_RE = /\bis\s+a\s+subset\s+of\b[^.]*\bif\s+and\s+only\s+if\s+every\s+element\s+of\b/i;
  const PROPER_RE = /\bproper\s+subset\b/i;
  const NOT_EQUAL_RE = /≠|\\ne(?:q)?\b|\bnot\s+equal\b|\bbut\s+that\s+\$?[A-Z]\$?\s*\\?ne/i;
  const POWERSET_RE = /\bpower\s+set\s+of\s+\$?[A-Z]\$?\s+is\s+the\s+set\s+of\s+all\s+subsets\b/i;

  const plain = (s) => String(s || '').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();

  function read(sentences) {
    const find = (test) => {
      const s = (sentences || []).find((x) => test(String(x.text || '')));
      return s ? { statement: plain(s.text), page: s.page || null } : null;
    };
    return {
      subset: find((t) => SUBSET_RE.test(t)),
      proper: find((t) => PROPER_RE.test(t) && NOT_EQUAL_RE.test(t)),
      powerset: find((t) => POWERSET_RE.test(t)),
    };
  }

  function findExtraPage(lines, re, fallback) {
    if (Array.isArray(lines)) {
      const hit = lines.find((l) => l && l.pageNumber && re.test(String(l.text || '')));
      if (hit) return hit.pageNumber;
    }
    return fallback || null;
  }

  /** Extracts empty-set vs singleton, Cartesian product, and power-set cardinality rules when taught. */
  function readExtras({ text, lines, startPage } = {}) {
    const t = String(text || '');
    const basePage = startPage || (lines && lines[0] && lines[0].pageNumber) || null;
    const out = [];
    if (/\bempty\s+set\b/i.test(t) && /empty\s+folder|\{\s*\\emptyset\s*\}|Ø/i.test(t)) {
      const p = findExtraPage(lines, /empty\s+folder|\{\s*\\emptyset\s*\}/i, basePage);
      out.push({
        front: 'Empty set vs singleton containing the empty set',
        back: 'The empty set has 0 elements (|emptyset| = 0), whereas {emptyset} has 1 element (emptyset itself).',
        category: 'Rule', kind: 'rule', sourceKind: 'rule', page: p,
        rule: { kind: 'set-extra', subtype: 'empty-singleton', page: p, statement: 'The empty set has 0 elements, while {emptyset} is a singleton set of size 1 containing the empty set.' },
      });
    }
    if (/Cartesian\s+product/i.test(t) && /ordered\s+pairs/i.test(t)) {
      const p = findExtraPage(lines, /Cartesian\s+product/i, basePage);
      out.push({
        front: 'Cartesian product and ordered pairs',
        back: 'A x B is the set of ordered pairs (a, b) with a in A and b in B; (a, b) != (b, a) unless a = b.',
        category: 'Rule', kind: 'rule', sourceKind: 'rule', page: p,
        rule: { kind: 'set-extra', subtype: 'cartesian', page: p, statement: 'A x B contains all ordered pairs (a, b) with a in A and b in B, and has size |A| * |B|.' },
      });
    }
    if (/\bpower\s+set\s+of\b/i.test(t)) {
      const p = findExtraPage(lines, /\bpower\s+set\s+of\b/i, basePage);
      out.push({
        front: 'Power set cardinality rule',
        back: 'If a finite set S has n elements, its power set P(S) has 2^n elements.',
        category: 'Rule', kind: 'rule', sourceKind: 'rule', page: p,
        rule: { kind: 'count', what: 'powerset', page: p, statement: 'The power set of an n-element set contains 2^n subsets.' },
      });
    }
    return out;
  }

  const api = { read, readExtras };
  PDFStudy.setRules = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
