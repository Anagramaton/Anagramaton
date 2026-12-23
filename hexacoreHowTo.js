// hexacoreHowTo.js
import { createHowToCarousel } from './modalKit.js';

// --- Route #howto-open depending on game mode ---
// hexacoreHowTo.js is loaded before howToModal.js, so this listener
// registers first. At the target element, listeners fire in registration
// order, so ours fires before howToModal.js's handler.
const routeBtn = document.getElementById('howto-open');
if (routeBtn) {
  routeBtn.addEventListener('click', (e) => {
    if (document.body.classList.contains('hx-active')) {
      e.stopImmediatePropagation(); // prevent howToModal.js handler from firing
      window.hxHowto?.open();
    }
    // else: howToModal.js click handler runs normally
  });
}

const carousel = createHowToCarousel({
  modalId:    'hx-howto-modal',
  closeBtnId: 'hx-howto-close',
  prevBtnId:  'hx-howto-prev',
  nextBtnId:  'hx-howto-next',
  dotsId:     'hx-howto-dots',
});

if (carousel) {
  // --- public API ---
  window.hxHowto = {
    open: carousel.open,
    close: carousel.close,
    setPage: (n) => carousel.go(Number(n) || 0),
  };
}
