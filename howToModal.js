// howToModal.js
import { createHowToCarousel } from './modalKit.js';

const carousel = createHowToCarousel({
  modalId:    'howto-modal',
  openBtnId:  'howto-open',
  closeBtnId: 'howto-close',
  prevBtnId:  'howto-prev',
  nextBtnId:  'howto-next',
  dotsId:     'howto-dots',
});

if (carousel) {
  // --- tiny public API (handy while you draft the Phrase Panel text) ---
  window.howto = {
    open: carousel.open,
    close: carousel.close,
    setPage: (n) => carousel.go(Number(n) || 0),
    setPhrasePanelHTML(html) {
      // Phrase Panel is page 5 ⇒ index 4 (data-page="4")
      const phrase = carousel.modal.querySelector('.howto-page[data-page="4"]');
      if (!phrase) return;
      // Replace the first paragraph after the h3 (keeps the heading)
      const p = phrase.querySelector('p');
      if (p) p.innerHTML = html;
    }
  };
}
