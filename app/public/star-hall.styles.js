// 星图厅 · non-card theme for the native roundtable panel.
//
// This layer deliberately leaves the member-card deck, card editor, seat map
// (.debate-cinema) and onboarding artwork untouched. Everything is scoped to
// .rtn-app / .rtn-legacy-ui so it cannot leak into the DSH host or the card UI.

export default `
/* ------------------------------------------------------------------ tokens */
.rtn-app {
  --star-bg: var(--rtn-bg);
  --star-panel: var(--rtn-layer);
  --star-panel-2: var(--rtn-layer-2);
  --star-side: var(--rtn-layer-2);
  --star-overlay: var(--rtn-overlay);
  --star-line: var(--rtn-border);
  --star-line-soft: color-mix(in srgb, var(--rtn-border) 68%, transparent);
  --star-ink: var(--rtn-text);
  --star-dim: var(--rtn-muted);
  --star-blue: var(--rtn-brand);
  --star-blue-deep: color-mix(in srgb, var(--rtn-brand) 84%, #2346d6);
  --star-action: #3f63e8;
  --star-tint: color-mix(in srgb, var(--rtn-brand) 11%, transparent);
  --star-tint-strong: color-mix(in srgb, var(--rtn-brand) 18%, transparent);
  --star-ok: #168265;
  --star-warn: #a87432;
  --star-danger: #d85050;
  --star-danger-solid: #c43c3c;
  --star-shadow: 0 12px 38px color-mix(in srgb, var(--rtn-text) 7%, transparent), 0 3px 8px color-mix(in srgb, var(--rtn-text) 4%, transparent);
  --star-pop-shadow: 0 18px 50px color-mix(in srgb, var(--rtn-text) 14%, transparent), 0 3px 10px color-mix(in srgb, var(--rtn-text) 6%, transparent);
  --star-radius: 17px;
  --star-rail-clearance: 104px;
}

.rtn-app.rtn-star-light {
  color-scheme: light;
  --rtn-bg: #f7f8fb;
  --rtn-layer: #ffffff;
  --rtn-layer-2: #f1f4f9;
  --rtn-overlay: #ffffff;
  --rtn-border: #e5e9f1;
  --rtn-border-strong: #d5dce8;
  --rtn-brand: #3f63e8;
  --rtn-text: #192337;
  --rtn-muted: #63718a;
  --rtn-sidebar: #f7f8fb;
  --star-bg: #f7f8fb;
  --star-panel: #ffffff;
  --star-panel-2: #f1f4f9;
  --star-side: #f7f8fb;
  --star-overlay: #ffffff;
  --star-line: #e5e9f1;
  --star-line-soft: #edf0f5;
  --star-ink: #192337;
  --star-dim: #63718a;
  --star-blue: #3f63e8;
  --star-blue-deep: #2d50df;
  --star-action: #3f63e8;
  --star-tint: #eaf0ff;
  --star-tint-strong: #dce6ff;
  --star-ok: #168265;
  --star-warn: #a87432;
  --star-danger: #d85050;
  --star-danger-solid: #c43c3c;
  --star-shadow: 0 12px 38px rgba(25, 46, 85, 0.07), 0 3px 8px rgba(25, 46, 85, 0.035);
  --star-pop-shadow: 0 18px 50px rgba(25, 46, 85, 0.16), 0 3px 10px rgba(25, 46, 85, 0.06);
}

.rtn-app.rtn-star-dark {
  color-scheme: dark;
  --rtn-bg: #171c25;
  --rtn-layer: #1f2532;
  --rtn-layer-2: #141922;
  --rtn-overlay: #1f2532;
  --rtn-border: #303949;
  --rtn-border-strong: #3e4a5e;
  --rtn-brand: #9db8ff;
  --rtn-text: #e5ebf8;
  --rtn-muted: #a9b6cf;
  --rtn-sidebar: #10151d;
  --star-bg: #171c25;
  --star-panel: #1f2532;
  --star-panel-2: #141922;
  --star-side: #10151d;
  --star-overlay: #1f2532;
  --star-line: #303949;
  --star-line-soft: #27303e;
  --star-ink: #e5ebf8;
  --star-dim: #a9b6cf;
  --star-blue: #9db8ff;
  --star-blue-deep: #b8cbff;
  --star-action: #3158e8;
  --star-tint: #273555;
  --star-tint-strong: #31456d;
  --star-ok: #66dcb5;
  --star-warn: #e3b374;
  --star-danger: #ff9b9b;
  --star-danger-solid: #c43c3c;
  --star-shadow: 0 12px 38px rgba(0, 0, 0, 0.32), 0 3px 8px rgba(0, 0, 0, 0.2);
  --star-pop-shadow: 0 18px 50px rgba(0, 0, 0, 0.5), 0 3px 10px rgba(0, 0, 0, 0.24);
}

.star-icon {
  width: 16px;
  height: 16px;
  flex: none;
  display: inline-block;
  vertical-align: middle;
  overflow: visible;
}

/* ------------------------------------------------------------- sidebar shell */
.rtn-app .rtn-side {
  width: 250px;
  gap: 2px;
  padding: 16px 14px 12px;
  overflow: hidden;
  border-right: 1px solid var(--star-line);
  background: var(--star-side);
}

.rtn-app .rtn-side-scroll {
  flex: 1;
  min-height: 0;
  margin: 0 -8px;
  padding: 0 8px 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--star-dim) 28%, transparent) transparent;
}

.rtn-app .rtn-side-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 8px 18px;
  color: var(--star-ink);
  font-size: 18px;
  font-weight: 650;
  letter-spacing: 0.03em;
}

.rtn-app .rtn-side-brand-mark {
  width: 28px;
  height: 28px;
  color: var(--star-blue);
}

.rtn-app .rtn-side-collapse {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  margin-left: auto;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}

.rtn-app .rtn-side-collapse:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-side-collapse-icon {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-new {
  min-height: 42px;
  justify-content: center;
  gap: 9px;
  margin-bottom: 10px;
  border-radius: 11px;
  background: var(--star-action);
  color: #fff;
  font-size: 13.5px;
  font-weight: 600;
  box-shadow: 0 6px 16px color-mix(in srgb, var(--star-blue) 20%, transparent);
}

.rtn-app .rtn-new:hover {
  filter: brightness(1.04);
}

.rtn-app .rtn-new-icon {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-side-link {
  min-height: 38px;
  padding: 8px 10px;
  gap: 11px;
  border-radius: 10px;
  color: var(--star-dim);
  font-size: 13px;
}

.rtn-app .rtn-side-link:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-side-link .rtn-side-icon {
  width: 18px;
  height: 18px;
  color: var(--star-dim);
}

.rtn-app .rtn-side-link:hover .rtn-side-icon {
  color: var(--star-blue);
}

.rtn-app .rtn-side-link small {
  margin-left: auto;
  font-size: 11px;
  color: var(--star-dim);
}

.rtn-app .rtn-side-label {
  margin: 18px 10px 5px;
  color: var(--star-dim);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
}

.rtn-app .rtn-debate-group {
  margin: 2px 0 0;
}

.rtn-app .rtn-debate-head {
  gap: 2px;
}

.rtn-app .rtn-debate-toggle {
  min-height: 38px;
  color: var(--star-dim);
  font-size: 13px;
}

.rtn-app .rtn-debate-toggle:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-debate-toggle .rtn-side-icon {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-debate-caret {
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  color: var(--star-dim);
}

.rtn-app .rtn-debate-new {
  width: 30px;
  height: 30px;
  border-radius: 8px;
  color: var(--star-dim);
}

.rtn-app .rtn-debate-new:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-debate-plus {
  width: 16px;
  height: 16px;
}

.rtn-app .rtn-sessions {
  gap: 3px;
  margin: 0 -4px;
  padding: 0 4px;
}

.rtn-app .rtn-session-row {
  border-radius: 12px;
}

.rtn-app .rtn-session {
  flex-direction: row;
  align-items: flex-start;
  gap: 9px;
  min-height: 50px;
  padding: 9px 32px 9px 9px;
  border: 1px solid transparent;
  border-radius: 12px;
  color: var(--star-ink);
}

.rtn-app .rtn-session:hover {
  background: color-mix(in srgb, var(--star-blue) 6%, transparent);
}

.rtn-app .rtn-session.active {
  border-color: color-mix(in srgb, var(--star-blue) 18%, var(--star-line));
  background: var(--star-tint);
  color: var(--star-blue);
}

.rtn-app .rtn-session-leading {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 22px;
  flex: none;
  color: var(--star-dim);
}

.rtn-app .rtn-session.active .rtn-session-leading {
  color: var(--star-blue);
}

.rtn-app .rtn-session-icon {
  width: 16px;
  height: 16px;
}

.rtn-app .rtn-session-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.rtn-app .rtn-session-title {
  overflow: hidden;
  color: inherit;
  font-size: 13px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-session-meta {
  overflow: hidden;
  color: var(--star-dim);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-session-more {
  top: 50%;
  right: 5px;
  width: 26px;
  height: 26px;
  transform: translateY(-50%);
  color: var(--star-dim);
  opacity: 0;
  pointer-events: none;
}

.rtn-app .rtn-session-block:hover .rtn-session-more,
.rtn-app .rtn-session-block.menu-open .rtn-session-more,
.rtn-app .rtn-session-more:focus-visible {
  opacity: 1;
  pointer-events: auto;
}

.rtn-app .rtn-session-more:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-session-more-icon {
  width: 18px;
  height: 18px;
  stroke-width: 3;
}

.rtn-app .rtn-session-members {
  padding: 0 8px 8px 37px;
  gap: 4px;
}

.rtn-app .rtn-session-members-label {
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-member {
  padding: 1px 7px;
  border: 1px solid var(--star-line);
  border-radius: 999px;
  background: var(--star-panel);
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-session-menu {
  top: 40px;
  right: 4px;
  min-width: 148px;
  padding: 5px;
  border: 1px solid var(--star-line);
  border-radius: 12px;
  background: var(--star-overlay);
  box-shadow: var(--star-pop-shadow);
  z-index: 25;
}

.rtn-app .rtn-session-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--star-ink);
  font-size: 12.5px;
}

.rtn-app .rtn-session-menu-item:hover {
  background: var(--star-tint);
  color: var(--star-blue);
}

.rtn-app .rtn-session-menu-item.danger {
  color: var(--star-danger);
}

.rtn-app .rtn-session-menu-icon {
  width: 15px;
  height: 15px;
}

.rtn-app .rtn-side-empty {
  margin: 8px 10px;
  color: var(--star-dim);
  font-size: 12px;
}

/* 0.2.22: the old footer caption is gone. The footer keeps its auto top
   margin and the sidebar's own bottom padding, so the divider and the
   设置/月亮 row settle where the caption used to be; the small bottom padding
   keeps them from touching the panel edge. */
.rtn-app .rtn-side-legacy-foot {
  margin-top: auto;
  padding: 12px 0 2px;
  background: var(--star-side);
}

.rtn-app .rtn-side-foot {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 2px;
}

.rtn-app .rtn-side-foot-gear {
  position: relative;
  flex: 1;
}

.rtn-app .rtn-side-foot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  min-height: 34px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--star-dim);
  font-size: 12.5px;
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}

.rtn-app .rtn-side-foot-btn:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-side-foot-btn.rtn-theme-toggle {
  justify-content: center;
  width: 34px;
  padding: 0;
}

.rtn-app .rtn-foot-icon {
  width: 17px;
  height: 17px;
}

.rtn-app .gear-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  min-width: 160px;
  padding: 5px;
  border: 1px solid var(--star-line);
  border-radius: 12px;
  background: var(--star-overlay);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .rtn-gear-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--star-ink);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.rtn-app .rtn-gear-menu-item:hover {
  background: var(--star-tint);
  color: var(--star-blue);
}

.rtn-app .rtn-gear-menu-icon {
  width: 15px;
  height: 15px;
}

/* The open-sidebar state has its own brand + collapse control; the old rail
   only appears when the sidebar is closed. */
.rtn-app .rtn-rail {
  top: 12px;
  left: 12px;
  gap: 6px;
}

.rtn-app .rtn-side-backdrop {
  display: none;
}

.rtn-app .rtn-rail-btn {
  width: 36px;
  height: 36px;
  border: 1px solid var(--star-line);
  border-radius: 11px;
  background: var(--star-panel);
  color: var(--star-ink);
  box-shadow: var(--star-shadow);
}

.rtn-app .rtn-rail-btn:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-rail-icon {
  width: 18px;
  height: 18px;
}

/* -------------------------------------------------------------------- topbar */
.rtn-app .rtn-main {
  background: var(--star-bg);
}

.rtn-app .rtn-top {
  min-height: 62px;
  justify-content: flex-start;
  gap: 10px;
  padding: 0 24px;
  border-bottom: 1px solid var(--star-line);
  background: var(--star-bg);
}

.rtn-app.rtn-sidebar-closed .rtn-top {
  padding-left: var(--star-rail-clearance);
}

.rtn-app .rtn-top-heading {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.rtn-app .rtn-top-title {
  max-width: 100%;
  flex: 0 1 auto;
  min-width: 0;
  padding: 0;
  overflow: hidden;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  color: var(--star-ink);
  font-size: 15px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-top-badge {
  flex: none;
  padding: 2px 8px;
  border: 0;
  border-radius: 6px;
  background: var(--star-panel-2);
  color: var(--star-dim);
  font-size: 11px;
  line-height: 1.6;
}

.rtn-app .rtn-top-actions {
  position: static;
  right: auto;
  top: auto;
  transform: none;
  margin-left: auto;
  gap: 2px;
  flex: none;
}

.rtn-app .rtn-top-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 0;
  border-radius: 11px;
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}

.rtn-app .rtn-top-action:hover:not(:disabled) {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-top-action:disabled {
  opacity: 0.45;
  cursor: default;
}

.rtn-app .rtn-top-action.active {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-top-action-icon,
.rtn-app .rtn-artifact-btn-icon {
  width: 19px;
  height: 19px;
}

.rtn-app .rtn-top-menu {
  position: absolute;
  top: 54px;
  right: 22px;
  z-index: 40;
  min-width: 176px;
  padding: 6px;
  border: 1px solid var(--star-line);
  border-radius: 14px;
  background: var(--star-overlay);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .rtn-top-menu-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 10px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--star-ink);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.rtn-app .rtn-top-menu-item:hover:not(:disabled) {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-top-menu-item:disabled {
  opacity: 0.45;
  cursor: default;
}

.rtn-app .rtn-top-menu-item.danger {
  color: var(--star-danger);
}

.rtn-app .rtn-top-menu-icon {
  width: 16px;
  height: 16px;
}

/* The legacy chat surface is scoped with @scope, so every override keeps the
   .rtn-legacy-ui prefix and uses the star tokens through the wrapper below. */
.rtn-app .rtn-chat-inner.rtn-legacy-ui,
.rtn-app .rtn-composer-inner.rtn-legacy-ui,
.rtn-app .rtn-side-legacy-foot.rtn-legacy-ui {
  --bg: var(--star-bg);
  --panel: var(--star-panel);
  --text: var(--star-ink);
  --muted: var(--star-dim);
  --border: var(--star-line);
  --accent: var(--star-blue);
  --bubble: var(--star-tint);
  --error: var(--star-danger);
}

.rtn-app .rtn-chat {
  padding: 22px 20px 12px;
  background: var(--star-bg);
}

.rtn-app .rtn-chat-inner {
  max-width: 810px;
  gap: 20px;
  margin: 0 auto;
}

.rtn-app .rtn-chat-inner.rtn-chat-empty {
  min-height: 100%;
  justify-content: center;
  margin-top: 0;
}

.rtn-app .rtn-chat-inner .round {
  gap: 14px;
}

.rtn-app .rtn-legacy-ui .question {
  align-self: flex-end;
  max-width: 86%;
  margin: 0 0 10px auto;
  padding: 13px 17px;
  border: 0;
  border-radius: 16px 16px 6px 16px;
  background: var(--star-tint);
  color: var(--star-ink);
  font-size: 14px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.rtn-app .rtn-legacy-ui .question .bubble-file {
  border-color: var(--star-line);
  background: var(--star-panel);
}

.rtn-app .rtn-legacy-ui .question .bubble-file .ui-icon {
  width: 14px;
  height: 14px;
  color: var(--star-blue);
}

.rtn-app .rtn-legacy-ui .answers {
  flex-direction: column;
  gap: 10px;
}

.rtn-app .rtn-legacy-ui .card {
  flex: 0 0 auto;
  width: 100%;
  min-width: 0;
  padding: 15px 17px;
  border: 1px solid var(--star-line);
  border-radius: var(--star-radius);
  background: var(--star-panel);
  color: var(--star-ink);
  box-shadow: none;
}

.rtn-app .rtn-legacy-ui .card .top {
  gap: 7px;
  margin-bottom: 8px;
  color: var(--star-dim);
  font-size: 11.5px;
}

.rtn-app .rtn-legacy-ui .card .top strong {
  color: var(--star-ink);
  font-size: 12.5px;
}

.rtn-app .rtn-legacy-ui .card .top .note {
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-legacy-ui .card .body {
  color: var(--star-ink);
  font-size: 14.5px;
  line-height: 1.85;
  white-space: normal;
  overflow-wrap: anywhere;
}

.rtn-app .rtn-legacy-ui .card .body p {
  margin: 0 0 10px;
}

.rtn-app .rtn-legacy-ui .card .body p:last-child {
  margin-bottom: 0;
}

.rtn-app .rtn-legacy-ui .card .body h1,
.rtn-app .rtn-legacy-ui .card .body h2,
.rtn-app .rtn-legacy-ui .card .body h3 {
  margin: 14px 0 8px;
  color: var(--star-ink);
  font-weight: 650;
  line-height: 1.35;
}

.rtn-app .rtn-legacy-ui .card .body h1:first-child,
.rtn-app .rtn-legacy-ui .card .body h2:first-child,
.rtn-app .rtn-legacy-ui .card .body h3:first-child {
  margin-top: 0;
}

.rtn-app .rtn-legacy-ui .card .body h3 {
  font-size: 16px;
}

.rtn-app .rtn-legacy-ui .card .body strong {
  font-weight: 650;
}

.rtn-app .rtn-legacy-ui .card .body ul,
.rtn-app .rtn-legacy-ui .card .body ol {
  margin: 6px 0 10px;
  padding-left: 22px;
}

.rtn-app .rtn-legacy-ui .card .body li {
  margin: 3px 0;
}

.rtn-app .rtn-legacy-ui .card.project-final {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.rtn-app .rtn-legacy-ui .card.project-final .project-final-body {
  padding: 0;
  color: var(--star-ink);
}

.rtn-app .rtn-legacy-ui .card.project-final .body {
  font-size: 15px;
  line-height: 1.95;
}

.rtn-app .rtn-legacy-ui .card.host-summary {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.rtn-app .rtn-legacy-ui .card.host-summary .body {
  font-size: 15px;
  line-height: 1.95;
}

.rtn-app .rtn-legacy-ui .project-answer-meta {
  padding: 0;
  color: var(--star-dim);
  font-size: 11px;
  opacity: 0.8;
}

.rtn-app .rtn-legacy-ui .card.project-aborted-card {
  padding: 15px 17px;
  border: 1px solid color-mix(in srgb, var(--star-danger) 28%, var(--star-line));
  border-radius: var(--star-radius);
  background: color-mix(in srgb, var(--star-danger) 5%, var(--star-panel));
}

.rtn-app .rtn-legacy-ui .rtn-host-pending {
  color: var(--star-dim);
  font-size: 12.5px;
}

.rtn-app .rtn-legacy-ui .rtn-stopped-tag {
  color: var(--star-warn);
}

.rtn-app .rtn-round-meta {
  gap: 12px;
  margin-top: -2px;
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-round-usage,
.rtn-app .rtn-round-duration,
.rtn-app .rtn-round-time {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.rtn-app .rtn-round-usage .rtn-usage-icon,
.rtn-app .rtn-meta-icon {
  width: 13px;
  height: 13px;
}

.rtn-app .rtn-round-time:not(.stopped):not(.aborted) {
  color: var(--star-ok);
}

.rtn-app .rtn-meta-icon {
  color: currentColor;
}

/* --------------------------------------------------------- task / acceptance */
.rtn-app .rtn-thinking-panel {
  margin: 2px 0 4px;
  border: 1px solid var(--star-line);
  border-radius: var(--star-radius);
  background: var(--star-panel-2);
  color: var(--star-ink);
  box-shadow: none;
  backdrop-filter: none;
}

.rtn-app .rtn-thinking-head {
  min-height: 40px;
  padding: 8px 13px;
  gap: 8px;
  color: var(--star-dim);
  font-size: 11.5px;
}

.rtn-app .rtn-thinking-head:hover {
  background: color-mix(in srgb, var(--star-blue) 5%, transparent);
}

.rtn-app .rtn-thinking-title {
  color: var(--star-ink);
  font-size: 12px;
  font-weight: 600;
}

.rtn-app .rtn-thinking-icon .rtn-trace-icon,
.rtn-app .rtn-thinking-icon svg {
  width: 14px;
  height: 14px;
}

.rtn-app .rtn-thinking-phase,
.rtn-app .rtn-thinking-latest {
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-thinking-head-caret,
.rtn-app .rtn-thinking-row-caret {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  color: var(--star-dim);
  transition: transform 0.16s ease;
}

.rtn-app .rtn-caret-icon {
  width: 14px;
  height: 14px;
}

.rtn-app .rtn-thinking-item.open > .rtn-thinking-item-head .rtn-thinking-row-caret,
.rtn-app .rtn-thinking-panel.open > .rtn-thinking-head .rtn-thinking-head-caret {
  transform: rotate(90deg);
}

.rtn-app .rtn-thinking-body {
  padding: 2px 8px 9px;
  gap: 2px;
}

.rtn-app .rtn-thinking-item {
  border: 0;
  border-radius: 10px;
  background: transparent;
}

.rtn-app .rtn-thinking-item.active {
  border: 0;
  background: var(--star-tint);
  box-shadow: none;
}

.rtn-app .rtn-thinking-item.failed {
  border: 0;
  background: color-mix(in srgb, var(--star-danger) 6%, transparent);
}

.rtn-app .rtn-thinking-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 35px;
  padding: 6px 8px;
  color: var(--star-ink);
  font-size: 12.5px;
}

.rtn-app .rtn-thinking-item-head:hover {
  background: color-mix(in srgb, var(--star-blue) 5%, transparent);
}

.rtn-app .rtn-thinking-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 7px;
  color: #fff;
}

.rtn-app .rtn-thinking-avatar .rtn-trace-icon,
.rtn-app .rtn-thinking-avatar svg {
  width: 13px;
  height: 13px;
}

.rtn-app .rtn-thinking-task {
  order: 2;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--star-ink);
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-thinking-tag {
  order: 3;
  border: 1px solid var(--star-line);
  border-radius: 5px;
  background: var(--star-panel);
  color: var(--star-dim);
  font-size: 9px;
}

.rtn-app .rtn-thinking-worker {
  order: 4;
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-thinking-status {
  order: 5;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--star-dim);
  font-size: 10.5px;
  white-space: nowrap;
}

.rtn-app .rtn-thinking-status .rtn-task-tick {
  width: 13px;
  height: 13px;
  color: var(--star-ok);
}

.rtn-app .rtn-thinking-row-caret {
  order: 6;
}

.rtn-app .rtn-thinking-item.failed .rtn-thinking-status {
  color: var(--star-danger);
}

.rtn-app .rtn-thinking-activity {
  margin: -2px 8px 4px 38px;
  color: var(--star-dim);
  font-size: 10.5px;
  line-height: 1.45;
}

.rtn-app .rtn-thinking-item-body {
  margin: 0 8px 8px 37px;
  padding: 8px 10px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--star-panel) 72%, transparent);
}

.rtn-app .rtn-thinking-roll {
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-thinking-roll-label,
.rtn-app .rtn-thinking-block-title {
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-step {
  border: 0;
  border-radius: 8px;
  background: transparent;
}

.rtn-app .rtn-step-summary-row {
  min-height: 28px;
  padding: 4px 6px;
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-step-kind {
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-step-detail-pre,
.rtn-app .rtn-thinking-output,
.rtn-app .rtn-thinking-feedback,
.rtn-app .rtn-thinking-reassign,
.rtn-app .rtn-thinking-retry,
.rtn-app .rtn-thinking-member-failure,
.rtn-app .rtn-thinking-error {
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-thinking-output {
  color: var(--star-ink);
  font-size: 12.5px;
  line-height: 1.7;
}

.rtn-app .rtn-thinking-failures {
  border: 1px solid color-mix(in srgb, var(--star-danger) 20%, var(--star-line));
  border-radius: 10px;
  background: color-mix(in srgb, var(--star-danger) 4%, transparent);
}

.rtn-app .rtn-plan-summary {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 2px 0 4px;
  padding: 8px 10px 9px;
  border: 1px solid var(--star-line);
  border-radius: var(--star-radius);
  background: var(--star-panel-2);
}

.rtn-app .rtn-plan-summary-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 7px 7px;
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-plan-summary-heading {
  color: var(--star-ink);
  font-weight: 600;
}

.rtn-app .rtn-plan-summary-count {
  color: var(--star-dim);
}

.rtn-app .rtn-plan-summary-trace {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  padding: 3px 6px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--star-dim);
  font-size: 10.5px;
  cursor: pointer;
}

.rtn-app .rtn-plan-summary-trace:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-plan-summary-trace-icon {
  width: 13px;
  height: 13px;
}

.rtn-app .rtn-plan-summary-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 5px 8px;
  border-radius: 9px;
  color: var(--star-ink);
  font-size: 12.5px;
}

.rtn-app .rtn-plan-summary-row:hover {
  background: color-mix(in srgb, var(--star-blue) 5%, transparent);
}

.rtn-app .rtn-plan-summary-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--star-ok);
}

.rtn-app .rtn-plan-summary-row.bad .rtn-plan-summary-mark {
  color: var(--star-danger);
}

.rtn-app .rtn-plan-summary-row.bad .rtn-plan-summary-meta {
  color: var(--star-danger);
}

.rtn-app .rtn-plan-summary-row.active .rtn-plan-summary-mark {
  color: var(--star-blue);
}

.rtn-app .rtn-plan-summary-icon {
  width: 14px;
  height: 14px;
}

.rtn-app .rtn-plan-summary-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.rtn-app .rtn-plan-summary-task {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-plan-summary-meta {
  flex: none;
  color: var(--star-dim);
  font-size: 10.5px;
  white-space: nowrap;
}

/* ------------------------------------------------------------- deliverables */
.rtn-app .rtn-deliverables {
  max-width: 100%;
  margin: 2px 0 4px;
  padding: 0;
  border: 0;
  background: transparent;
}

.rtn-app .rtn-deliverables-head {
  display: none;
}

.rtn-app .rtn-deliverables-grid {
  gap: 9px;
}

.rtn-app .rtn-file-card {
  display: flex;
  align-items: stretch;
  gap: 0;
  max-width: 320px;
  overflow: hidden;
  border: 1px solid var(--star-line);
  border-radius: 14px;
  background: var(--star-panel);
  box-shadow: var(--star-shadow);
}

.rtn-app .rtn-file-card-main {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
  padding: 10px 11px;
  border: 0;
  border-radius: 0;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.rtn-app .rtn-file-card-main:hover {
  background: var(--star-tint);
}

.rtn-app .rtn-file-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 10px;
  background: var(--star-tint);
  color: var(--star-blue);
}

.rtn-app .rtn-file-card-glyph {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-file-card-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1;
}

.rtn-app .rtn-file-card-text strong {
  overflow: hidden;
  color: var(--star-ink);
  font-size: 12.5px;
  font-weight: 550;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-app .rtn-file-card-text small {
  color: var(--star-dim);
  font-size: 10.5px;
}

.rtn-app .rtn-file-card-arrow {
  width: 16px;
  height: 16px;
  color: var(--star-dim);
}

.rtn-app .rtn-file-card-reveal {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  flex: none;
  padding: 0;
  border: 0;
  border-left: 1px solid var(--star-line);
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
}

.rtn-app .rtn-file-card-reveal:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-file-card-reveal svg {
  width: 16px;
  height: 16px;
}

/* ----------------------------------------------------------------- empty state */
.rtn-app .rtn-chat-inner.rtn-chat-empty {
  align-items: stretch;
}

.rtn-app .star-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  max-width: 560px;
  margin: auto;
  padding: 16px 10px 26px;
  text-align: center;
  color: var(--star-ink);
}

.rtn-app .star-empty-art {
  display: block;
  width: min(320px, 76%);
  height: auto;
  margin: 0 auto 8px;
  user-select: none;
  pointer-events: none;
}

.rtn-app .star-empty-kicker {
  color: var(--star-blue);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
}

.rtn-app .star-empty-title {
  margin: 12px 0 8px;
  color: var(--star-ink);
  font-size: 26px;
  font-weight: 650;
  letter-spacing: 0.01em;
  line-height: 1.3;
}

.rtn-app .star-empty-desc {
  margin: 0 0 18px;
  color: var(--star-dim);
  font-size: 13px;
  line-height: 1.7;
}

.rtn-app .star-empty-members {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px;
  margin-top: 2px;
}

.rtn-app .star-empty-seats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.rtn-app .star-empty-seat {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border: 1px solid var(--star-line);
  border-radius: 999px;
  background: var(--star-panel);
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .star-empty-seat i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.rtn-app .star-empty-adjust {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--star-line);
  border-radius: 999px;
  background: var(--star-panel);
  color: var(--star-dim);
  font-size: 11.5px;
  cursor: pointer;
  transition: color 0.16s ease, border-color 0.16s ease, background 0.16s ease;
}

.rtn-app .star-empty-adjust:hover {
  color: var(--star-blue);
  border-color: color-mix(in srgb, var(--star-blue) 35%, var(--star-line));
  background: var(--star-tint);
}

.rtn-app .star-empty-adjust-icon {
  width: 14px;
  height: 14px;
}

.rtn-app .star-empty-hint {
  margin: 14px 0 0;
  color: var(--star-dim);
  font-size: 11.5px;
  line-height: 1.6;
  opacity: 0.82;
}

.rtn-app .star-empty .empty-warning {
  color: var(--star-dim);
  font-size: 12px;
}

/* --------------------------------------------------------------- composer */
.rtn-app .rtn-composer-wrap {
  padding: 10px 20px 9px;
  background: var(--star-bg);
}

.rtn-app .rtn-composer-inner {
  max-width: 836px;
}

.rtn-app .rtn-legacy-ui .composer {
  display: block;
  padding: 0;
  width: 100%;
}

.rtn-app .rtn-legacy-ui .composer-box {
  padding: 10px 12px 9px;
  border: 1px solid var(--star-line);
  border-radius: 17px;
  background: var(--star-panel);
  box-shadow: var(--star-shadow);
}

.rtn-app .rtn-legacy-ui .composer-box:focus-within {
  border-color: color-mix(in srgb, var(--star-blue) 48%, var(--star-line));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--star-blue) 9%, transparent), var(--star-shadow);
}

.rtn-app .rtn-legacy-ui .rtn-composer-harness {
  gap: 4px;
  border-radius: 17px;
}

.rtn-app .rtn-legacy-ui .rtn-composer-harness .rtn-composer-input {
  display: flex;
}

.rtn-app .rtn-legacy-ui .rtn-composer-harness .rtn-composer-textarea {
  min-height: 58px;
  padding: 6px 8px 2px;
  color: var(--star-ink);
  font-size: 14px;
  line-height: 1.6;
}

.rtn-app .rtn-legacy-ui .rtn-composer-harness .rtn-composer-textarea::placeholder {
  color: var(--star-dim);
  opacity: 0.75;
}

.rtn-app .rtn-legacy-ui .composer-row {
  align-items: center;
  gap: 9px;
  padding: 4px 0 0;
}

.rtn-app .rtn-legacy-ui .rail-btn.add {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
}

.rtn-app .rtn-legacy-ui .rail-btn.add:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-legacy-ui .rail-btn.add .rtn-composer-icon {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-permission-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 5px 8px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: var(--star-dim);
  font-size: 12px;
}

.rtn-app .rtn-permission-btn:hover:not(:disabled) {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-permission-btn .rtn-composer-icon {
  width: 16px;
  height: 16px;
}

.rtn-app .rtn-composer-spacer {
  flex: 1;
}

.rtn-app .rtn-legacy-ui .send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--star-panel-2);
  color: var(--star-dim);
  cursor: pointer;
}

.rtn-app .rtn-legacy-ui .send-btn.active {
  background: var(--star-action);
  color: #fff;
  box-shadow: 0 6px 16px color-mix(in srgb, var(--star-blue) 24%, transparent);
}

.rtn-app .rtn-legacy-ui .send-btn.stop {
  background: color-mix(in srgb, var(--star-danger) 12%, var(--star-panel));
  color: var(--star-danger);
}

.rtn-app .rtn-legacy-ui .send-btn .send-icon {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-legacy-ui .send-btn .send-stop-icon {
  width: 15px;
  height: 15px;
}

/* 0.2.26: confirmation shown above the composer after a mid-run instruction. */
.rtn-app .rtn-legacy-ui .rtn-steer-note {
  margin: 0 4px 6px;
  padding: 6px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--star-action) 10%, transparent);
  color: var(--star-dim);
  font-size: 12px;
  line-height: 1.4;
}

.rtn-app .rtn-legacy-ui .attachments {
  gap: 7px;
  padding: 0 2px 7px;
}

.rtn-app .rtn-legacy-ui .attachment {
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid var(--star-line);
  border-radius: 9px;
  background: var(--star-panel-2);
  color: var(--star-ink);
  font-size: 11px;
}

.rtn-app .rtn-legacy-ui .attachment .attachment-icon,
.rtn-app .rtn-legacy-ui .attachment .ui-icon {
  width: 13px;
  height: 13px;
  color: var(--star-blue);
}

.rtn-app .rtn-legacy-ui .attachment .note {
  color: var(--star-dim);
  font-size: 10px;
}

.rtn-app .rtn-legacy-ui .attachment .attachment-remove {
  color: var(--star-dim);
  font-size: 14px;
}

.rtn-app .rtn-legacy-ui .attachment .attachment-remove:hover {
  color: var(--star-danger);
}

.rtn-app .attach-menu,
.rtn-app .rtn-permission-menu {
  z-index: 35;
  padding: 5px;
  border: 1px solid var(--star-line);
  border-radius: 12px;
  background: var(--star-overlay);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .attach-menu .menu-item,
.rtn-app .rtn-permission-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--star-ink);
  font-size: 12px;
}

.rtn-app .attach-menu .menu-item:hover,
.rtn-app .rtn-permission-option:hover,
.rtn-app .rtn-permission-option.active {
  background: var(--star-tint);
  color: var(--star-blue);
}

.rtn-app .rtn-menu-icon {
  width: 15px;
  height: 15px;
}

.rtn-app .rtn-slash-menu {
  border: 1px solid var(--star-line);
  border-radius: 14px;
  background: var(--star-overlay);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .rtn-slash-head,
.rtn-app .rtn-slash-foot {
  color: var(--star-dim);
  font-size: 10.5px;
}

.rtn-app .rtn-slash-item {
  color: var(--star-ink);
  border-radius: 9px;
}

.rtn-app .rtn-slash-item:hover,
.rtn-app .rtn-slash-item.active {
  background: var(--star-tint);
}

.rtn-app .rtn-slash-command {
  color: var(--star-blue);
}

.rtn-app .rtn-slash-desc,
.rtn-app .rtn-slash-meta {
  color: var(--star-dim);
}

/* Status line: quiet icon row, matching the prototype footer. */
.rtn-app .rtn-legacy-ui .status-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 26px;
  padding: 4px 3px 0;
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-legacy-ui .status-items {
  gap: 14px;
}

.rtn-app .rtn-legacy-ui .trace-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 7px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--star-dim);
  font-size: 11px;
  cursor: pointer;
}

.rtn-app .rtn-legacy-ui .trace-btn:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-status-icon {
  width: 14px;
  height: 14px;
}

.rtn-app .rtn-legacy-ui .status-usage-btn {
  gap: 5px;
  padding: 2px 5px;
  color: var(--star-dim);
}

.rtn-app .rtn-legacy-ui .status-usage-btn .rtn-usage-icon {
  width: 14px;
  height: 14px;
}

.rtn-app .rtn-legacy-ui .status-item {
  color: var(--star-dim);
}

.rtn-app .rtn-legacy-ui .context-item {
  gap: 5px;
  color: var(--star-dim);
}

.rtn-app .rtn-legacy-ui .ctx-ring {
  width: 13px;
  height: 13px;
  background: conic-gradient(var(--star-blue) var(--pct, 0%), color-mix(in srgb, var(--star-line) 90%, transparent) 0);
}

.rtn-app .rtn-legacy-ui .ctx-ring::after {
  inset: 3px;
  background: var(--star-bg);
}

.rtn-app .rtn-legacy-ui .rtn-context-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.rtn-app .rtn-status-hint {
  margin-left: auto;
  color: var(--star-dim);
  font-size: 10px;
  opacity: 0.78;
  white-space: nowrap;
}

/* --------------------------------------------------------------- popovers */
.rtn-app .rtn-usage-popover {
  border: 1px solid var(--star-line);
  border-radius: 16px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
  backdrop-filter: blur(18px);
}

.rtn-app .rtn-usage-head {
  border-bottom-color: var(--star-line);
}

.rtn-app .rtn-usage-title strong {
  color: var(--star-ink);
}

.rtn-app .rtn-usage-title span,
.rtn-app .rtn-usage-total,
.rtn-app .rtn-usage-note,
.rtn-app .rtn-usage-row-item,
.rtn-app .rtn-usage-label,
.rtn-app .rtn-usage-value,
.rtn-app .rtn-usage-model-line,
.rtn-app .rtn-usage-cost-model {
  color: var(--star-dim);
}

.rtn-app .rtn-usage-total {
  font-variant-numeric: tabular-nums;
}

.rtn-app .rtn-context-progress,
.rtn-app .rtn-usage-bar {
  background: color-mix(in srgb, var(--star-ink) 9%, transparent);
}

.rtn-app .rtn-context-progress span,
.rtn-app .rtn-usage-bar-fill {
  background: linear-gradient(90deg, color-mix(in srgb, var(--star-blue) 70%, #8fc3ff), var(--star-blue));
}

.rtn-app .rtn-context-seat {
  color: var(--star-dim);
}

.rtn-app .rtn-context-seat small {
  color: var(--star-dim);
}

.rtn-app .rtn-context-part,
.rtn-app .rtn-context-label,
.rtn-app .rtn-context-value {
  color: var(--star-dim);
}

.rtn-app .rtn-context-dot {
  background: var(--star-blue);
  opacity: 0.6;
}

/* --------------------------------------------------------------- empty old bits */
.rtn-app .rtn-legacy-ui .empty {
  border: 0;
  background: transparent;
  box-shadow: none;
  padding: 0;
}

/* ------------------------------------------------------------- modal chrome */
/* Search uses the new rtn dialog; style it directly. */
.rtn-app .rtn-overlay {
  background: rgba(8, 14, 28, 0.36);
  backdrop-filter: blur(5px);
}

.rtn-app .rtn-dialog.rtn-search-dialog {
  width: min(560px, 94vw);
  padding: 0;
  border: 1px solid var(--star-line);
  border-radius: 20px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
  overflow: hidden;
}

.rtn-app .rtn-search-dialog .rtn-dialog-head {
  padding: 20px 22px 12px;
}

.rtn-app .rtn-search-dialog .rtn-dialog-title {
  color: var(--star-ink);
  font-size: 19px;
}

.rtn-app .rtn-search-dialog .rtn-dialog-sub {
  color: var(--star-dim);
}

.rtn-app .rtn-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
}

.rtn-app .rtn-icon-button:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .rtn-icon-button-glyph {
  width: 18px;
  height: 18px;
}

.rtn-app .rtn-search-body {
  padding: 0 22px 20px;
}

.rtn-app .rtn-search-input {
  padding: 11px 12px;
  border: 1px solid var(--star-line);
  border-radius: 11px;
  background: var(--star-panel-2);
  color: var(--star-ink);
  font-size: 13px;
}

.rtn-app .rtn-search-input:focus {
  border-color: color-mix(in srgb, var(--star-blue) 50%, var(--star-line));
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--star-blue) 9%, transparent);
}

.rtn-app .rtn-search-results {
  gap: 5px;
  margin-top: 10px;
}

.rtn-app .rtn-search-result {
  padding: 10px 11px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.rtn-app .rtn-search-result:hover {
  border-color: var(--star-line);
  background: var(--star-tint);
}

.rtn-app .rtn-search-result-title {
  color: var(--star-ink);
  font-size: 13px;
  font-weight: 550;
}

.rtn-app .rtn-search-result-meta {
  color: var(--star-dim);
  font-size: 11px;
}

.rtn-app .rtn-search-empty {
  color: var(--star-dim);
  font-size: 12px;
}

/* Delete-session confirmation is a standalone overlay (not a card UI). */
.rtn-app .rtn-delete-session-overlay {
  background: rgba(8, 14, 28, 0.38);
  backdrop-filter: blur(5px);
}

.rtn-app .rtn-delete-session-card {
  padding: 22px;
  border: 1px solid var(--star-line);
  border-radius: 18px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .rtn-delete-session-title {
  color: var(--star-ink);
}

.rtn-app .rtn-delete-session-desc {
  color: var(--star-dim);
}

.rtn-app .rtn-delete-session-danger {
  border-radius: 10px;
  background: var(--star-danger-solid);
  color: #fff;
}

.rtn-app .rtn-delete-session-cancel {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: transparent;
  color: var(--star-ink);
}

/* Non-card generic dialogs (rename, unsaved confirmation). Card pickers and
   seat-map dialogs are excluded so their original dark presentation survives. */
.rtn-app .settings-dialog,
.rtn-app .rtn-skill-manager-shell .dialog.skill-manager-dialog,
.rtn-app .rtn-delete-session-card,
.rtn-app .rtn-search-dialog,
.rtn-app .trace-panel,
.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog {
  --bg: var(--star-bg);
  --panel: var(--star-panel);
  --text: var(--star-ink);
  --muted: var(--star-dim);
  --border: var(--star-line);
  --accent: var(--star-blue);
  --bubble: var(--star-tint);
}

.rtn-app .trace-panel {
  border: 1px solid var(--star-line);
  border-radius: 16px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .trace-panel-head,
.rtn-app .trace-round-head,
.rtn-app .trace-round-question {
  color: var(--star-ink);
}

.rtn-app .trace-panel .note,
.rtn-app .trace-round .note {
  color: var(--star-dim);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) {
  background: rgba(8, 14, 28, 0.36);
  backdrop-filter: blur(5px);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog {
  padding: 22px;
  border: 1px solid var(--star-line);
  border-radius: 18px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog-head h2 {
  color: var(--star-ink);
  font-size: 18px;
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog-body,
.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .field {
  color: var(--star-dim);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog-input {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: var(--star-panel-2);
  color: var(--star-ink);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .dialog-input:focus {
  border-color: color-mix(in srgb, var(--star-blue) 50%, var(--star-line));
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--star-blue) 9%, transparent);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .ghost {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: transparent;
  color: var(--star-dim);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .ghost:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .modal:not(:has(.card-pick-list)):not(:has(.debate-cinema)) .primary {
  border: 0;
  border-radius: 10px;
  background: var(--star-action);
  color: #fff;
}

/* API settings dialog. */
.rtn-app .settings-overlay {
  background: rgba(8, 14, 28, 0.38);
  backdrop-filter: blur(6px);
}

.rtn-app .settings-dialog {
  border: 1px solid var(--star-line);
  border-radius: 20px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .settings-nav {
  padding: 14px 10px;
  border-right: 1px solid var(--star-line);
  background: var(--star-side);
}

.rtn-app .settings-nav-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 10px;
}

.rtn-app .settings-nav-title {
  padding: 4px 6px;
  color: var(--star-dim);
  font-size: 12px;
}

.rtn-app .settings-nav-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--star-dim);
  cursor: pointer;
}

.rtn-app .settings-nav-close:hover {
  color: var(--star-blue);
  background: var(--star-tint);
}

.rtn-app .settings-nav-item {
  color: var(--star-ink);
  border-radius: 9px;
}

.rtn-app .settings-nav-item:hover {
  background: var(--star-tint);
}

.rtn-app .settings-nav-item.active {
  border-color: transparent;
  background: var(--star-tint);
  color: var(--star-blue);
  font-weight: 600;
}

.rtn-app .settings-content {
  color: var(--star-ink);
}

.rtn-app .settings-content .seats {
  gap: 10px;
}

.rtn-app .settings-content .seat,
.rtn-app .settings-content .rtn-provider-card {
  border: 1px solid var(--star-line);
  border-radius: 12px;
  background: var(--star-panel);
  color: var(--star-ink);
}

.rtn-app .settings-content .seat .field,
.rtn-app .settings-content .hint,
.rtn-app .settings-content .note {
  color: var(--star-dim);
}

.rtn-app .settings-content .ghost {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: transparent;
  color: var(--star-dim);
}

.rtn-app .settings-content .ghost:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .settings-content .primary {
  border: 0;
  border-radius: 10px;
  background: var(--star-action);
  color: #fff;
}

.rtn-app .settings-content input,
.rtn-app .settings-content select,
.rtn-app .settings-content textarea {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: var(--star-panel-2);
  color: var(--star-ink);
}

/* Skill manager (non-card). */
.rtn-app .rtn-skill-manager-shell .dialog.skill-manager-dialog {
  border: 1px solid var(--star-line);
  border-radius: 20px;
  background: var(--star-overlay);
  color: var(--star-ink);
  box-shadow: var(--star-pop-shadow);
}

.rtn-app .rtn-skill-manager-shell .dialog-head h2 {
  color: var(--star-ink);
}

.rtn-app .rtn-skill-manager-shell .hint,
.rtn-app .rtn-skill-manager-shell .note,
.rtn-app .rtn-skill-manager-shell .skill-manager-row-source,
.rtn-app .rtn-skill-manager-shell .skill-manager-row-desc,
.rtn-app .rtn-skill-manager-shell .skill-manager-note,
.rtn-app .rtn-skill-manager-shell .skill-manager-footer-hint {
  color: var(--star-dim);
}

.rtn-app .rtn-skill-manager-shell .dialog-input {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: var(--star-panel-2);
  color: var(--star-ink);
}

.rtn-app .rtn-skill-manager-shell .ghost {
  border: 1px solid var(--star-line);
  border-radius: 10px;
  background: transparent;
  color: var(--star-dim);
}

.rtn-app .rtn-skill-manager-shell .ghost:hover {
  color: var(--star-ink);
  background: var(--star-tint);
}

.rtn-app .rtn-skill-manager-shell .rtn-dialog-close {
  width: 34px;
  height: 34px;
  padding: 0;
}

.rtn-app .rtn-skill-manager-shell .skill-manager-row {
  border-radius: 10px;
  color: var(--star-ink);
}

.rtn-app .rtn-skill-manager-shell .skill-manager-row:hover,
.rtn-app .rtn-skill-manager-shell .skill-manager-row.active {
  background: var(--star-tint);
}

.rtn-app .rtn-skill-manager-shell .skill-manager-dialog .dialog-actions {
  border-top: 1px solid var(--star-line);
}

/* -------------------------------------------------------------- narrow/motion */
@media (max-width: 1050px) {
  .rtn-app .rtn-side {
    width: 232px;
  }

  .rtn-app .rtn-chat {
    padding: 18px 14px 10px;
  }

  .rtn-app .rtn-composer-wrap {
    padding: 8px 12px 8px;
  }

  .rtn-app .rtn-status-hint {
    display: none;
  }
}

@media (max-width: 720px) {
  .rtn-app {
    --star-rail-clearance: 88px;
  }

  .rtn-app .rtn-rail {
    left: 8px;
    top: 10px;
    gap: 5px;
  }

  .rtn-app .rtn-rail-btn {
    width: 32px;
    height: 32px;
  }

  .rtn-app .rtn-side-backdrop {
    display: block;
    position: absolute;
    inset: 0;
    z-index: 110;
    background: rgba(8, 14, 28, 0.36);
    backdrop-filter: blur(3px);
  }

  .rtn-app .rtn-side {
    position: absolute;
    top: var(--dsh-frame-top-clearance, 0px);
    bottom: 0;
    left: 0;
    z-index: 120;
    width: min(84vw, 286px);
    max-width: 286px;
    padding: 14px 12px 10px;
    border-right: 1px solid var(--star-line);
    box-shadow: var(--star-pop-shadow);
  }

  .rtn-app .rtn-main {
    width: 100%;
  }

  .rtn-app .rtn-top {
    padding-left: 12px;
    padding-right: 12px;
  }

  .rtn-app.rtn-sidebar-closed .rtn-top {
    padding-left: var(--star-rail-clearance);
  }

  .rtn-app .rtn-top-action {
    width: 34px;
    height: 34px;
  }

  .rtn-app .rtn-side {
    width: min(84vw, 286px);
  }

  .rtn-app .rtn-top {
    min-height: 54px;
    padding: 0 12px;
  }

  .rtn-app .rtn-top-title {
    max-width: 100%;
    font-size: 14px;
  }

  .rtn-app .rtn-top-badge {
    display: none;
  }

  .rtn-app .rtn-chat {
    padding: 14px 10px 8px;
  }

  .rtn-app .rtn-legacy-ui .question {
    max-width: 92%;
    font-size: 13px;
    padding: 11px 13px;
  }

  .rtn-app .rtn-legacy-ui .card {
    padding: 13px;
    border-radius: 15px;
  }

  .rtn-app .rtn-legacy-ui .card .body,
  .rtn-app .rtn-legacy-ui .card.project-final .body {
    font-size: 14px;
  }

  .rtn-app .star-empty {
    padding: 4px 2px 18px;
  }

  .rtn-app .star-empty-art {
    width: min(250px, 84%);
  }

  .rtn-app .star-empty-title {
    font-size: 22px;
  }

  .rtn-app .rtn-plan-summary-meta {
    display: none;
  }

  .rtn-app .rtn-thinking-worker {
    display: none;
  }

  .rtn-app .rtn-status-hint {
    display: none;
  }

  .rtn-app .rtn-legacy-ui .status-items {
    gap: 10px;
  }

  .rtn-app .rtn-deliverables-grid {
    grid-template-columns: 1fr;
  }

  .rtn-app .rtn-file-card {
    max-width: 100%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rtn-app .rtn-side-foot-btn,
  .rtn-app .rtn-side-collapse,
  .rtn-app .rtn-top-action,
  .rtn-app .rtn-session,
  .rtn-app .star-empty-adjust {
    transition: none;
  }
}

/* 0.2.18 live project stream: thinking/tool rows above, task fold below. */
.rtn-app .rtn-live-activity {
  display: flex;
  flex-direction: column;
  gap: 0;
  margin: 2px 0 5px;
  border-top: 1px solid var(--star-line-soft);
}
.rtn-app .rtn-live-row {
  border-bottom: 1px solid var(--star-line-soft);
  color: var(--star-ink);
}
.rtn-app .rtn-live-row:last-child { border-bottom: 0; }
.rtn-app .rtn-live-row > summary { list-style: none; }
.rtn-app .rtn-live-row > summary::-webkit-details-marker { display: none; }
.rtn-app .rtn-live-summary {
  display: flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 4px 6px;
  border-radius: 8px;
  font-size: 11.5px;
  line-height: 1.5;
  cursor: pointer;
  transition: background 0.14s ease;
}
.rtn-app .rtn-live-row:not(details) .rtn-live-summary { cursor: default; }
.rtn-app .rtn-live-row > summary:hover { background: color-mix(in srgb, var(--star-blue) 4%, transparent); }
.rtn-app .rtn-live-summary:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--star-blue) 55%, transparent);
  outline-offset: 1px;
}
.rtn-app .rtn-live-dot {
  inline-size: 6px;
  block-size: 6px;
  flex: none;
  border-radius: 50%;
}
.rtn-app .rtn-live-actor {
  flex: none;
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--star-dim);
  font-size: 10.5px;
}
.rtn-app .rtn-live-kind {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  color: var(--star-dim);
  font-size: 9.5px;
}
.rtn-app .rtn-live-kind .rtn-trace-icon { inline-size: 12px; block-size: 12px; }
.rtn-app .rtn-live-text {
  flex: 1;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--star-ink);
  font-size: 11.5px;
}
.rtn-app .rtn-live-state {
  flex: none;
  color: var(--star-blue);
  font-size: 9.5px;
}
.rtn-app .rtn-live-caret {
  display: inline-flex;
  flex: none;
  color: var(--star-dim);
  transition: transform 0.16s ease;
}
.rtn-app .rtn-live-caret .rtn-caret-icon { inline-size: 12px; block-size: 12px; }
.rtn-app .rtn-live-row[open] > .rtn-live-summary .rtn-live-caret,
.rtn-app .rtn-live-task[open] > .rtn-live-task-summary .rtn-live-caret { transform: rotate(90deg); }
.rtn-app .rtn-live-row.is-failed .rtn-live-text,
.rtn-app .rtn-live-row.is-failed .rtn-live-kind { color: var(--star-danger); }
.rtn-app .rtn-live-row.is-running .rtn-live-dot,
.rtn-app .rtn-live-row.is-pending .rtn-live-dot { animation: rtn-dot-pulse 1.4s ease-in-out infinite; }
.rtn-app .rtn-live-row.is-pending .rtn-live-text { color: var(--star-dim); }
.rtn-app .rtn-live-row > .rtn-live-pre {
  max-height: 240px;
  margin: 0 6px 9px 25px;
  padding: 7px 9px;
  overflow: auto;
  border-radius: 8px;
  background: color-mix(in srgb, var(--star-panel) 72%, transparent);
  color: var(--star-ink);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.rtn-app .rtn-live-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 6px 9px 25px;
  padding: 7px 9px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--star-panel) 72%, transparent);
}
.rtn-app .rtn-live-detail-block { display: flex; flex-direction: column; gap: 3px; min-inline-size: 0; }
.rtn-app .rtn-live-detail-block.is-failed .rtn-live-detail-label { color: var(--star-danger); }
.rtn-app .rtn-live-detail-label {
  color: var(--star-dim);
  font-size: 9.5px;
  letter-spacing: 0.04em;
}
.rtn-app .rtn-live-pre {
  max-height: 220px;
  margin: 0;
  padding: 7px 8px;
  overflow: auto;
  border-radius: 7px;
  background: color-mix(in srgb, var(--star-ink) 4%, transparent);
  color: var(--star-ink);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.rtn-app .rtn-live-failure-text { color: var(--star-ink); font-size: 11px; line-height: 1.55; }

.rtn-app .rtn-live-task-fold { margin: 4px 0 8px; }
.rtn-app .rtn-live-task-fold-body { gap: 2px; }
.rtn-app .rtn-live-task {
  border: 0;
  border-bottom: 1px solid var(--star-line-soft);
  border-radius: 0;
  background: transparent;
  overflow: visible;
}
.rtn-app .rtn-live-task:last-of-type { border-bottom: 0; }
.rtn-app .rtn-live-task > summary { list-style: none; }
.rtn-app .rtn-live-task > summary::-webkit-details-marker { display: none; }
.rtn-app .rtn-live-task-summary {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 5px 7px;
  border-radius: 8px;
  color: var(--star-ink);
  font-size: 11.5px;
  transition: background 0.14s ease;
}
.rtn-app .rtn-live-task-summary:hover { background: color-mix(in srgb, var(--star-blue) 4%, transparent); }
.rtn-app .rtn-live-task-summary:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--star-blue) 55%, transparent);
  outline-offset: 1px;
}
.rtn-app .rtn-live-task-title {
  flex: 1;
  min-inline-size: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.rtn-app .rtn-live-task-worker,
.rtn-app .rtn-live-task-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  color: var(--star-dim);
  font-size: 10px;
}
.rtn-app .rtn-live-task.is-failed .rtn-live-task-status { color: var(--star-danger); }
.rtn-app .rtn-live-tag {
  flex: none;
  padding: 1px 5px;
  border: 1px solid var(--star-line-soft);
  border-radius: 5px;
  color: var(--star-dim);
  font-size: 9px;
  line-height: 1.45;
}
.rtn-app .rtn-live-task-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 6px 9px 23px;
  padding: 8px 9px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--star-panel) 72%, transparent);
}
.rtn-app .rtn-live-task-block { display: flex; flex-direction: column; gap: 2px; min-inline-size: 0; }
.rtn-app .rtn-live-task-block.is-failed .rtn-live-detail-label { color: var(--star-danger); }
.rtn-app .rtn-live-task-copy {
  color: var(--star-ink);
  font-size: 11px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.rtn-app .rtn-live-task-output {
  padding-top: 5px;
  border-top: 1px dashed var(--star-line-soft);
}
.rtn-app .rtn-live-task-output > summary {
  cursor: pointer;
  color: var(--star-dim);
  font-size: 10px;
}
.rtn-app .rtn-live-task-output-body {
  max-height: 360px;
  padding-top: 4px;
  overflow: auto;
  color: var(--star-ink);
  font-size: 11.5px;
  line-height: 1.7;
}
.rtn-app .rtn-live-plan-raw {
  margin-top: 4px;
  color: var(--star-dim);
  font-size: 10px;
}
.rtn-app .rtn-live-plan-raw > summary { cursor: pointer; width: fit-content; }
.rtn-app .rtn-live-plan-raw > pre {
  max-height: 240px;
  margin: 5px 0 0;
  padding: 8px;
  overflow: auto;
  border-radius: 7px;
  background: color-mix(in srgb, var(--star-ink) 4%, transparent);
  color: var(--star-ink);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.rtn-app .rtn-live-task-empty {
  padding: 7px 8px;
  color: var(--star-dim);
  font-size: 11px;
}
@media (max-width: 720px) {
  .rtn-app .rtn-live-actor { max-width: 72px; }
  .rtn-app .rtn-live-kind { display: none; }
  .rtn-app .rtn-live-task-worker { display: none; }
  .rtn-app .rtn-live-text { font-size: 11px; }
  .rtn-app .rtn-live-row > .rtn-live-pre,
  .rtn-app .rtn-live-detail,
  .rtn-app .rtn-live-task-body { margin-left: 8px; }
}
@media (prefers-reduced-motion: reduce) {
  .rtn-app .rtn-live-row.is-running .rtn-live-dot,
  .rtn-app .rtn-live-row.is-pending .rtn-live-dot { animation: none; }
  .rtn-app .rtn-live-caret { transition: none; }
}
`
