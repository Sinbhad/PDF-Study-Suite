/**
 * Picture-crop flashcard dialog: lets a student select a rectangular area on a PDF page via pointer
 * drag or keyboard (arrow keys move, Shift + arrow keys resize, Enter confirms), write a prompt
 * (front) and optional caption (back), and save the crop card into docSession.
 *
 * Geometry helpers (clampRect, rectFromPoints, nudgeRect, resizeFromHandle, pixelRect) are pure
 * and work in Node without a DOM.
 */
(function (root) {
  const PDFStudy = (root.PDFStudy = root.PDFStudy || {});

  const MIN_SIZE = 0.03;
  const STEP = 0.02;
  const RENDER_WIDTH = 1400;
  const MAX_RENDER_SCALE = 3;
  const DEFAULT_RECT = { x: 0.15, y: 0.2, w: 0.7, h: 0.35 };

  const clamp01 = (v) => Math.max(0, Math.min(1, Number(v)));
  const round4 = (v) => Math.round(v * 10000) / 10000;

  function clampRect(raw) {
    const r = raw || DEFAULT_RECT;
    const rawW = Number.isFinite(Number(r.w)) ? Number(r.w) : DEFAULT_RECT.w;
    const rawH = Number.isFinite(Number(r.h)) ? Number(r.h) : DEFAULT_RECT.h;
    const w = Math.max(MIN_SIZE, Math.min(1, rawW));
    const h = Math.max(MIN_SIZE, Math.min(1, rawH));
    const rawX = Number.isFinite(Number(r.x)) ? Number(r.x) : DEFAULT_RECT.x;
    const rawY = Number.isFinite(Number(r.y)) ? Number(r.y) : DEFAULT_RECT.y;
    const x = Math.max(0, Math.min(1 - w, rawX));
    const y = Math.max(0, Math.min(1 - h, rawY));
    return { x, y, w, h };
  }

  function rectFromPoints(a, b) {
    const ax = clamp01(a && a.x);
    const ay = clamp01(a && a.y);
    const bx = clamp01(b && b.x);
    const by = clamp01(b && b.y);
    const x = Math.min(ax, bx);
    const y = Math.min(ay, by);
    const w = Math.max(MIN_SIZE, Math.min(1 - x, Math.abs(bx - ax)));
    const h = Math.max(MIN_SIZE, Math.min(1 - y, Math.abs(by - ay)));
    return clampRect({ x: Math.min(x, 1 - w), y: Math.min(y, 1 - h), w, h });
  }

  function resizeFromHandle(startRect, handle, pt) {
    const r = clampRect(startRect);
    const px = clamp01(pt && pt.x);
    const py = clamp01(pt && pt.y);
    let left = r.x;
    let top = r.y;
    let right = r.x + r.w;
    let bottom = r.y + r.h;
    if (handle.includes('w')) left = Math.min(px, right - MIN_SIZE);
    if (handle.includes('e')) right = Math.max(px, left + MIN_SIZE);
    if (handle.includes('n')) top = Math.min(py, bottom - MIN_SIZE);
    if (handle.includes('s')) bottom = Math.max(py, top + MIN_SIZE);
    return clampRect({ x: left, y: top, w: right - left, h: bottom - top });
  }

  function nudgeRect(rect, key, shiftKey, step) {
    const d = Number.isFinite(step) ? step : STEP;
    const r = clampRect(rect);
    if (key === 'ArrowLeft') {
      return shiftKey
        ? clampRect({ ...r, w: Math.max(MIN_SIZE, r.w - d) })
        : clampRect({ ...r, x: Math.max(0, r.x - d) });
    }
    if (key === 'ArrowRight') {
      return shiftKey
        ? clampRect({ ...r, w: Math.min(1 - r.x, r.w + d) })
        : clampRect({ ...r, x: Math.min(1 - r.w, r.x + d) });
    }
    if (key === 'ArrowUp') {
      return shiftKey
        ? clampRect({ ...r, h: Math.max(MIN_SIZE, r.h - d) })
        : clampRect({ ...r, y: Math.max(0, r.y - d) });
    }
    if (key === 'ArrowDown') {
      return shiftKey
        ? clampRect({ ...r, h: Math.min(1 - r.y, r.h + d) })
        : clampRect({ ...r, y: Math.min(1 - r.h, r.y + d) });
    }
    return null;
  }

  function pixelRect(crop, width, height) {
    const W = Math.max(1, width || 1);
    const H = Math.max(1, height || 1);
    const r = clampRect(crop);
    const x = Math.max(0, Math.min(W - 1, Math.round(r.x * W)));
    const y = Math.max(0, Math.min(H - 1, Math.round(r.y * H)));
    const w = Math.max(1, Math.min(W - x, Math.round(r.w * W)));
    const h = Math.max(1, Math.min(H - y, Math.round(r.h * H)));
    return { x, y, w, h };
  }

  function pageLabelText(pageNumber) {
    const st = PDFStudy.main && PDFStudy.main.appState;
    if (st && st.activeMode === 'slide_deck') return `Slide ${pageNumber}`;
    const printed = PDFStudy.studyViews && PDFStudy.studyViews.printedPage ? PDFStudy.studyViews.printedPage(pageNumber) : '';
    return printed ? `PDF page ${pageNumber} · p. ${printed}` : `Page ${pageNumber}`;
  }

  let dialog = null;
  let session = null;
  let renderToken = 0;

  function buildDialog() {
    if (dialog && dialog.isConnected) return dialog;
    const el = document.createElement('dialog');
    el.className = 'crop-dialog';
    el.id = 'cropCardDialog';
    el.setAttribute('aria-labelledby', 'cropCardTitle');
    el.innerHTML = `
      <header class="crop-dialog-head">
        <div class="crop-dialog-title-wrap">
          <h2 class="crop-dialog-title" id="cropCardTitle">Card from page area</h2>
          <span class="doc-pages" id="cropPageLabel"></span>
        </div>
        <button class="btn btn-ghost btn-sm" id="cropCloseBtn" type="button">Close</button>
      </header>
      <div class="crop-dialog-body">
        <section class="crop-pane" aria-label="Select area on page">
          <div class="crop-stage-wrap">
            <div class="crop-stage" id="cropStage" tabindex="0" role="application"
                 aria-label="Page area selector. Drag to select, or use arrow keys to move and Shift plus arrow keys to resize. Press Enter to confirm.">
              <canvas class="crop-page-canvas" id="cropPageCanvas"></canvas>
              <div class="crop-scrim" id="cropBox" aria-hidden="true">
                <span class="crop-handle crop-handle-nw" data-handle="nw"></span>
                <span class="crop-handle crop-handle-ne" data-handle="ne"></span>
                <span class="crop-handle crop-handle-sw" data-handle="sw"></span>
                <span class="crop-handle crop-handle-se" data-handle="se"></span>
              </div>
            </div>
          </div>
          <p class="crop-hint" id="cropStageHint">Drag on the page to pick an area, or use arrow keys to move, Shift + arrow keys to resize, and Enter to jump to the prompt.</p>
        </section>
        <form class="crop-form" id="cropForm" novalidate>
          <div class="crop-preview-box">
            <span class="eyebrow">Back preview</span>
            <div class="fc-crop-wrap crop-preview-wrap">
              <canvas class="fc-crop-canvas crop-preview-canvas" id="cropPreviewCanvas" aria-label="Preview of selected page area"></canvas>
            </div>
          </div>
          <label class="label" for="cropFrontInput">Front (prompt)</label>
          <textarea class="input fc-textarea" id="cropFrontInput" rows="3" aria-describedby="cropFormHint cropFormError"></textarea>
          <label class="label" for="cropBackInput">Back (optional caption)</label>
          <textarea class="input fc-textarea" id="cropBackInput" rows="2" aria-describedby="cropFormHint cropFormError"></textarea>
          <p class="fc-form-hint" id="cropFormHint">Math goes between dollar signs, like $x^2$.</p>
          <p class="fc-form-error" id="cropFormError" role="alert"></p>
          <div class="fc-form-actions">
            <button class="btn btn-primary" id="cropSaveBtn" type="submit">Save card</button>
            <button class="btn btn-secondary" id="cropCancelBtn" type="button">Cancel</button>
          </div>
        </form>
      </div>
      <p class="sr-only" id="cropCardLive" role="status" aria-live="polite"></p>`;
    document.body.appendChild(el);
    bindDialogEvents(el);
    dialog = el;
    return el;
  }

  function announce(msg) {
    if (!dialog) return;
    const live = dialog.querySelector('#cropCardLive');
    if (!live) return;
    live.textContent = '';
    setTimeout(() => { if (session && live) live.textContent = msg; }, 40);
  }

  function syncOverlayAndPreview() {
    if (!dialog || !session) return;
    const box = dialog.querySelector('#cropBox');
    const pageCanvas = dialog.querySelector('#cropPageCanvas');
    const previewCanvas = dialog.querySelector('#cropPreviewCanvas');
    const r = session.rect;
    box.style.left = `${(r.x * 100).toFixed(3)}%`;
    box.style.top = `${(r.y * 100).toFixed(3)}%`;
    box.style.width = `${(r.w * 100).toFixed(3)}%`;
    box.style.height = `${(r.h * 100).toFixed(3)}%`;
    if (session.ready && pageCanvas.width > 0 && pageCanvas.height > 0 && PDFStudy.hwCrops && PDFStudy.hwCrops.drawCrop) {
      const px = pixelRect(r, pageCanvas.width, pageCanvas.height);
      previewCanvas.style.aspectRatio = `${px.w} / ${px.h}`;
      PDFStudy.hwCrops.drawCrop(pageCanvas, previewCanvas, px);
    }
  }

  function cleanupDialog() {
    if (!dialog) return;
    const pageCanvas = dialog.querySelector('#cropPageCanvas');
    const previewCanvas = dialog.querySelector('#cropPreviewCanvas');
    if (pageCanvas) { pageCanvas.width = 0; pageCanvas.height = 0; }
    if (previewCanvas) { previewCanvas.width = 0; previewCanvas.height = 0; }
    const opener = session && session.opener;
    session = null;
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
  }

  function bindDialogEvents(el) {
    const stage = el.querySelector('#cropStage');
    const form = el.querySelector('#cropForm');
    const frontInput = el.querySelector('#cropFrontInput');
    const backInput = el.querySelector('#cropBackInput');
    const errorEl = el.querySelector('#cropFormError');
    let drag = null;

    const pointOf = (e) => {
      const bounds = stage.getBoundingClientRect();
      return {
        x: bounds.width > 0 ? clamp01((e.clientX - bounds.left) / bounds.width) : 0,
        y: bounds.height > 0 ? clamp01((e.clientY - bounds.top) / bounds.height) : 0,
        bounds,
      };
    };

    stage.addEventListener('pointerdown', (e) => {
      if (!session || e.button > 0) return;
      e.preventDefault();
      const pt = pointOf(e);
      const handleEl = e.target.closest ? e.target.closest('[data-handle]') : null;
      const inBox = e.target.closest ? e.target.closest('#cropBox') : null;
      if (handleEl) {
        drag = { mode: 'resize', handle: handleEl.getAttribute('data-handle'), startRect: { ...session.rect }, startPt: pt, moved: true };
      } else if (inBox) {
        drag = { mode: 'move', startRect: { ...session.rect }, startPt: pt, moved: true };
      } else {
        drag = { mode: 'draw', startRect: { ...session.rect }, startPt: pt, moved: false };
      }
      if (stage.setPointerCapture) {
        try { stage.setPointerCapture(e.pointerId); } catch (_err) {}
      }
      stage.focus({ preventScroll: true });
    });

    stage.addEventListener('pointermove', (e) => {
      if (!session || !drag) return;
      const pt = pointOf(e);
      if (drag.mode === 'move') {
        const dx = pt.x - drag.startPt.x;
        const dy = pt.y - drag.startPt.y;
        session.rect = clampRect({
          x: drag.startRect.x + dx,
          y: drag.startRect.y + dy,
          w: drag.startRect.w,
          h: drag.startRect.h,
        });
      } else if (drag.mode === 'resize') {
        session.rect = resizeFromHandle(drag.startRect, drag.handle, pt);
      } else {
        const dist = Math.hypot((pt.x - drag.startPt.x) * pt.bounds.width, (pt.y - drag.startPt.y) * pt.bounds.height);
        if (dist >= 6) drag.moved = true;
        if (!drag.moved) return;
        session.rect = rectFromPoints(drag.startPt, pt);
      }
      syncOverlayAndPreview();
    });

    const endDrag = (e) => {
      if (!drag) return;
      if (stage.releasePointerCapture) {
        try { stage.releasePointerCapture(e.pointerId); } catch (_err) {}
      }
      if (session && drag.moved) {
        announce(`Selected ${Math.round(session.rect.w * 100)}% by ${Math.round(session.rect.h * 100)}% of the page.`);
      }
      drag = null;
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('keydown', (e) => {
      if (!session) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        frontInput.focus();
        announce('Area selected. Write a prompt for the front of the card.');
        return;
      }
      const next = nudgeRect(session.rect, e.key, e.shiftKey, STEP);
      if (!next) return;
      e.preventDefault();
      e.stopPropagation();
      session.rect = next;
      syncOverlayAndPreview();
      announce(`Area ${Math.round(next.x * 100)}%, ${Math.round(next.y * 100)}%, ${Math.round(next.w * 100)}% by ${Math.round(next.h * 100)}%.`);
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!session) return;
      const validFront = PDFStudy.richBlocks && PDFStudy.richBlocks.hasContent(frontInput.value);
      frontInput.setAttribute('aria-invalid', String(!validFront));
      if (!validFront) {
        errorEl.textContent = 'Write a prompt for the front, then save.';
        frontInput.focus();
        return;
      }
      errorEl.textContent = '';
      const r = clampRect(session.rect);
      const crop = {
        pageNumber: session.pageNumber,
        x: round4(r.x),
        y: round4(r.y),
        w: round4(r.w),
        h: round4(r.h),
      };
      const front = frontInput.value.trim();
      const back = backInput.value.trim();
      const made = PDFStudy.docSession.change(
        (state) => PDFStudy.docState.addUserCard(state, {
          front,
          back,
          crop,
          scope: PDFStudy.docSession.scope(),
          created: Date.now(),
        }),
        { user: true }
      );
      const st = PDFStudy.main && PDFStudy.main.appState;
      if (st && PDFStudy.flashcardDeck) {
        const cards = PDFStudy.flashcardDeck.load(st.generated.flashcards).cards;
        if (st.counts) st.counts.flashcards = cards.length;
        if (PDFStudy.dueBadge) PDFStudy.dueBadge.show(cards);
      }
      if (st && st.activeTab === 'flashcards' && PDFStudy.main && PDFStudy.main.renderActiveTab) {
        PDFStudy.main.renderActiveTab();
      }
      if (PDFStudy.events) PDFStudy.events.setStatus('Picture card saved to Flashcards.');
      const onSaved = session.onSaved;
      el.close();
      if (typeof onSaved === 'function') onSaved(made);
    });

    el.querySelector('#cropCancelBtn').addEventListener('click', () => el.close());
    el.querySelector('#cropCloseBtn').addEventListener('click', () => el.close());
    el.addEventListener('close', cleanupDialog);
  }

  async function renderPageInDialog(el, parsedPdf, pageNumber, mine) {
    const pageCanvas = el.querySelector('#cropPageCanvas');
    const previewCanvas = el.querySelector('#cropPreviewCanvas');
    const page = (parsedPdf.pageCache && parsedPdf.pageCache.get(pageNumber))
      || (parsedPdf.pages || []).find((p) => p && p.pageNumber === pageNumber);
    const pageW = (page && page.width) || 612;
    const scale = Math.min(MAX_RENDER_SCALE, RENDER_WIDTH / Math.max(1, pageW));
    await PDFStudy.pdfLoader.renderPageToCanvas(parsedPdf.pdfDoc, pageNumber, pageCanvas, scale);
    if (mine !== renderToken || !session) return;
    session.ready = true;
    if (previewCanvas) previewCanvas.style.background = '#fff';
    syncOverlayAndPreview();
  }

  function open(opts) {
    if (typeof document === 'undefined') return false;
    const o = opts || {};
    const st = PDFStudy.main && PDFStudy.main.appState;
    const parsedPdf = o.parsedPdf || (st && st.parsedPdf);
    if (!parsedPdf || !parsedPdf.pdfDoc || !PDFStudy.pdfLoader || !PDFStudy.pdfLoader.renderPageToCanvas) {
      if (PDFStudy.events) PDFStudy.events.setStatus('Open a PDF file to crop a card from a page.');
      return false;
    }
    const el = buildDialog();
    if (typeof el.showModal !== 'function' || el.open) return false;
    const total = parsedPdf.numPages || 1;
    const pageNumber = Math.max(1, Math.min(total, parseInt(o.pageNumber || (st && st.currentReaderPage) || 1, 10) || 1));
    const opener = o.opener || document.activeElement;
    session = {
      parsedPdf,
      pageNumber,
      rect: clampRect(o.rect || DEFAULT_RECT),
      opener,
      onSaved: o.onSaved || null,
      ready: false,
    };
    el.querySelector('#cropPageLabel').textContent = pageLabelText(pageNumber);
    const frontInput = el.querySelector('#cropFrontInput');
    const backInput = el.querySelector('#cropBackInput');
    const errorEl = el.querySelector('#cropFormError');
    frontInput.value = '';
    frontInput.setAttribute('aria-invalid', 'false');
    backInput.value = '';
    errorEl.textContent = '';

    const mine = ++renderToken;
    el.showModal();
    syncOverlayAndPreview();
    el.querySelector('#cropStage').focus({ preventScroll: true });
    renderPageInDialog(el, parsedPdf, pageNumber, mine).catch(() => {
      if (mine === renderToken && session) {
        errorEl.textContent = 'Could not render this page image.';
      }
    });
    return true;
  }

  function close() {
    if (dialog && dialog.open) dialog.close();
  }

  function isOpen() {
    return Boolean(dialog && dialog.open);
  }

  PDFStudy.cropCard = {
    MIN_SIZE,
    STEP,
    DEFAULT_RECT,
    clampRect,
    rectFromPoints,
    resizeFromHandle,
    nudgeRect,
    pixelRect,
    open,
    close,
    isOpen,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = PDFStudy.cropCard;
})(typeof window !== 'undefined' ? window : globalThis);
