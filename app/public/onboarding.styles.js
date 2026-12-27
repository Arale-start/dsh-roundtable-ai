export default `
/* First-open tour. It is intentionally a dark stage so the member-card art
   reads as the visual anchor even when the rest of the panel is light. */
.rtn-guide {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 22px;
  isolation: isolate;
  color: #f7f3ea;
  font: inherit;
}

.rtn-guide.is-paused {
  display: none;
}

.rtn-guide-backdrop {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(circle at 14% 8%, rgba(79, 108, 255, 0.34), transparent 36%),
    radial-gradient(circle at 86% 92%, rgba(211, 168, 101, 0.18), transparent 34%),
    linear-gradient(145deg, #090d17 0%, #0c1120 52%, #0a0d17 100%);
  backdrop-filter: blur(16px);
}

.rtn-guide::before {
  position: absolute;
  inset: 0;
  z-index: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.035) 1px, transparent 1px);
  background-size: 44px 44px;
  mask-image: radial-gradient(circle at 50% 48%, black, transparent 82%);
  content: '';
  pointer-events: none;
}

.rtn-guide-panel {
  position: relative;
  z-index: 1;
  width: min(980px, 100%);
  min-height: min(640px, calc(100vh - 32px));
  max-height: min(760px, calc(100vh - 32px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 30px;
  background:
    radial-gradient(circle at 80% 14%, rgba(93, 122, 255, 0.12), transparent 32%),
    linear-gradient(180deg, rgba(23, 30, 47, 0.98), rgba(11, 15, 27, 0.99));
  box-shadow:
    0 42px 130px rgba(0, 0, 0, 0.58),
    0 0 0 1px rgba(255, 255, 255, 0.035) inset,
    0 1px 0 rgba(255, 255, 255, 0.1) inset;
  outline: none;
  animation: rtn-guide-panel-in 0.42s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

.rtn-guide-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 22px 28px 0;
}

.rtn-guide-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  color: rgba(247, 243, 234, 0.9);
}

.rtn-guide-mark {
  width: 22px;
  height: 22px;
  flex: none;
  color: #d6b37a;
}

.rtn-guide-brand-name {
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.rtn-guide-brand-sub {
  padding-left: 9px;
  border-left: 1px solid rgba(255, 255, 255, 0.16);
  color: rgba(247, 243, 234, 0.42);
  font-size: 11px;
  letter-spacing: 0.08em;
}

.rtn-guide-count {
  margin-left: auto;
  color: rgba(247, 243, 234, 0.42);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.18em;
}

.rtn-guide-skip {
  padding: 5px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: rgba(247, 243, 234, 0.48);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  transition: color 0.16s ease, background 0.16s ease;
}

.rtn-guide-skip:hover,
.rtn-guide-skip:focus-visible {
  background: rgba(255, 255, 255, 0.07);
  color: rgba(247, 243, 234, 0.86);
  outline: none;
}

.rtn-guide-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  overflow: auto;
  padding: 26px 48px 14px;
}

.rtn-guide-step {
  animation: rtn-guide-step-in 0.34s cubic-bezier(0.2, 0.8, 0.2, 1) both;
}

.rtn-guide-hero {
  max-width: 700px;
  margin-bottom: 26px;
}

.rtn-guide-kicker {
  display: block;
  margin-bottom: 12px;
  color: #d6b37a;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.24em;
}

.rtn-guide-hero h2,
.rtn-guide-copy h2 {
  margin: 0;
  color: #fcf9f3;
  font-size: clamp(29px, 3.8vw, 42px);
  font-weight: 700;
  line-height: 1.12;
  letter-spacing: -0.035em;
}

.rtn-guide-hero p,
.rtn-guide-copy p {
  margin: 14px 0 0;
  color: rgba(247, 243, 234, 0.63);
  font-size: 13.5px;
  line-height: 1.75;
}

.rtn-guide-modes {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 15px;
}

.rtn-guide-mode {
  --mode-accent: #d6b37a;
  position: relative;
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr);
  gap: 14px;
  overflow: hidden;
  padding: 18px 18px 19px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: 18px;
  background:
    radial-gradient(circle at 100% 0%, rgba(255, 255, 255, 0.07), transparent 42%),
    rgba(255, 255, 255, 0.035);
}

.rtn-guide-mode.is-project {
  --mode-accent: #d6b37a;
}

.rtn-guide-mode.is-debate {
  --mode-accent: #7c94ff;
}

.rtn-guide-mode::after {
  position: absolute;
  top: 0;
  right: 0;
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background: radial-gradient(circle, color-mix(in srgb, var(--mode-accent) 18%, transparent), transparent 66%);
  content: '';
  pointer-events: none;
}

.rtn-guide-mode-icon {
  position: relative;
  z-index: 1;
  width: 46px;
  height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 1px solid color-mix(in srgb, var(--mode-accent) 34%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--mode-accent) 12%, transparent);
  color: var(--mode-accent);
}

.rtn-guide-mode-icon svg {
  width: 23px;
  height: 23px;
}

.rtn-guide-mode-copy {
  position: relative;
  z-index: 1;
  min-width: 0;
}

.rtn-guide-mode-eyebrow {
  display: block;
  color: var(--mode-accent);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.18em;
}

.rtn-guide-mode-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
  margin-top: 5px;
}

.rtn-guide-mode-title-row h3 {
  margin: 0;
  color: #fcf9f3;
  font-size: 20px;
  font-weight: 650;
  line-height: 1.2;
}

.rtn-guide-mode-tag {
  padding: 4px 8px;
  border: 1px solid color-mix(in srgb, var(--mode-accent) 28%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--mode-accent) 8%, transparent);
  color: color-mix(in srgb, var(--mode-accent) 86%, white);
  font-size: 10px;
  line-height: 1;
}

.rtn-guide-mode-copy p {
  margin: 10px 0 0;
  color: rgba(247, 243, 234, 0.58);
  font-size: 12px;
  line-height: 1.68;
}

.rtn-guide-mode-points,
.rtn-guide-points {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 13px 0 0;
  padding: 0;
  list-style: none;
}

.rtn-guide-mode-points li,
.rtn-guide-points li {
  position: relative;
  padding-left: 14px;
  color: rgba(247, 243, 234, 0.74);
  font-size: 11.5px;
  line-height: 1.45;
}

.rtn-guide-mode-points li::before,
.rtn-guide-points li::before {
  position: absolute;
  top: 0.62em;
  left: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--mode-accent, #d6b37a);
  content: '';
}

.rtn-guide-split {
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
  align-items: center;
  gap: 28px;
}

.rtn-guide-copy {
  min-width: 0;
}

.rtn-guide-copy h2 {
  font-size: clamp(27px, 3.3vw, 38px);
}

.rtn-guide-copy p {
  max-width: 405px;
}

.rtn-guide-cards-split {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr);
  align-items: center;
  gap: 22px;
}

.rtn-guide-api-art {
  position: relative;
  height: 330px;
  min-width: 0;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.075);
  border-radius: 22px;
  background:
    radial-gradient(circle at 52% 43%, rgba(88, 115, 255, 0.24), transparent 31%),
    radial-gradient(circle at 90% 90%, rgba(211, 168, 101, 0.11), transparent 32%),
    rgba(255, 255, 255, 0.025);
}

.rtn-guide-api-art::before {
  position: absolute;
  top: 49%;
  left: 50%;
  width: 270px;
  height: 270px;
  border: 1px solid rgba(123, 147, 255, 0.16);
  border-radius: 50%;
  box-shadow:
    0 0 0 26px rgba(123, 147, 255, 0.035),
    0 0 0 58px rgba(123, 147, 255, 0.02);
  content: '';
  transform: translate(-50%, -50%);
}

.rtn-guide-api-hub {
  position: absolute;
  top: 46%;
  left: 46%;
  width: 138px;
  height: 138px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1px solid rgba(144, 164, 255, 0.54);
  border-radius: 50%;
  background:
    radial-gradient(circle at 35% 28%, rgba(127, 151, 255, 0.36), transparent 43%),
    linear-gradient(145deg, rgba(28, 38, 73, 0.94), rgba(10, 14, 28, 0.96));
  box-shadow:
    0 0 46px rgba(80, 108, 255, 0.28),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
  transform: translate(-50%, -50%);
}

.rtn-guide-api-hub span {
  color: #f5f1e8;
  font-size: 30px;
  font-weight: 700;
  letter-spacing: -0.06em;
  line-height: 1;
}

.rtn-guide-api-hub small {
  color: rgba(247, 243, 234, 0.43);
  font-size: 8px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}

.rtn-guide-api-chip {
  position: absolute;
  z-index: 2;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  background: rgba(12, 17, 31, 0.78);
  color: rgba(247, 243, 234, 0.78);
  font-size: 9.5px;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.2);
}

.rtn-guide-api-chip i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  box-shadow: 0 0 8px currentColor;
}

.rtn-guide-api-chip.chip-a { top: 34px; left: 25px; }
.rtn-guide-api-chip.chip-b { top: 27px; right: 105px; }
.rtn-guide-api-chip.chip-c { bottom: 116px; left: 17px; }
.rtn-guide-api-chip.chip-d { top: 137px; right: 17px; }

.rtn-guide-api-sheet {
  position: absolute;
  right: 15px;
  bottom: 14px;
  width: 236px;
  padding: 12px 13px 11px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 15px;
  background: rgba(18, 24, 42, 0.88);
  box-shadow: 0 18px 42px rgba(0, 0, 0, 0.34);
  backdrop-filter: blur(10px);
}

.rtn-guide-api-sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 9px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.09);
}

.rtn-guide-api-sheet-head strong {
  color: #f5f1e8;
  font-size: 11.5px;
  font-weight: 650;
}

.rtn-guide-api-sheet-head span {
  color: rgba(247, 243, 234, 0.35);
  font-size: 9px;
}

.rtn-guide-api-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-top: 9px;
}

.rtn-guide-api-row span {
  flex: none;
  color: rgba(247, 243, 234, 0.38);
  font-size: 9px;
}

.rtn-guide-api-row code {
  max-width: 154px;
  overflow: hidden;
  color: rgba(208, 218, 255, 0.83);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-guide-fan-stage {
  position: relative;
  min-width: 0;
  height: 342px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.075);
  border-radius: 22px;
  background:
    radial-gradient(circle at 50% 52%, rgba(212, 171, 108, 0.15), transparent 30%),
    radial-gradient(circle at 50% 50%, rgba(81, 108, 255, 0.13), transparent 54%),
    rgba(255, 255, 255, 0.02);
}

.rtn-guide-fan-stage::before {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 340px;
  height: 340px;
  border: 1px solid rgba(213, 178, 107, 0.12);
  border-radius: 50%;
  content: '';
  transform: translate(-50%, -50%);
}

.rtn-guide-fan {
  position: relative;
  flex: none;
  width: 476px;
  height: 282px;
  transform: scale(var(--guide-fan-scale, 1));
}

.rtn-guide-fan::after {
  position: absolute;
  bottom: 2px;
  left: 50%;
  width: 330px;
  height: 30px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.46);
  filter: blur(14px);
  content: '';
  transform: translateX(-50%);
}

.rtn-guide-fan-card {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 132px;
  height: 198px;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 15px;
  background: #101522;
  box-shadow:
    0 18px 34px rgba(0, 0, 0, 0.38),
    0 0 0 1px rgba(0, 0, 0, 0.26);
  transform:
    translate(-50%, -50%)
    translateX(var(--guide-x))
    translateY(var(--guide-y))
    rotate(var(--guide-rot));
  animation: rtn-guide-fan-in 0.55s cubic-bezier(0.2, 0.8, 0.2, 1) var(--guide-delay) both;
}

.rtn-guide-fan-card::after {
  position: absolute;
  inset: 55% 0 0;
  background: linear-gradient(180deg, transparent, rgba(4, 7, 15, 0.58));
  content: '';
  pointer-events: none;
}

.rtn-guide-fan-card img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.rtn-guide-fan-caption {
  position: relative;
  z-index: 2;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 5px;
  padding: 0 18px 16px;
}

.rtn-guide-fan-caption span {
  padding: 4px 8px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 999px;
  background: rgba(10, 14, 27, 0.64);
  color: rgba(247, 243, 234, 0.52);
  font-size: 9px;
}

.rtn-guide-skill-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 20px;
}

.rtn-guide-skill-chips span {
  padding: 6px 10px;
  border: 1px solid rgba(214, 179, 122, 0.2);
  border-radius: 999px;
  background: rgba(214, 179, 122, 0.08);
  color: rgba(244, 218, 174, 0.86);
  font-size: 10.5px;
}

.rtn-guide-note {
  margin-top: 18px !important;
  color: rgba(247, 243, 234, 0.38) !important;
  font-size: 11px !important;
}

.rtn-guide-foot {
  flex: none;
  display: flex;
  align-items: center;
  gap: 16px;
  min-height: 82px;
  padding: 17px 28px 21px;
  border-top: 1px solid rgba(255, 255, 255, 0.075);
}

.rtn-guide-dots {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-right: auto;
}

.rtn-guide-dot {
  display: block;
  width: 24px;
  height: 4px;
  border-radius: 99px;
  background: rgba(255, 255, 255, 0.13);
  transition: width 0.24s ease, background 0.24s ease;
}

.rtn-guide-dot.done {
  background: rgba(255, 255, 255, 0.34);
}

.rtn-guide-dot.active {
  width: 38px;
  background: linear-gradient(90deg, #7e95ff, #d9b477);
}

.rtn-guide-actions {
  display: flex;
  align-items: center;
  gap: 9px;
}

.rtn-guide-back {
  padding: 7px 4px;
  border: 0;
  background: transparent;
  color: rgba(247, 243, 234, 0.45);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.rtn-guide-back:hover,
.rtn-guide-back:focus-visible {
  color: rgba(247, 243, 234, 0.82);
  outline: none;
}

.rtn-guide-btn {
  min-height: 42px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 17px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.055);
  color: rgba(247, 243, 234, 0.76);
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease, transform 0.16s ease;
}

.rtn-guide-btn:hover,
.rtn-guide-btn:focus-visible {
  border-color: rgba(255, 255, 255, 0.24);
  background: rgba(255, 255, 255, 0.1);
  color: #fff;
  outline: none;
  transform: translateY(-1px);
}

.rtn-guide-btn.primary {
  border-color: transparent;
  background: linear-gradient(135deg, #607cff 0%, #455ee9 100%);
  color: #fff;
  box-shadow:
    0 12px 28px rgba(56, 78, 219, 0.32),
    inset 0 1px 0 rgba(255, 255, 255, 0.22);
}

.rtn-guide-btn.primary:hover,
.rtn-guide-btn.primary:focus-visible {
  background: linear-gradient(135deg, #718cff 0%, #5069f0 100%);
}

.rtn-guide-arrow {
  width: 15px;
  height: 15px;
}

@keyframes rtn-guide-panel-in {
  from {
    opacity: 0;
    transform: translateY(16px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@keyframes rtn-guide-step-in {
  from {
    opacity: 0;
    transform: translateY(10px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes rtn-guide-fan-in {
  from {
    opacity: 0;
    margin-top: 20px;
  }
  to {
    opacity: 1;
    margin-top: 0;
  }
}

@media (max-width: 860px) {
  .rtn-guide {
    padding: 12px;
  }

  .rtn-guide-panel {
    min-height: 0;
    max-height: calc(100vh - 24px);
    border-radius: 23px;
  }

  .rtn-guide-head {
    padding: 18px 20px 0;
  }

  .rtn-guide-body {
    justify-content: flex-start;
    padding: 22px 24px 10px;
  }

  .rtn-guide-foot {
    padding: 14px 20px 17px;
  }

  .rtn-guide-modes,
  .rtn-guide-split,
  .rtn-guide-cards-split {
    grid-template-columns: 1fr;
  }

  .rtn-guide-hero {
    margin-bottom: 20px;
  }

  .rtn-guide-api-art {
    height: 300px;
  }

  .rtn-guide-fan-stage {
    height: 315px;
  }

  .rtn-guide-fan {
    --guide-fan-scale: 0.9;
  }

  .rtn-guide-copy p {
    max-width: none;
  }
}

@media (max-width: 560px) {
  .rtn-guide-brand-sub,
  .rtn-guide-count {
    display: none;
  }

  .rtn-guide-skip {
    margin-left: auto;
  }

  .rtn-guide-hero h2,
  .rtn-guide-copy h2 {
    font-size: 27px;
  }

  .rtn-guide-mode {
    padding: 15px;
  }

  .rtn-guide-api-art {
    height: 255px;
  }

  .rtn-guide-api-sheet {
    right: 10px;
    bottom: 10px;
    width: 205px;
    padding: 10px 11px;
  }

  .rtn-guide-api-chip.chip-b {
    right: 28px;
  }

  .rtn-guide-api-chip.chip-c {
    bottom: 102px;
  }

  .rtn-guide-fan-stage {
    height: 262px;
  }

  .rtn-guide-fan {
    --guide-fan-scale: 0.68;
  }

  .rtn-guide-fan-caption {
    padding-bottom: 10px;
  }

  .rtn-guide-foot {
    flex-wrap: wrap;
    gap: 10px;
  }

  .rtn-guide-actions {
    margin-left: auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rtn-guide-panel,
  .rtn-guide-step,
  .rtn-guide-fan-card {
    animation: none;
  }

  .rtn-guide-dot,
  .rtn-guide-btn {
    transition: none;
  }
}
`
