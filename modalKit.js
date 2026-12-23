// modalKit.js — behaviour shared by the round-over and How-To modals (the .rom markup)

const HIDDEN_CLASS = 'rom--hidden';
const OPEN_BODY_CLASS = 'rom-open';

/**
 * Open / close / focus-trap for a .rom modal.
 *  - focusTarget(dialog)  element that gets focus when focus escapes the dialog (and on open, unless initialFocus is given)
 *  - initialFocus()       optional: element focused when the modal opens
 *  - ariaHidden           also keep aria-hidden in sync with the open state
 * open(beforeFocus) runs the optional callback after the modal is shown and before focus moves.
 */
export function createModalController({ modal, focusTarget, initialFocus = null, ariaHidden = false }) {
  let lastFocused = null;
  let focusHandler = null;

  function trapFocus(enable) {
    if (enable && !focusHandler) {
      focusHandler = () => {
        const dialog = modal.querySelector('.rom__dialog');
        if (!dialog) return;
        if (!dialog.contains(document.activeElement)) focusTarget(dialog).focus();
      };
      document.addEventListener('focusin', focusHandler);
    } else if (!enable && focusHandler) {
      document.removeEventListener('focusin', focusHandler);
      focusHandler = null;
    }
  }

  function open(beforeFocus) {
    lastFocused = document.activeElement;
    modal.classList.remove(HIDDEN_CLASS);
    if (ariaHidden) modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add(OPEN_BODY_CLASS);
    beforeFocus?.();
    (initialFocus ? initialFocus() : focusTarget(modal.querySelector('.rom__dialog'))).focus();
    trapFocus(true);
  }

  function close() {
    modal.classList.add(HIDDEN_CLASS);
    if (ariaHidden) modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove(OPEN_BODY_CLASS);
    trapFocus(false);
    if (lastFocused && lastFocused.focus) lastFocused.focus();
  }

  const isOpen = () => !modal.classList.contains(HIDDEN_CLASS);

  return { open, close, isOpen };
}

/**
 * Multi-page "How to Play" modal: pages are the .howto-page sections inside the modal, with dot, Back/Next and
 * keyboard (Esc, arrows) navigation. Returns { modal, open, close, go }, or null when the modal isn't on the page.
 */
export function createHowToCarousel({ modalId, closeBtnId, prevBtnId, nextBtnId, dotsId, openBtnId = null }) {
  const $ = (id) => document.getElementById(id);
  const modal    = $(modalId);
  const openBtn  = openBtnId ? $(openBtnId) : null;
  const closeBtn = $(closeBtnId);
  const prevBtn  = $(prevBtnId);
  const nextBtn  = $(nextBtnId);
  const dotsWrap = $(dotsId);

  if (!modal) return null; // guard if modal isn't on page

  const pages = Array.from(modal.querySelectorAll('.howto-page'));
  let page = 0;

  const controller = createModalController({
    modal,
    focusTarget:  (dialog) => nextBtn || closeBtn || dialog,
    initialFocus: () => nextBtn || closeBtn || modal,
    ariaHidden:   true,
  });

  // --- dots ---
  function buildDots() {
    if (!dotsWrap) return;
    dotsWrap.innerHTML = '';
    pages.forEach((_, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'howto-dot';
      b.dataset.dot = String(i);
      b.setAttribute('aria-label', `Go to page ${i + 1}`);
      b.setAttribute('aria-controls', modalId);
      b.style.all = 'unset'; // reset so we can style inline below
      b.style.display = 'inline-block';
      b.style.margin = '0 4px';
      b.style.verticalAlign = 'middle';
      dotsWrap.appendChild(b);
    });
  }

  function setDotStyles() {
    if (!dotsWrap) return;
    const dots = dotsWrap.querySelectorAll('.howto-dot');
    dots.forEach((d, i) => {
      d.style.width = '8px';
      d.style.height = '8px';
      d.style.borderRadius = '50%';
      d.style.border = `1.5px solid ${i === page ? '#f59e0b' : 'rgba(245,158,11,0.4)'}`;
      d.style.background = i === page ? '#f59e0b' : 'transparent';
      d.style.opacity = '1';
      d.style.cursor = 'pointer';
      d.setAttribute('aria-current', i === page ? 'true' : 'false');
      d.tabIndex = 0;
    });
  }

  // --- render / nav ---
  function render() {
    pages.forEach((sec, i) => { sec.hidden = (i !== page); });
    if (prevBtn) prevBtn.disabled = page === 0;
    if (nextBtn) nextBtn.disabled = page === pages.length - 1;
    setDotStyles();
  }

  function go(n) {
    page = Math.max(0, Math.min(pages.length - 1, n));
    render();
  }

  // --- open / close (always restart on the first page) ---
  const open = () => controller.open(() => { page = 0; render(); });
  const close = () => controller.close();

  // --- events ---
  openBtn?.addEventListener('click', open);
  closeBtn?.addEventListener('click', close);
  modal.querySelector('.rom__backdrop')?.addEventListener('click', close);
  prevBtn?.addEventListener('click', () => go(page - 1));
  nextBtn?.addEventListener('click', () => go(page + 1));

  // dots (click + keyboard)
  dotsWrap?.addEventListener('click', (e) => {
    const dot = e.target.closest('.howto-dot'); if (!dot) return;
    go(Number(dot.dataset.dot || 0));
  });
  dotsWrap?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const dot = e.target.closest('.howto-dot'); if (!dot) return;
    e.preventDefault();
    go(Number(dot.dataset.dot || 0));
  });

  document.addEventListener('keydown', (e) => {
    if (!controller.isOpen()) return;
    if (e.key === 'Escape') close();
    if (e.key === 'ArrowRight') go(page + 1);
    if (e.key === 'ArrowLeft') go(page - 1);
  });

  // --- init ---
  buildDots();
  render();

  return { modal, open, close, go };
}
