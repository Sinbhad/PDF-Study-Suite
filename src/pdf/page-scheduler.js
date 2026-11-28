/**
 * When and where pages are parsed, for pdf-loader.js. What a page holds is decided by parseSinglePage alone;
 * this file only decides how often and how fast it runs:
 *   - a page parsed before (this session, or in an earlier one: parsed-page-cache.js) is not parsed again;
 *   - a page asked for twice while it is being parsed is parsed once;
 *   - in a browser, a long run of pages is spread over extra PDF.js workers (each one a second copy of the
 *     document), because the time goes into PDF.js decoding the pages' pictures, one page at a time per worker;
 *   - between pages the page gets a turn, so clicks and the loading bar are not held up.
 * The loader still puts pages into its cache in page order, so everything downstream sees the same pages in
 * the same order as before. Parsing a page does not depend on what the same document parsed before it
 * (checked page by page on real decks), so a page parsed by a helper worker is the page the main one gives.
 *   begin(arrayBuffer)                     call before PDF.js takes the bytes; returns a token for attach
 *   attach(pdfDoc, token)                  the document to schedule for (ends the helpers of the last one)
 *   schedule(pdfDoc, numbers, parseOne)    -> one promise per page number, in the same order
 *   nextTask()                             resolves on the next turn of the event loop (browser), at once in Node
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const mod = (key, file) => PDFStudy[key] || (typeof require === 'function' ? require(file) : null);
  const pageCache = () => mod('parsedPageCache', './parsed-page-cache.js');

  // Spread over helpers only when this many pages still have to be parsed in one go
  const MIN_PARALLEL = 6;
  const MAX_HELPERS = 3;
  // A helper holds a full copy of the file; above this size only the one worker is used
  const MAX_HELPER_BYTES = 80 * 1024 * 1024;
  // ... and all extra copies together (spare + fastDoc + helpers) hold no more than this many bytes
  const HELPER_BYTES_BUDGET = 160 * 1024 * 1024;
  // On low-memory devices (<4 GB), skip the spare copy for large files to avoid OOM
  const LOW_MEMORY_SPARE_BYTES = 25 * 1024 * 1024;
  // Helpers left idle this long are closed (their copy of the file is freed)
  const HELPER_IDLE_MS = 30000;

  const isBrowser = typeof document !== 'undefined' && typeof Worker !== 'undefined';
  const states = new WeakMap();
  let current = null; // the attached document's state

  function abortError() {
    const err = new Error('Operation cancelled');
    err.name = 'AbortError';
    return err;
  }

  /** Resolves on the next task, so the page can paint and handle input between two parsed pages. */
  function nextTask() {
    if (!isBrowser) return Promise.resolve();
    if (typeof MessageChannel === 'undefined') return new Promise((r) => setTimeout(r, 0));
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(null);
    });
  }

  function helperCount() {
    const nav = root.navigator || {};
    const cores = Number(nav.hardwareConcurrency) || 2;
    const memory = Number(nav.deviceMemory) || 8;
    if (memory < 4) return 0;
    // the page itself and the document's own worker keep a core each
    return Math.max(0, Math.min(MAX_HELPERS, cores - 2));
  }

  const copyBytes = (buf) => {
    if (ArrayBuffer.isView(buf)) return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    return buf.slice(0);
  };

  function begin(arrayBuffer) {
    const bytes = arrayBuffer && arrayBuffer.byteLength ? arrayBuffer.byteLength : 0;
    const canSlice = arrayBuffer && (typeof arrayBuffer.slice === 'function' || ArrayBuffer.isView(arrayBuffer));
    const memory = Number((root.navigator || {}).deviceMemory) || 8;
    const memoryAllows = memory >= 4 || bytes <= LOW_MEMORY_SPARE_BYTES;
    const usable = canSlice && bytes > 0 && bytes <= MAX_HELPER_BYTES && memoryAllows
      && root.pdfjsLib && typeof root.pdfjsLib.getDocument === 'function';
    // PDF.js transfers or detaches raw bytes when opening, so parse-only lanes need their own copy
    let spare = null;
    if (usable) {
      try {
        spare = copyBytes(arrayBuffer);
      } catch (_oom) {
        spare = null;
      }
    }
    return { byteLength: bytes, spare };
  }

  function destroyLane(h) {
    if (!h || h.closed) return;
    h.closed = true;
    h.dead = true;
    if (h.resolvedDoc && typeof h.resolvedDoc.destroy === 'function') {
      const doc = h.resolvedDoc;
      h.resolvedDoc = null;
      h.task = null;
      Promise.resolve().then(() => doc.destroy()).catch(() => {});
      return;
    }
    if (h.task && typeof h.task.destroy === 'function') {
      const task = h.task;
      h.task = null;
      Promise.resolve().then(() => task.destroy()).catch(() => {});
      return;
    }
    if (h.doc) {
      h.doc.then((doc) => doc && typeof doc.destroy === 'function' && doc.destroy()).catch(() => {});
    }
  }

  function closeHelpers(state) {
    if (!state) return;
    clearTimeout(state.idleTimer);
    state.idleTimer = null;
    const docs = state.helpers.slice();
    state.helpers = [];
    if (state.fastDoc) {
      docs.push(state.fastDoc);
      state.fastDoc = null;
    }
    for (const h of docs) destroyLane(h);
  }

  function settleEntry(state, entry, err, page) {
    if (!entry || entry.settled) return;
    entry.settled = true;
    entry.queueItem = null;
    state.inflight.delete(entry.n);
    if (err) entry.reject(err);
    else entry.resolve(page);
  }

  function drainQueue(state, err) {
    const queued = state.queue.splice(0, state.queue.length);
    for (const item of queued) settleEntry(state, item.entry, err, null);
    for (const entry of Array.from(state.inflight.values())) settleEntry(state, entry, err, null);
  }

  function attach(pdfDoc, token) {
    if (current && current.pdfDoc !== pdfDoc) {
      closeHelpers(current);
      current.spare = null;
    }
    const t = token || {};
    const cacheModule = pageCache();
    const state = {
      pdfDoc,
      destroyed: false,
      spare: t.spare || null,
      fastDoc: null,
      fastFailed: false,
      helpers: [],
      queue: [],
      idleTimer: null,
      inflight: new Map(),
      cache: cacheModule ? cacheModule.forDocument(pdfDoc, t.byteLength).catch(() => null) : Promise.resolve(null),
    };
    if (pdfDoc && typeof pdfDoc.destroy === 'function' && !pdfDoc.__schedulerDestroyHooked) {
      const origDestroy = pdfDoc.destroy.bind(pdfDoc);
      pdfDoc.__schedulerDestroyHooked = true;
      pdfDoc.destroy = () => {
        state.destroyed = true;
        closeHelpers(state);
        state.spare = null;
        drainQueue(state, abortError());
        return origDestroy();
      };
    }
    states.set(pdfDoc, state);
    current = state;
    return state;
  }

  function stateOf(pdfDoc) {
    return states.get(pdfDoc) || attach(pdfDoc, null);
  }

  /** Opens a parse-only copy of the document with image decoding disabled (maxImageSize: 1). */
  function openParseDoc(state, fast) {
    const lib = root.pdfjsLib;
    const lane = { doc: null, task: null, resolvedDoc: null, busy: false, dead: false, closed: false, fast: Boolean(fast) };
    lane.doc = Promise.resolve()
      .then(() => {
        if (lane.closed || state.destroyed || !state.spare) return null;
        const task = lib.getDocument({
          data: copyBytes(state.spare),
          fontExtraProperties: true,
          maxImageSize: 1,
          verbosity: 0,
          useWorkerFetch: false,
        });
        lane.task = task && typeof task.destroy === 'function' ? task : null;
        if (lane.closed || state.destroyed) {
          if (lane.task) {
            const t = lane.task;
            lane.task = null;
            Promise.resolve().then(() => t.destroy()).catch(() => {});
          }
          return null;
        }
        return task && task.promise ? task.promise : task;
      })
      .then((doc) => {
        if (!doc) return null;
        if (lane.closed || state.destroyed) {
          if (typeof doc.destroy === 'function') Promise.resolve().then(() => doc.destroy()).catch(() => {});
          return null;
        }
        lane.resolvedDoc = doc;
        return doc;
      })
      .catch(() => null);
    return lane;
  }

  /** Lanes that parse at the same time: parse-only fast lane (plus browser helpers), or main doc fallback. */
  function lanesFor(state, toParse) {
    const canFast = Boolean(state.spare && !state.fastFailed && !state.destroyed && root.pdfjsLib && typeof root.pdfjsLib.getDocument === 'function');
    if (!canFast) return [{ doc: Promise.resolve(state.pdfDoc), busy: false, dead: false, main: true }];
    if (!state.fastDoc || state.fastDoc.dead || state.fastDoc.closed) state.fastDoc = openParseDoc(state, true);
    const lanes = [state.fastDoc];
    if (isBrowser && helperCount() > 0 && toParse >= MIN_PARALLEL) {
      // state.spare and state.fastDoc each hold a full copy; extra helpers stay within HELPER_BYTES_BUDGET
      const affordable = Math.max(0, Math.floor(HELPER_BYTES_BUDGET / Math.max(1, state.spare.byteLength)) - 2);
      const want = Math.max(0, Math.min(helperCount(), affordable, Math.ceil(toParse / MIN_PARALLEL) - 1));
      while (state.helpers.length < want) state.helpers.push(openParseDoc(state, false));
      lanes.push(...state.helpers.filter((h) => !h.dead && !h.closed).slice(0, want));
    }
    clearTimeout(state.idleTimer);
    return lanes;
  }

  function idleLater(state) {
    clearTimeout(state.idleTimer);
    if (!state.helpers.length && !state.fastDoc) return;
    state.idleTimer = setTimeout(() => {
      if (!state.inflight.size) closeHelpers(state);
    }, HELPER_IDLE_MS);
    if (state.idleTimer && state.idleTimer.unref) state.idleTimer.unref();
  }

  function nextQueuedItem(state) {
    while (state.queue.length) {
      const item = state.queue.shift();
      if (!item || !item.entry || item.entry.settled) continue;
      if (state.destroyed || item.entry.waiters <= 0) {
        settleEntry(state, item.entry, abortError(), null);
        continue;
      }
      item.entry.started = true;
      item.entry.queueItem = null;
      return item;
    }
    return null;
  }

  /**
   * Runs the document's queued pages over its active lanes. A failed helper or fast lane falls back to
   * state.pdfDoc cleanly; a page that fails on state.pdfDoc itself fails as it did before.
   */
  function pumpState(state) {
    if (!state.queue.length || state.destroyed) return;
    const lanes = lanesFor(state, state.queue.length);
    const ensureMain = () => {
      if (!lanes.some((l) => l.main && !l.dead)) {
        lanes.push({ doc: Promise.resolve(state.pdfDoc), busy: false, dead: false, main: true });
      }
    };
    const requeueOrAbort = (item) => {
      if (state.destroyed || item.entry.waiters <= 0 || item.entry.settled) {
        settleEntry(state, item.entry, abortError(), null);
        return;
      }
      item.entry.started = false;
      item.entry.queueItem = item;
      state.queue.unshift(item);
    };
    const pump = () => {
      if (state.destroyed) {
        drainQueue(state, abortError());
        return;
      }
      for (const lane of lanes) {
        if (lane.busy || lane.dead || lane.closed || !state.queue.length) continue;
        const item = nextQueuedItem(state);
        if (!item) break;
        lane.busy = true;
        lane.doc
          .then((doc) => {
            if (state.destroyed) throw abortError();
            if (!doc) {
              const err = new Error('helper could not open the document');
              err.__openFailed = true;
              throw err;
            }
            return item.parseOne(doc, item.n);
          })
          .then((page) => {
            lane.busy = false;
            item.settle(item.n, null, page);
          }, (err) => {
            lane.busy = false;
            if (state.destroyed) {
              item.settle(item.n, abortError(), null);
              return;
            }
            if (lane.main) {
              item.settle(item.n, err, null);
              return;
            }
            if (err && err.__openFailed) {
              lane.dead = true;
              if (lane.fast) state.fastFailed = true;
              requeueOrAbort(item);
              if (lanes.every((l) => l.dead)) ensureMain();
              return;
            }
            if (!lane.fast) {
              lane.dead = true;
              requeueOrAbort(item);
              if (lanes.every((l) => l.dead)) ensureMain();
              return;
            }
            // Fast lane opened cleanly, so retry just this page on state.pdfDoc while keeping fast lane alive
            Promise.resolve(item.parseOne(state.pdfDoc, item.n)).then(
              (page) => item.settle(item.n, null, page),
              (mainErr) => item.settle(item.n, mainErr, null)
            );
          })
          .then(() => {
            if (state.queue.length && !state.destroyed) pump();
            else if (lanes.every((l) => !l.busy)) idleLater(state);
          });
      }
    };
    pump();
  }

  /**
   * One promise per page number (same order). Pages come from the cache when it has them; the rest are
   * parsed with parseOne(pdfDoc, pageNumber) and remembered. Optional opts.signal cancels unstarted pages
   * without disrupting another active caller sharing the same inflight page.
   */
  function schedule(pdfDoc, numbers, parseOne, opts) {
    const state = stateOf(pdfDoc);
    const signal = opts && opts.signal;
    const fresh = [];
    const promises = numbers.map((n) => {
      if (state.destroyed || (signal && signal.aborted)) {
        const rejected = Promise.reject(abortError());
        rejected.catch(() => {});
        return rejected;
      }
      let entry = state.inflight.get(n);
      if (!entry) {
        let resolve;
        let reject;
        const promise = new Promise((res, rej) => {
          resolve = res;
          reject = rej;
        });
        promise.catch(() => {});
        entry = { n, promise, resolve, reject, waiters: 0, started: false, settled: false, queueItem: null };
        state.inflight.set(n, entry);
        fresh.push(entry);
      }
      entry.waiters += 1;
      if (!signal) return entry.promise;
      return new Promise((resolve, reject) => {
        let done = false;
        const cleanup = () => {
          if (done) return false;
          done = true;
          signal.removeEventListener('abort', onAbort);
          return true;
        };
        const onAbort = () => {
          if (!cleanup()) return;
          entry.waiters = Math.max(0, entry.waiters - 1);
          if (entry.waiters === 0 && !entry.started && !entry.settled) {
            if (entry.queueItem) {
              const idx = state.queue.indexOf(entry.queueItem);
              if (idx >= 0) state.queue.splice(idx, 1);
            }
            settleEntry(state, entry, abortError(), null);
          }
          reject(abortError());
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.promise.then(
          (page) => { if (cleanup()) resolve(page); },
          (err) => { if (cleanup()) reject(err); }
        );
      });
    });

    if (fresh.length) {
      (async () => {
        const cache = await state.cache;
        if (state.destroyed) {
          for (const entry of fresh) settleEntry(state, entry, abortError(), null);
          return;
        }
        const active = fresh.filter((entry) => !entry.settled && entry.waiters > 0);
        if (!active.length) return;
        const found = cache ? await Promise.all(active.map((entry) => cache.get(entry.n))) : active.map(() => null);
        const queued = [];
        active.forEach((entry, i) => {
          if (entry.settled || entry.waiters <= 0 || state.destroyed) {
            settleEntry(state, entry, abortError(), null);
          } else if (found[i]) {
            entry.started = true;
            settleEntry(state, entry, null, found[i]);
          } else {
            queued.push(entry);
          }
        });
        if (!queued.length) return;
        for (const entry of queued) {
          const item = {
            n: entry.n,
            entry,
            parseOne,
            settle: (_n, err, page) => {
              if (!err && cache) cache.put(page);
              settleEntry(state, entry, err, page);
            },
          };
          entry.queueItem = item;
          state.queue.push(item);
        }
        pumpState(state);
      })().catch((err) => {
        for (const entry of fresh) settleEntry(state, entry, err, null);
      });
    }
    // The caller awaits these in order and stops at the first failure, as the loader always has: a later
    // page that fails too must not be reported as an unhandled rejection
    promises.forEach((p) => p.catch(() => {}));
    return promises;
  }

  PDFStudy.pageScheduler = {
    begin,
    attach,
    schedule,
    nextTask,
    MIN_PARALLEL,
    MAX_HELPER_BYTES,
    HELPER_BYTES_BUDGET,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.pageScheduler;
})(typeof window !== 'undefined' ? window : globalThis);
