// 0.2.15 · star-map covers for user-created member cards.
//
// Kept outside star-hall.styles.js because these rules intentionally style the
// member-card deck/editor. The six built-in cards are not given these classes,
// so their original baked artwork and name chips stay untouched.

export default `
/* Only cards carrying one of the five star covers opt into this layer. */
.rtn-legacy-ui .card-editor-card.is-star-cover,
.rtn-legacy-ui .deck-card.is-star-cover {
  container-type: inline-size;
}

/* 0.2.17: built-in cards use a pre-blurred 480×720 backdrop, so the editor no
   longer runs a 24px blur over a full 1024×1536 / 8–12MB art layer. Custom
   star covers still use the runtime blur (their SVGs are only ~170KB). */
.rtn-legacy-ui .card-editor.has-prebblur::before {
  filter: none;
}

/* 0.2.17: a full-screen backdrop blur was re-composited on every card
   transform/switch in the deck and again behind the editor panel. The dark
   overlay + pre-blurred backdrop already give the same look without it. */
.rtn-legacy-ui .cards-overlay {
  background: rgba(4, 5, 9, 0.72);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.rtn-legacy-ui .card-editor-panel {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}

.rtn-legacy-ui .card-editor-card.is-star-cover .card-editor-name,
.rtn-legacy-ui .deck-card.is-star-cover .deck-card-chip {
  display: none;
}

/* The name the user actually typed (trimmed, never translated or invented).
   Both baked lines were removed from the SVGs, so the bottom starts empty. */
.rtn-legacy-ui .card-cover-name {
  position: absolute;
  left: 50%;
  bottom: 7.2%;
  z-index: 3;
  display: block;
  max-width: 84%;
  overflow: hidden;
  color: #ffedc9;
  font-family: Georgia, "Songti SC", "STSong", "SimSun", serif;
  font-size: 19px;
  font-size: clamp(12px, 6.2cqw, 27px);
  font-weight: 600;
  line-height: 1.12;
  letter-spacing: 0.065em;
  text-align: center;
  text-overflow: ellipsis;
  text-shadow: 0 2px 7px rgba(0, 0, 0, 0.76), 0 0 20px rgba(0, 0, 0, 0.4);
  white-space: nowrap;
  pointer-events: none;
  user-select: none;
  transform: translateX(-50%);
}

.rtn-legacy-ui .card-cover-name.is-compact {
  max-width: 88%;
  font-size: 15px;
  font-size: clamp(11px, 4.8cqw, 21px);
  letter-spacing: 0.03em;
}

.rtn-legacy-ui .card-cover-name.is-tight {
  display: -webkit-box;
  max-width: 88%;
  overflow: hidden;
  font-size: 12px;
  font-size: clamp(10px, 3.9cqw, 17px);
  line-height: 1.16;
  letter-spacing: 0.01em;
  overflow-wrap: anywhere;
  white-space: normal;
  word-break: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

/* Accessible cover-swap control on the card face itself. */
.rtn-legacy-ui .card-editor-card .card-cover-swap {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid rgba(255, 245, 222, 0.32);
  border-radius: 999px;
  background: rgba(10, 8, 13, 0.62);
  color: #f9eedb;
  cursor: pointer;
  backdrop-filter: blur(10px) saturate(115%);
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.1);
  transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, transform 0.18s ease;
}

.rtn-legacy-ui .card-editor-card .card-cover-swap:hover {
  border-color: rgba(241, 214, 163, 0.75);
  background: rgba(42, 32, 33, 0.9);
  color: #fff2cd;
  transform: translateY(-1px);
}

.rtn-legacy-ui .card-editor-card .card-cover-swap:focus-visible {
  outline: 2px solid #f2d08e;
  outline-offset: 3px;
}

.rtn-legacy-ui .card-cover-swap-icon {
  width: 17px;
  height: 17px;
}

/* Five-cover picker: live preview, marked current cover, explicit cancel. */
.rtn-legacy-ui .card-cover-picker {
  position: fixed;
  inset: 0;
  z-index: 8;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(5, 4, 9, 0.78);
  backdrop-filter: blur(13px) saturate(110%);
}

.rtn-legacy-ui .card-cover-panel {
  width: min(790px, 95vw);
  max-height: min(90vh, 820px);
  overflow-y: auto;
  padding: 22px;
  border: 1px solid rgba(238, 211, 165, 0.26);
  border-radius: 22px;
  background:
    radial-gradient(80% 55% at 50% 0%, rgba(137, 101, 155, 0.2), transparent 72%),
    linear-gradient(180deg, #221c29, #110f17);
  box-shadow: 0 34px 100px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  color: #f4ecdf;
}

.rtn-legacy-ui .card-cover-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}

.rtn-legacy-ui .card-cover-title {
  margin: 0;
  color: #f8edd8;
  font-family: Georgia, "Songti SC", "STSong", "SimSun", serif;
  font-size: 20px;
  font-weight: 600;
  letter-spacing: 0.08em;
}

.rtn-legacy-ui .card-cover-hint {
  margin: 7px 0 0;
  color: rgba(245, 233, 213, 0.56);
  font-size: 12px;
  line-height: 1.6;
}

.rtn-legacy-ui .card-cover-picker-close {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 50%;
  background: rgba(10, 8, 13, 0.4);
  color: #f3e6cf;
  font-size: 19px;
  line-height: 1;
  cursor: pointer;
}

.rtn-legacy-ui .card-cover-picker-close:hover {
  border-color: rgba(241, 214, 163, 0.56);
  background: rgba(255, 255, 255, 0.12);
}

.rtn-legacy-ui .card-cover-picker-close:focus-visible {
  outline: 2px solid #f2d08e;
  outline-offset: 3px;
}

.rtn-legacy-ui .card-cover-old-note {
  margin: 12px 0 0;
  padding: 8px 10px;
  border: 1px solid rgba(236, 201, 136, 0.22);
  border-radius: 9px;
  background: rgba(236, 201, 136, 0.06);
  color: rgba(247, 232, 204, 0.74);
  font-size: 11.5px;
  line-height: 1.55;
}

.rtn-legacy-ui .card-cover-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin: 17px 0 16px;
}

.rtn-legacy-ui .card-cover-option {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 8px;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: center;
  cursor: pointer;
  transition: transform 0.18s ease;
}

.rtn-legacy-ui .card-cover-option:hover {
  transform: translateY(-2px);
}

.rtn-legacy-ui .card-cover-option:focus-visible {
  outline: 2px solid #f2d08e;
  outline-offset: 4px;
}

.rtn-legacy-ui .card-cover-thumb {
  position: relative;
  display: block;
  overflow: hidden;
  aspect-ratio: 2 / 3;
  border: 2px solid rgba(236, 211, 166, 0.24);
  border-radius: 13px;
  background: #110e15;
  box-shadow: 0 14px 30px rgba(0, 0, 0, 0.4);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}

.rtn-legacy-ui .card-cover-option:hover .card-cover-thumb {
  border-color: rgba(246, 224, 184, 0.68);
}

.rtn-legacy-ui .card-cover-option.is-current .card-cover-thumb {
  border-color: #e8c886;
  box-shadow: 0 0 0 2px rgba(232, 200, 134, 0.22), 0 16px 34px rgba(0, 0, 0, 0.48);
}

.rtn-legacy-ui .card-cover-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
  user-select: none;
}

.rtn-legacy-ui .card-cover-current {
  position: absolute;
  top: 8px;
  left: 50%;
  z-index: 2;
  padding: 3px 9px;
  border: 1px solid rgba(255, 245, 222, 0.36);
  border-radius: 999px;
  background: rgba(16, 12, 20, 0.82);
  color: #ffe8b8;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
  letter-spacing: 0.04em;
  white-space: nowrap;
  transform: translateX(-50%);
  backdrop-filter: blur(8px);
  box-shadow: 0 3px 10px rgba(0, 0, 0, 0.35);
}

.rtn-legacy-ui .card-cover-label {
  color: rgba(247, 236, 216, 0.74);
  font-size: 11.5px;
  letter-spacing: 0.02em;
  line-height: 1.35;
}

.rtn-legacy-ui .card-cover-option.is-current .card-cover-label {
  color: #f7e2b7;
  font-weight: 600;
}

.rtn-legacy-ui .card-cover-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}

.rtn-legacy-ui .card-cover-actions button {
  min-height: 36px;
  padding: 8px 18px;
  border-radius: 999px;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.rtn-legacy-ui .card-cover-cancel {
  border: 1px solid rgba(255, 255, 255, 0.18);
  background: rgba(255, 255, 255, 0.04);
  color: #f2e7d5;
}

.rtn-legacy-ui .card-cover-cancel:hover {
  background: rgba(255, 255, 255, 0.09);
}

.rtn-legacy-ui .card-cover-done {
  border: 1px solid transparent;
  background: linear-gradient(135deg, #f1d79f, #cfa35d);
  color: #24180a;
  font-weight: 600;
  box-shadow: 0 6px 18px rgba(188, 142, 73, 0.24);
}

.rtn-legacy-ui .card-cover-done:hover {
  background: linear-gradient(135deg, #f8e1ad, #d8ae68);
}

.rtn-legacy-ui .card-cover-actions button:focus-visible {
  outline: 2px solid #f2d08e;
  outline-offset: 3px;
}

@media (max-width: 760px) {
  .rtn-legacy-ui .card-cover-picker {
    padding: 10px;
  }

  .rtn-legacy-ui .card-cover-panel {
    width: 96vw;
    max-height: 94vh;
    padding: 16px;
    border-radius: 18px;
  }

  .rtn-legacy-ui .card-cover-title {
    font-size: 18px;
  }

  .rtn-legacy-ui .card-cover-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 10px;
  }

  .rtn-legacy-ui .card-editor-card .card-cover-swap {
    top: 8px;
    right: 8px;
    width: 30px;
    height: 30px;
  }
}

@media (max-width: 480px) {
  .rtn-legacy-ui .card-cover-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (prefers-reduced-motion: reduce) {
  .rtn-legacy-ui .card-cover-option,
  .rtn-legacy-ui .card-cover-thumb,
  .rtn-legacy-ui .card-cover-swap {
    transition: none;
  }
}
`
