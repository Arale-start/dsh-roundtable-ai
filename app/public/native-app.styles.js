// Native DSH panel styles. Every color comes from a host theme token with a
// light fallback so the same component can also run in the standalone dev
// harness without loading the old page stylesheet.

export default `
.rtn-legacy-ui {
  --bg: #f6f7f9;
  --panel: #ffffff;
  --text: #1f2329;
  --muted: #6b7280;
  --border: rgba(31, 35, 41, 0.12);
  --accent: #4d6bfe;
  --bubble: rgba(77, 107, 254, 0.12);
  --error: #d33;
  --radius: 12px;
  position: absolute;
  inset: 0;
  z-index: 200;
  overflow: hidden;
  color: var(--text);
  font: 14px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
  color-scheme: light dark;
}

.rtn-legacy-ui.rtn-legacy-inline {
  position: static;
  inset: auto;
  z-index: auto;
  overflow: visible;
}

@media (prefers-color-scheme: dark) {
  .rtn-legacy-ui {
    --bg: #16181d;
    --panel: #1e2127;
    --text: #e7e9ee;
    --muted: #9aa1ad;
    --border: rgba(231, 233, 238, 0.14);
    --bubble: rgba(77, 107, 254, 0.22);
  }
}

.rtn-legacy-ui .cards-overlay,
.rtn-legacy-ui .card-editor,
.rtn-legacy-ui .modal,
.rtn-legacy-ui .settings-overlay,
.rtn-legacy-ui .backdrop {
  position: absolute;
}

.rtn-legacy-ui .cards-dialog.cards-deck-dialog {
  width: min(1080px, 94%);
  max-height: min(880px, 92%);
}

.rtn-legacy-ui .card-editor-panel {
  width: min(1060px, 94%);
  max-height: min(840px, 90%);
}

.rtn-legacy-ui .settings-dialog {
  width: min(1040px, 94%);
  height: min(780px, 86%);
}

.rtn-legacy-ui .card-skill-picker {
  align-items: center;
}

.rtn-legacy-ui .card-skill-chip.is-on {
  border-color: rgba(236, 201, 136, 0.55);
  background: rgba(236, 201, 136, 0.12);
  color: #f7f0e4;
}

.rtn-legacy-ui .card-skill-add {
  width: 28px;
  height: 28px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.045);
  color: rgba(247, 240, 228, 0.78);
  font-size: 16px;
  line-height: 1;
}

.rtn-legacy-ui .card-skill-add:hover:not(:disabled) {
  border-color: rgba(236, 201, 136, 0.5);
  background: rgba(236, 201, 136, 0.12);
  color: #fff;
}

.rtn-legacy-ui .card-skill-add:disabled {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.02);
  color: rgba(247, 240, 228, 0.3);
  opacity: 1;
  cursor: not-allowed;
}

.rtn-legacy-ui .card-skill-popover {
  position: absolute;
  z-index: 6;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  box-sizing: border-box;
  border: 1px solid rgba(238, 211, 165, 0.28);
  border-radius: 14px;
  background: #16131a;
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.58), inset 0 1px 0 rgba(255, 255, 255, 0.05);
  color: #f4ecdf;
}

.rtn-legacy-ui .card-skill-popover-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 12px 8px;
}

.rtn-legacy-ui .card-skill-popover-empty {
  padding: 14px 4px;
  color: rgba(241, 231, 216, 0.58);
  font-size: 11px;
  line-height: 1.5;
}

.rtn-legacy-ui .card-skill-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 10px;
}

.rtn-legacy-ui .card-skill-option.is-on {
  border-color: rgba(236, 201, 136, 0.34);
  background: rgba(236, 201, 136, 0.08);
}

.rtn-legacy-ui .card-skill-option-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rtn-legacy-ui .card-skill-option-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.rtn-legacy-ui .card-skill-option-name {
  color: #f7f0e4;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
}

.rtn-legacy-ui .card-skill-source-tag,
.rtn-legacy-ui .card-skill-manual-tag {
  flex: none;
  padding: 2px 5px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  color: rgba(241, 231, 216, 0.55);
  font-size: 9px;
  line-height: 1.1;
}

.rtn-legacy-ui .card-skill-manual-tag {
  border-color: rgba(236, 201, 136, 0.35);
  background: rgba(236, 201, 136, 0.08);
  color: #f6d69b;
}

.rtn-legacy-ui .card-skill-count {
  letter-spacing: 0.02em;
}

.rtn-legacy-ui .card-skill-option-desc {
  color: rgba(241, 231, 216, 0.58);
  font-size: 10.5px;
  line-height: 1.5;
}

.rtn-legacy-ui .card-skill-option-toggle {
  width: 26px;
  height: 26px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.04);
  color: #f7f0e4;
  font-size: 14px;
  line-height: 1;
}

.rtn-legacy-ui .card-skill-option-toggle:hover:not(:disabled) {
  border-color: rgba(236, 201, 136, 0.6);
  background: rgba(236, 201, 136, 0.12);
}

.rtn-legacy-ui .card-skill-option-toggle.is-on {
  border-color: rgba(236, 201, 136, 0.55);
  background: rgba(236, 201, 136, 0.18);
  color: #f6d69b;
}

.rtn-legacy-ui .card-skill-option-toggle:disabled {
  color: rgba(247, 240, 228, 0.3);
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.02);
  opacity: 1;
  cursor: not-allowed;
}

.rtn-legacy-ui.rtn-skill-manager-shell {
  z-index: 240;
  overflow: visible;
}

.rtn-legacy-ui .skill-manager-dialog {
  width: min(1000px, 96vw);
  height: min(760px, 86vh);
  max-height: 86vh;
}

.rtn-legacy-ui .skill-manager-head {
  align-items: flex-start;
  padding-bottom: 4px;
}

.rtn-legacy-ui .skill-manager-head .hint {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.rtn-legacy-ui .skill-manager-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  overflow: hidden;
  padding: 6px 16px 8px;
}

.rtn-legacy-ui .skill-manager-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.rtn-legacy-ui .skill-manager-search {
  flex: 1;
  min-width: 0;
}

.rtn-legacy-ui .skill-manager-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 12px;
}

.rtn-legacy-ui .skill-manager-list {
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-right: 4px;
}

.rtn-legacy-ui .skill-manager-list-empty {
  color: var(--muted);
  font-size: 12px;
  line-height: 1.6;
  padding: 12px 6px;
}

.rtn-legacy-ui .skill-manager-row {
  width: 100%;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 8px 9px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.rtn-legacy-ui .skill-manager-row:hover {
  background: var(--bubble);
}

.rtn-legacy-ui .skill-manager-row.active {
  border-color: var(--accent);
  background: var(--bubble);
}

.rtn-legacy-ui .skill-manager-row-top {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.rtn-legacy-ui .skill-manager-row-name {
  flex: 1;
  min-width: 0;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-legacy-ui .skill-manager-row-source {
  color: var(--muted);
  font-size: 10px;
  line-height: 1.3;
}

.rtn-legacy-ui .skill-manager-row-desc {
  color: var(--muted);
  font-size: 11px;
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.rtn-legacy-ui .skill-manager-tag {
  flex: none;
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--muted);
  font-size: 9px;
  line-height: 1.1;
}

.rtn-legacy-ui .skill-manager-tag.manual {
  border-color: rgba(185, 138, 59, 0.42);
  background: rgba(185, 138, 59, 0.09);
  color: #b98a3b;
}

.rtn-legacy-ui .skill-manager-editor {
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.rtn-legacy-ui .skill-manager-editor-inner {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rtn-legacy-ui .skill-manager-editor-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.rtn-legacy-ui .skill-manager-editor-head h3 {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  line-height: 1.35;
}

.rtn-legacy-ui .skill-manager-command {
  flex: none;
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--muted);
  font-family: Consolas, monospace;
  font-size: 10px;
  white-space: nowrap;
}

.rtn-legacy-ui .skill-manager-note {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
  line-height: 1.5;
}

.rtn-legacy-ui .skill-manager-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--muted);
  font-size: 11px;
}

.rtn-legacy-ui .skill-manager-textarea {
  min-height: 220px;
  resize: vertical;
  font-family: inherit;
  line-height: 1.55;
}

.rtn-legacy-ui .skill-manager-flags {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rtn-legacy-ui .skill-manager-check {
  display: flex;
  align-items: center;
  gap: 7px;
  color: var(--text);
  font-size: 11px;
  cursor: pointer;
}

.rtn-legacy-ui .skill-manager-check input {
  margin: 0;
  accent-color: var(--accent);
}

.rtn-legacy-ui .skill-manager-success {
  color: var(--accent);
  font-size: 11px;
  line-height: 1.5;
}

.rtn-legacy-ui .skill-manager-confirm {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid rgba(211, 51, 51, 0.25);
  border-radius: 9px;
  background: rgba(211, 51, 51, 0.06);
  color: var(--text);
  font-size: 11px;
}

.rtn-legacy-ui .skill-manager-editor-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: auto;
  padding-top: 4px;
}

.rtn-legacy-ui .skill-manager-editor-spacer {
  flex: 1;
}

.rtn-legacy-ui .skill-manager-empty {
  min-height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 24px;
  color: var(--muted);
  text-align: center;
}

.rtn-legacy-ui .skill-manager-empty strong {
  color: var(--text);
  font-size: 13px;
}

.rtn-legacy-ui .skill-manager-footer-hint {
  margin-right: auto;
  color: var(--muted);
  font-size: 10px;
  line-height: 1.4;
}

.rtn-legacy-ui .rtn-composer-harness {
  padding: 12px 12px 10px;
  gap: 6px;
  border-radius: 22px;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-input {
  display: flex;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-textarea {
  flex: 1;
  width: 100%;
  min-height: 68px;
  max-height: 240px;
  padding: 2px 4px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
  resize: none;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-textarea::placeholder {
  color: var(--muted);
  opacity: 0.78;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools {
  align-items: center;
  gap: 8px;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-spacer {
  flex: 1;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .rail-btn.add,
.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .send-btn {
  margin-bottom: 0;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .rtn-permission {
  align-self: center;
}

.rtn-legacy-ui .rtn-slash-menu {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + 8px);
  z-index: 30;
  max-height: min(42vh, 380px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--panel);
  box-shadow: 0 18px 46px rgba(0, 0, 0, 0.28);
}

.rtn-legacy-ui .rtn-slash-head {
  flex: none;
  padding: 4px 8px 6px;
  color: var(--muted);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
}

.rtn-legacy-ui .rtn-slash-item {
  width: 100%;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.rtn-legacy-ui .rtn-slash-item:hover,
.rtn-legacy-ui .rtn-slash-item.active {
  border-color: var(--accent);
  background: var(--bubble);
}

.rtn-legacy-ui .rtn-slash-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.rtn-legacy-ui .rtn-slash-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rtn-legacy-ui .rtn-slash-command {
  color: var(--text);
  font-family: Consolas, monospace;
  font-size: 12px;
  white-space: nowrap;
}

.rtn-legacy-ui .rtn-slash-name {
  color: var(--muted);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-legacy-ui .rtn-slash-meta {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
}

.rtn-legacy-ui .rtn-slash-source,
.rtn-legacy-ui .rtn-slash-manual {
  padding: 2px 5px;
  border: 1px solid var(--border);
  border-radius: 999px;
  color: var(--muted);
  font-size: 9px;
  line-height: 1.1;
}

.rtn-legacy-ui .rtn-slash-manual {
  border-color: rgba(185, 138, 59, 0.42);
  color: #b98a3b;
}

.rtn-legacy-ui .rtn-slash-desc {
  color: var(--muted);
  font-size: 10.5px;
  line-height: 1.45;
}

.rtn-legacy-ui .rtn-slash-empty {
  padding: 12px 9px;
  color: var(--muted);
  font-size: 11px;
}

.rtn-legacy-ui .rtn-slash-foot {
  flex: none;
  margin-top: 4px;
  padding: 7px 9px 4px;
  border-top: 1px solid var(--border);
  color: var(--muted);
  font-size: 10px;
  line-height: 1.5;
}

.rtn-legacy-ui.rtn-delete-session-shell {
  z-index: 260;
  overflow: visible;
}

.rtn-legacy-ui .rtn-delete-session-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(8, 10, 14, 0.46);
  backdrop-filter: blur(2px);
  animation: rtn-delete-session-fade 0.16s ease-out;
}

.rtn-legacy-ui .rtn-delete-session-card {
  width: min(380px, 100%);
  padding: 22px 22px 18px;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 20px;
  background: var(--panel);
  color: var(--text);
  box-shadow: 0 24px 70px rgba(0, 0, 0, 0.3), 0 2px 8px rgba(0, 0, 0, 0.08);
  animation: rtn-delete-session-in 0.18s ease-out;
}

.rtn-legacy-ui .rtn-delete-session-title {
  margin: 0 0 8px;
  color: var(--text);
  font-size: 19px;
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.rtn-legacy-ui .rtn-delete-session-desc {
  margin: 0 0 20px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.65;
}

.rtn-legacy-ui .rtn-delete-session-danger,
.rtn-legacy-ui .rtn-delete-session-cancel {
  width: 100%;
  height: 44px;
  flex: none;
  border-radius: 13px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.rtn-legacy-ui .rtn-delete-session-danger {
  margin-bottom: 8px;
  border: 1px solid transparent;
  background: #d93a3a;
  color: #ffffff;
}

.rtn-legacy-ui .rtn-delete-session-danger:hover:not(:disabled) {
  background: #c62f2f;
}

.rtn-legacy-ui .rtn-delete-session-cancel {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
}

.rtn-legacy-ui .rtn-delete-session-cancel:hover:not(:disabled) {
  background: var(--bubble);
}

.rtn-legacy-ui .rtn-delete-session-danger:disabled,
.rtn-legacy-ui .rtn-delete-session-cancel:disabled {
  cursor: wait;
  opacity: 0.62;
}

.rtn-legacy-ui .rtn-delete-session-danger:focus-visible,
.rtn-legacy-ui .rtn-delete-session-cancel:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@keyframes rtn-delete-session-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

@keyframes rtn-delete-session-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-color-scheme: dark) {
  .rtn-legacy-ui .rtn-delete-session-danger {
    border-color: rgba(211, 51, 51, 0.35);
    background: rgba(211, 51, 51, 0.22);
    color: #ff8a8a;
  }

  .rtn-legacy-ui .rtn-delete-session-danger:hover:not(:disabled) {
    background: rgba(211, 51, 51, 0.3);
  }
}

@media (prefers-reduced-motion: reduce) {
  .rtn-legacy-ui .rtn-delete-session-overlay,
  .rtn-legacy-ui .rtn-delete-session-card {
    animation: none;
  }
}

.rtn-legacy-ui .rtn-permission {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  align-self: flex-end;
  min-height: 34px;
}

.rtn-legacy-ui .rtn-permission-btn {
  height: 30px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
}

.rtn-legacy-ui .rtn-permission-btn:hover:not(:disabled) {
  background: var(--bubble);
  color: var(--text);
}

.rtn-legacy-ui .rtn-permission-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.rtn-legacy-ui .rtn-permission-icon {
  width: 16px;
  height: 16px;
  flex: none;
  display: block;
}

.rtn-legacy-ui .rtn-permission-chevron {
  width: 12px;
  height: 12px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.7;
}

.rtn-legacy-ui .rtn-permission-label {
  white-space: nowrap;
}

.rtn-legacy-ui .rtn-permission-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 8px);
  z-index: 20;
  min-width: 196px;
  max-width: 300px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 12px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.24);
}

.rtn-legacy-ui .rtn-permission-option {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.rtn-legacy-ui .rtn-permission-option:hover {
  background: var(--bubble);
}

.rtn-legacy-ui .rtn-permission-option.active {
  background: var(--bubble);
}

.rtn-legacy-ui .rtn-permission-option .rtn-permission-icon {
  color: var(--muted);
}

.rtn-legacy-ui .rtn-permission-option.active .rtn-permission-icon {
  color: var(--accent);
}

.rtn-legacy-ui .rtn-permission-option-label {
  flex: 1;
  min-width: 0;
}

.rtn-legacy-ui .rtn-permission-check {
  color: var(--accent);
  font-size: 12px;
  font-weight: 700;
}

.rtn-legacy-ui .empty {
  --empty-accent: var(--accent);
  width: 100%;
  max-width: 760px;
  margin: auto;
  padding: 30px 34px 26px;
  border: 1px solid var(--border);
  border-color: color-mix(in srgb, var(--border) 72%, var(--empty-accent) 28%);
  border-radius: 22px;
  background: var(--panel);
  background:
    radial-gradient(circle at 0% 0%, color-mix(in srgb, var(--empty-accent) 11%, transparent) 0, transparent 38%),
    linear-gradient(135deg, color-mix(in srgb, var(--panel) 93%, var(--empty-accent) 7%), var(--panel));
  box-shadow: 0 24px 60px -38px rgba(22, 31, 50, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.28);
  color: var(--muted);
  font-size: 13px;
  line-height: 1.75;
  text-align: left;
}

.rtn-legacy-ui .empty.project {
  --empty-accent: #b58a4b;
}

.rtn-legacy-ui .empty.peer {
  --empty-accent: var(--accent);
}

@media (prefers-color-scheme: dark) {
  .rtn-legacy-ui .empty.project {
    --empty-accent: #d2ab6c;
  }
}

@media (max-width: 720px) {
  .rtn-legacy-ui .empty {
    padding: 22px 20px;
    border-radius: 18px;
  }
}

.rtn-app {
  --rtn-bg: var(--dsw-alias-bg-base, #f6f7f9);
  --rtn-layer: var(--dsw-alias-bg-layer-1, #ffffff);
  --rtn-layer-2: var(--dsw-alias-bg-layer-2, #f3f4f7);
  --rtn-overlay: var(--dsw-alias-bg-overlay, #ffffff);
  --rtn-border: var(--dsw-alias-border-l1, rgba(31, 35, 41, 0.12));
  --rtn-border-strong: var(--dsw-alias-border-l2, rgba(31, 35, 41, 0.22));
  --rtn-brand: #4d6bfe;
  --rtn-text: var(--dsw-alias-label-primary, #1f2329);
  --rtn-muted: var(--dsw-alias-label-secondary, #6b7280);
  --rtn-error: var(--dsw-alias-state-error-primary, #d33e4a);
  --rtn-success: var(--dsw-alias-state-success-primary, #2f9a64);
  --rtn-warn: var(--dsw-alias-state-warn-primary, #b98a3b);
  --rtn-idle: var(--dsw-alias-state-idle-primary, #9aa1ad);
  --rtn-sidebar: var(--dsw-alias-bg-layer-1, #ffffff);
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  overflow: hidden;
  position: relative;
  padding-top: var(--dsh-frame-top-clearance, 0px);
  color: var(--rtn-text);
  background: var(--rtn-bg);
  font: inherit;
}

.rtn-rail {
  position: absolute;
  top: calc(var(--dsh-frame-top-clearance, 0px) + 10px);
  left: 10px;
  z-index: 70;
  display: flex;
  gap: 6px;
}

.rtn-rail-btn {
  width: 34px;
  height: 34px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: var(--rtn-layer);
  color: var(--rtn-text);
  cursor: pointer;
  box-shadow: 0 4px 14px color-mix(in srgb, var(--rtn-text) 8%, transparent);
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.rtn-rail-btn:hover {
  color: var(--rtn-brand);
  background: var(--rtn-layer-2);
}

.rtn-rail-icon {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-app,
.rtn-app * {
  box-sizing: border-box;
}

.rtn-app button,
.rtn-app textarea,
.rtn-app input {
  font: inherit;
}

.rtn-side {
  width: 272px;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 56px 12px 12px;
  overflow-y: auto;
  border-right: 1px solid var(--rtn-border);
  background: var(--rtn-sidebar);
}

.rtn-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 2px 6px 8px;
  font-size: 14px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.rtn-brand-mark {
  width: 24px;
  height: 24px;
  color: var(--rtn-brand);
  flex: none;
}

.rtn-brand small {
  margin-left: auto;
  color: var(--rtn-muted);
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
}

.rtn-new {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  min-height: 36px;
  padding: 8px 12px;
  border: 1px solid transparent;
  border-radius: 11px;
  background: var(--rtn-brand);
  color: #fff;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  transition: filter 0.15s ease, opacity 0.15s ease;
}

.rtn-new:hover {
  filter: brightness(1.04);
}

.rtn-new.ghost {
  min-height: 32px;
  border-color: var(--rtn-border);
  background: transparent;
  color: var(--rtn-muted);
  font-weight: 500;
}

.rtn-new.ghost:hover {
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
  color: var(--rtn-text);
}

.rtn-side-label {
  margin: 8px 6px 0;
  color: var(--rtn-muted);
  font-size: 10px;
  letter-spacing: 0.08em;
}

.rtn-sessions {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0 -4px;
  padding: 0 4px;
}

.rtn-session {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--rtn-text);
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.rtn-session:hover {
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-session.active {
  border-color: color-mix(in srgb, var(--rtn-brand) 20%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 9%, transparent);
}

.rtn-session-title {
  overflow: hidden;
  color: var(--rtn-text);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-session-meta {
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.35;
}

.rtn-session-block {
  display: flex;
  flex-direction: column;
}

.rtn-session-row {
  position: relative;
}

.rtn-session {
  padding-right: 34px;
}

.rtn-session-more {
  position: absolute;
  top: 6px;
  right: 4px;
  z-index: 2;
  width: 24px;
  height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.15s ease, color 0.15s ease, background 0.15s ease;
}

.rtn-session-block.active .rtn-session-more,
.rtn-session-block.menu-open .rtn-session-more,
.rtn-session-row:hover .rtn-session-more {
  opacity: 1;
  pointer-events: auto;
}

.rtn-session-more:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-session-more:disabled {
  opacity: 0;
  cursor: default;
}

.rtn-session-menu {
  position: absolute;
  top: 34px;
  right: 4px;
  z-index: 20;
  min-width: 168px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: var(--rtn-layer);
  box-shadow: 0 12px 32px color-mix(in srgb, var(--rtn-text) 22%, transparent);
}

.rtn-session-menu-item {
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.rtn-session-menu-item:hover {
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
}

.rtn-session-menu-item.danger {
  color: var(--rtn-error);
}

.rtn-session-members {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px 8px 8px;
}

.rtn-session-members-label {
  color: var(--rtn-muted);
  font-size: 10px;
  letter-spacing: 0.06em;
}

.rtn-session-members .rtn-member {
  padding: 1px 7px;
  font-size: 10px;
}

.rtn-debate-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.rtn-debate-head {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rtn-debate-toggle {
  flex: 1;
  min-width: 0;
}

.rtn-debate-caret {
  margin-left: auto;
  display: inline-flex;
  color: var(--rtn-muted);
  transform: rotate(-90deg);
  transition: transform 0.15s ease;
}

.rtn-debate-caret.open {
  transform: rotate(0deg);
}

.rtn-debate-caret-icon {
  width: 14px;
  height: 14px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-debate-new {
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.rtn-debate-new:hover:not(:disabled) {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-debate-new:disabled {
  opacity: 0.45;
  cursor: default;
}

.rtn-debate-plus {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
}

.rtn-side-empty {
  margin: 0;
  padding: 6px 9px 8px;
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.5;
}

.rtn-side-foot {
  margin-top: auto;
  padding: 10px 6px 0;
  border-top: 1px solid var(--rtn-border);
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.55;
}

.rtn-side-bottom {
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid var(--rtn-border);
}

.rtn-side-legacy-foot {
  margin-top: auto;
  width: 100%;
}

.rtn-side-link {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.rtn-side-link:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-side-link small {
  margin-left: auto;
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-side-icon {
  width: 16px;
  height: 16px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--rtn-bg);
}

.rtn-top {
  flex: none;
  min-height: 50px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 10px 20px;
  position: relative;
  background: transparent;
}

.rtn-top-title {
  max-width: min(62%, calc(100% - 210px));
  min-width: 0;
  overflow: hidden;
  padding: 5px 16px;
  border: 1px solid var(--rtn-border);
  border-radius: 999px;
  background: var(--rtn-layer);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-shadow: 0 4px 18px color-mix(in srgb, var(--rtn-text) 10%, transparent);
}

.rtn-top-badge {
  flex: none;
  padding: 1px 7px;
  border: 1px solid var(--rtn-border);
  border-radius: 999px;
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.6;
}

.rtn-top-settings {
  flex: none;
  position: absolute;
  right: 20px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.4;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.rtn-top-settings:hover:not(:disabled) {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-top-settings:disabled {
  opacity: 0.45;
  cursor: default;
}

.rtn-top-settings .rtn-side-icon {
  width: 13px;
  height: 13px;
}

.rtn-top-members {
  display: flex;
  gap: 5px;
  margin-left: auto;
  overflow: hidden;
}

.rtn-member {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 130px;
  padding: 2px 8px;
  overflow: hidden;
  border: 1px solid var(--rtn-border);
  border-radius: 999px;
  color: var(--rtn-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-member i {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--rtn-brand);
}

.rtn-chat {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 20px 12px;
  display: flex;
  flex-direction: column;
}

.rtn-chat-inner {
  flex: none;
  width: 100%;
  max-width: 928px;
  margin: auto auto 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.rtn-chat-inner.rtn-chat-empty {
  min-height: 100%;
  justify-content: center;
  margin-top: 0;
}

.rtn-round {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.rtn-question {
  align-self: flex-end;
  max-width: 78%;
  padding: 8px 13px;
  border: 1px solid color-mix(in srgb, var(--rtn-brand) 17%, var(--rtn-border));
  border-radius: 14px 14px 4px 14px;
  background: color-mix(in srgb, var(--rtn-brand) 10%, transparent);
  color: var(--rtn-text);
  font-size: 13px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.rtn-trace {
  overflow: hidden;
  border: 1px solid var(--rtn-border);
  border-radius: 14px;
  background: color-mix(in srgb, var(--rtn-layer) 70%, transparent);
}

.rtn-trace-head {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 10px 13px;
  border: 0;
  background: transparent;
  color: var(--rtn-text);
  text-align: left;
  cursor: pointer;
}

.rtn-trace-title {
  flex: none;
  font-size: 11.5px;
  font-weight: 620;
}

.rtn-trace-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-trace-toggle {
  flex: none;
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-trace-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 9px 10px;
  border-top: 1px solid var(--rtn-border);
}

.rtn-task {
  overflow: hidden;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: var(--rtn-bg);
}

.rtn-task.failed {
  border-color: color-mix(in srgb, var(--rtn-error) 32%, var(--rtn-border));
}

.rtn-task-head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 8px 9px;
  border: 0;
  background: transparent;
  color: var(--rtn-text);
  font-size: 11px;
  text-align: left;
  cursor: pointer;
}

.rtn-task-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--rtn-muted);
}

.rtn-task-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-task-worker {
  flex: none;
  max-width: 92px;
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-task-status {
  flex: none;
  color: var(--rtn-muted);
  font-size: 10px;
  white-space: nowrap;
}

.rtn-task-status.running {
  color: var(--rtn-brand);
}

.rtn-task-status.failed {
  color: var(--rtn-error);
}

.rtn-task-chevron {
  flex: none;
  color: var(--rtn-muted);
  font-size: 9.5px;
  white-space: nowrap;
}

.rtn-task-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px 10px;
  border-top: 1px solid var(--rtn-border);
}

.rtn-task-meta {
  margin: 0;
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.5;
}

.rtn-task-error {
  color: var(--rtn-error);
}

.rtn-task-body {
  color: var(--rtn-text);
  font-size: 11px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.rtn-answers {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.rtn-card {
  flex: 1 1 280px;
  min-width: 240px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 13px;
  border: 1px solid var(--rtn-border);
  border-radius: 14px;
  background: var(--rtn-layer);
}

.rtn-card.failed {
  border-color: color-mix(in srgb, var(--rtn-error) 35%, var(--rtn-border));
}

.rtn-card.final {
  flex-basis: 100%;
}

.rtn-card-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  color: var(--rtn-text);
  font-size: 12px;
}

.rtn-card-head strong {
  flex: none;
  font-weight: 600;
}

.rtn-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--rtn-brand);
}

.rtn-card-model {
  margin-left: auto;
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-card-body {
  color: var(--rtn-text);
  font-size: 13px;
  line-height: 1.68;
  overflow-wrap: anywhere;
}

.rtn-card-body.failed {
  color: var(--rtn-error);
}

.rtn-overlay {
  position: absolute;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--rtn-bg) 64%, transparent);
  backdrop-filter: blur(8px);
}

.rtn-dialog {
  width: 100%;
  height: 100%;
  max-width: 1040px;
  max-height: 700px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--rtn-border);
  border-radius: 20px;
  background: var(--rtn-layer);
  color: var(--rtn-text);
  box-shadow: 0 24px 80px color-mix(in srgb, var(--rtn-text) 22%, transparent);
}

.rtn-dialog-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--rtn-border);
}

.rtn-dialog-heading {
  flex: 1;
  min-width: 0;
}

.rtn-dialog-title {
  margin: 0;
  font-size: 16px;
  font-weight: 660;
  line-height: 1.35;
}

.rtn-dialog-sub {
  margin: 5px 0 0;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.55;
}

.rtn-dialog-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.rtn-button {
  padding: 7px 11px;
  border: 1px solid var(--rtn-border);
  border-radius: 9px;
  background: transparent;
  color: var(--rtn-text);
  font-size: 11.5px;
  line-height: 1.3;
  cursor: pointer;
}

.rtn-button:hover {
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-button.primary {
  border-color: transparent;
  background: var(--rtn-brand);
  color: #fff;
}

.rtn-button.primary:hover {
  filter: brightness(1.04);
}

.rtn-button.danger {
  color: var(--rtn-error);
}

.rtn-icon-button {
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.rtn-icon-button:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-dialog.rtn-search-dialog {
  width: min(560px, 100%);
  height: auto;
  max-width: 560px;
  max-height: min(620px, 100%);
}

.rtn-search-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  padding: 16px 18px 18px;
}

.rtn-search-input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: var(--rtn-layer-2);
  color: var(--rtn-text);
  font-size: 12.5px;
  outline: none;
}

.rtn-search-input:focus {
  border-color: color-mix(in srgb, var(--rtn-brand) 55%, var(--rtn-border));
}

.rtn-search-results {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 0;
  max-height: 380px;
  overflow-y: auto;
}

.rtn-search-result {
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: 100%;
  padding: 9px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--rtn-text);
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.rtn-search-result:hover {
  border-color: color-mix(in srgb, var(--rtn-brand) 18%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-search-result-title {
  overflow: hidden;
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-search-result-meta {
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-search-empty {
  margin: 0;
  padding: 14px 4px;
  color: var(--rtn-muted);
  font-size: 11.5px;
}

.rtn-card-library {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  align-content: start;
  gap: 15px;
  padding: 18px 20px 22px;
  overflow-y: auto;
}

.rtn-card-tile {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 0;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--rtn-text);
  text-align: left;
  cursor: pointer;
}

.rtn-card-tile-art {
  aspect-ratio: 2 / 3;
  overflow: hidden;
  border: 1px solid var(--rtn-border);
  border-radius: 12px;
  background: var(--rtn-layer-2);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--rtn-text) 8%, transparent);
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}

.rtn-card-tile:hover .rtn-card-tile-art {
  transform: translateY(-2px);
  box-shadow: 0 8px 22px color-mix(in srgb, var(--rtn-text) 15%, transparent);
}

.rtn-card-tile-art img,
.rtn-card-preview img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.rtn-card-tile-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rtn-card-tile-meta strong {
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.rtn-card-tile-meta span {
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.rtn-card-tile-meta small {
  color: var(--rtn-brand);
  font-size: 9.5px;
}

.rtn-card-editor {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 210px minmax(0, 1fr);
  gap: 22px;
  padding: 18px 20px 20px;
  overflow-y: auto;
}

.rtn-card-preview {
  align-self: start;
  min-width: 0;
}

.rtn-card-preview img {
  aspect-ratio: 2 / 3;
  height: auto;
  border: 1px solid var(--rtn-border);
  border-radius: 16px;
  box-shadow: 0 8px 24px color-mix(in srgb, var(--rtn-text) 16%, transparent);
}

.rtn-card-form {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding-bottom: 2px;
}

.rtn-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  color: var(--rtn-muted);
  font-size: 11px;
}

.rtn-field-input,
.rtn-field-textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--rtn-border);
  border-radius: 9px;
  outline: none;
  background: var(--rtn-bg);
  color: var(--rtn-text);
  font-size: 12px;
  line-height: 1.5;
}

.rtn-field-textarea {
  min-height: 98px;
  resize: vertical;
}

.rtn-field-input:focus,
.rtn-field-textarea:focus {
  border-color: var(--rtn-brand);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rtn-brand) 12%, transparent);
}

.rtn-field-hint {
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.45;
}

.rtn-skill-picker {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.rtn-skill-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 9px;
  border: 1px solid var(--rtn-border);
  border-radius: 8px;
  color: var(--rtn-muted);
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.rtn-skill-chip:hover {
  background: color-mix(in srgb, var(--rtn-brand) 5%, transparent);
}

.rtn-skill-chip:has(input:checked) {
  border-color: color-mix(in srgb, var(--rtn-brand) 45%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 9%, transparent);
  color: var(--rtn-text);
}

.rtn-skill-chip input {
  margin: 0;
  accent-color: var(--rtn-brand);
}

.rtn-form-error {
  margin: 0;
  color: var(--rtn-error);
  font-size: 11px;
  line-height: 1.5;
}

.rtn-dialog-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
}

.rtn-dialog-spacer {
  flex: 1;
}

.rtn-settings-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 20px 20px;
  overflow-y: auto;
}

.rtn-provider-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 13px 14px;
  border: 1px solid var(--rtn-border);
  border-radius: 14px;
  background: var(--rtn-bg);
}

.rtn-provider-new {
  border-style: dashed;
}

.rtn-provider-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--rtn-text);
  font-size: 12px;
}

.rtn-provider-head strong {
  font-weight: 600;
}

.rtn-provider-head span {
  margin-left: auto;
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-provider-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px 12px;
}

.rtn-field-wide {
  grid-column: 1 / -1;
}

.rtn-provider-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rtn-note {
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.5;
}

.rtn-session-dialog {
  max-width: 760px;
}

.rtn-session-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 20px 20px;
  overflow-y: auto;
}

.rtn-session-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rtn-session-section-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  color: var(--rtn-muted);
  font-size: 11px;
}

.rtn-session-rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.rtn-seat-row {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--rtn-border);
  border-radius: 11px;
  background: var(--rtn-bg);
}

.rtn-seat-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rtn-seat-info strong {
  color: var(--rtn-text);
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.rtn-seat-info small {
  color: var(--rtn-muted);
  font-size: 10px;
  overflow-wrap: anywhere;
}

.rtn-select {
  min-width: 0;
  max-width: 180px;
  padding: 6px 8px;
  border: 1px solid var(--rtn-border);
  border-radius: 8px;
  outline: none;
  background: var(--rtn-layer);
  color: var(--rtn-text);
  font-size: 11px;
}

.rtn-select:focus {
  border-color: var(--rtn-brand);
}

.rtn-seat-remove {
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
}

.rtn-seat-remove:hover {
  color: var(--rtn-error);
  background: color-mix(in srgb, var(--rtn-error) 8%, transparent);
}

.rtn-seat-add {
  display: flex;
  align-items: center;
  gap: 8px;
}

.rtn-seat-add .rtn-select {
  flex: 1;
  max-width: none;
}

.rtn-thinking {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 2px;
  color: var(--rtn-muted);
  font-size: 11.5px;
}

.rtn-spinner {
  width: 12px;
  height: 12px;
  border: 1.5px solid color-mix(in srgb, var(--rtn-brand) 22%, var(--rtn-border));
  border-top-color: var(--rtn-brand);
  border-radius: 50%;
  animation: rtn-spin 0.9s linear infinite;
}

@keyframes rtn-spin {
  to { transform: rotate(360deg); }
}

.rtn-round-error {
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--rtn-error) 24%, var(--rtn-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--rtn-error) 7%, transparent);
  color: var(--rtn-error);
  font-size: 11.5px;
  line-height: 1.55;
}

.rtn-composer-wrap {
  flex: none;
  padding: 10px 20px 14px;
  background: var(--rtn-bg);
}

.rtn-composer-inner {
  width: 100%;
  max-width: 860px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.rtn-composer {
  display: flex;
  align-items: flex-end;
  gap: 9px;
  padding: 7px 8px 7px 14px;
  border: 1px solid var(--rtn-border-strong);
  border-radius: 17px;
  background: var(--rtn-layer);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--rtn-text) 7%, transparent);
}

.rtn-composer:focus-within {
  border-color: color-mix(in srgb, var(--rtn-brand) 45%, var(--rtn-border-strong));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rtn-brand) 9%, transparent);
}

.rtn-input {
  flex: 1;
  width: 100%;
  min-height: 26px;
  max-height: 150px;
  padding: 4px 0;
  overflow-y: auto;
  border: 0;
  outline: 0;
  resize: none;
  background: transparent;
  color: var(--rtn-text);
  font-size: 13px;
  line-height: 1.5;
}

.rtn-input::placeholder {
  color: var(--rtn-muted);
  opacity: 0.74;
}

.rtn-send {
  width: 34px;
  height: 34px;
  flex: none;
  display: inline-grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: var(--rtn-brand);
  color: #fff;
  cursor: pointer;
}

.rtn-send:disabled {
  opacity: 0.38;
  cursor: default;
}

.rtn-send svg {
  width: 16px;
  height: 16px;
}

.rtn-statusline {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  padding: 0 4px;
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.5;
}

.rtn-error-bar {
  margin-bottom: 8px;
  padding: 7px 10px;
  border: 1px solid color-mix(in srgb, var(--rtn-error) 24%, var(--rtn-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--rtn-error) 7%, transparent);
  color: var(--rtn-error);
  font-size: 11px;
  line-height: 1.5;
}

.rtn-empty {
  --rtn-empty-accent: var(--rtn-brand);
  width: 100%;
  max-width: 760px;
  margin: auto;
  padding: 30px 34px 26px;
  border: 1px solid color-mix(in srgb, var(--rtn-border) 72%, var(--rtn-empty-accent) 28%);
  border-radius: 22px;
  background:
    radial-gradient(circle at 0% 0%, color-mix(in srgb, var(--rtn-empty-accent) 11%, transparent) 0, transparent 38%),
    linear-gradient(135deg, color-mix(in srgb, var(--rtn-layer) 93%, var(--rtn-empty-accent) 7%), var(--rtn-layer));
  box-shadow: 0 24px 60px -38px color-mix(in srgb, var(--rtn-text) 45%, transparent);
  color: var(--rtn-muted);
  font-size: 13px;
  line-height: 1.75;
  text-align: left;
}

.rtn-empty.project {
  --rtn-empty-accent: var(--rtn-warn);
}

.rtn-empty.peer {
  --rtn-empty-accent: var(--rtn-brand);
}

.rtn-empty-hero {
  display: flex;
  align-items: flex-start;
  gap: 18px;
}

.rtn-empty-emblem {
  flex: none;
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--rtn-empty-accent) 25%, var(--rtn-border));
  border-radius: 16px;
  background: color-mix(in srgb, var(--rtn-empty-accent) 12%, var(--rtn-layer));
  color: var(--rtn-empty-accent);
}

.rtn-empty-emblem .rtn-side-icon {
  width: 30px;
  height: 30px;
  stroke-width: 1.5;
}

.rtn-empty-copy {
  min-width: 0;
}

.rtn-empty-kicker {
  margin-bottom: 6px;
  color: var(--rtn-empty-accent);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.18em;
}

.rtn-empty-title {
  margin: 0;
  color: var(--rtn-text);
  font-size: 22px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.rtn-empty-desc {
  max-width: 62ch;
  margin: 8px 0 0;
  color: var(--rtn-muted);
  font-size: 13.5px;
  line-height: 1.8;
}

.rtn-empty-seat-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px solid var(--rtn-border);
}

.rtn-empty-seats-label {
  color: var(--rtn-muted);
  font-size: 11px;
  letter-spacing: 0.08em;
}

.rtn-empty-seat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px 4px 7px;
  border: 1px solid var(--rtn-border);
  border-radius: 999px;
  background: color-mix(in srgb, var(--rtn-layer) 82%, transparent);
  color: var(--rtn-text);
  font-size: 12px;
  line-height: 1.3;
}

.rtn-empty-seat i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--rtn-brand);
}

.rtn-empty-warning {
  color: var(--rtn-muted);
  font-size: 12px;
}

.rtn-empty-hint {
  margin: 14px 0 0;
  color: var(--rtn-muted);
  font-size: 12px;
}

.rtn-gate {
  padding: 16px 18px 15px;
  border: 1px solid var(--rtn-border);
  border-radius: 16px;
  background: var(--rtn-layer);
}

.rtn-gate-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}

.rtn-gate-kicker {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--rtn-brand);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.12em;
}

.rtn-gate-kicker::before {
  content: '';
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--rtn-brand);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--rtn-brand) 14%, transparent);
}

.rtn-gate-count {
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-gate-title {
  margin: 0;
  font-size: 16px;
  font-weight: 660;
  line-height: 1.35;
}

.rtn-gate-subtitle {
  margin: 6px 0 0;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.rtn-gate-questions {
  margin-top: 12px;
}

.rtn-gate-question {
  padding: 12px 0;
  border-top: 1px solid var(--rtn-border);
}

.rtn-gate-question:first-child {
  border-top: 0;
  padding-top: 7px;
}

.rtn-gate-qhead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.rtn-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid var(--rtn-border);
  border-radius: 999px;
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.55;
  white-space: nowrap;
}

.rtn-tag.impact {
  border-color: color-mix(in srgb, var(--rtn-brand) 28%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
  color: var(--rtn-brand);
}

.rtn-tag.required {
  border-color: color-mix(in srgb, var(--rtn-warn) 28%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-warn) 9%, transparent);
  color: var(--rtn-warn);
}

.rtn-gate-qtitle {
  color: var(--rtn-text);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
}

.rtn-gate-why {
  margin: 5px 0 0;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.55;
}

.rtn-gate-options {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 9px;
}

.rtn-gate-option {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 8px 10px;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.rtn-gate-option:hover {
  background: color-mix(in srgb, var(--rtn-brand) 4%, transparent);
}

.rtn-gate-option:has(input:checked) {
  border-color: color-mix(in srgb, var(--rtn-brand) 56%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
}

.rtn-gate-option input {
  flex: none;
  margin: 2px 0 0;
  accent-color: var(--rtn-brand);
}

.rtn-gate-option-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rtn-gate-option-label {
  color: var(--rtn-text);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.35;
}

.rtn-gate-recommended {
  margin-left: 6px;
  padding: 0 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--rtn-warn) 10%, transparent);
  color: var(--rtn-warn);
  font-size: 9.5px;
  font-style: normal;
  font-weight: 600;
}

.rtn-gate-option-desc {
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.4;
}

.rtn-gate-custom {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 8px;
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-gate-custom input {
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--rtn-border);
  border-radius: 9px;
  outline: none;
  background: var(--rtn-bg);
  color: var(--rtn-text);
  font-size: 11.5px;
}

.rtn-gate-custom input:focus {
  border-color: var(--rtn-brand);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rtn-brand) 12%, transparent);
}

.rtn-gate-error {
  margin: 10px 0 0;
  color: var(--rtn-error);
  font-size: 11px;
}

.rtn-gate-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 12px;
}

.rtn-gate-submit {
  min-width: 110px;
  padding: 8px 14px;
  border: 0;
  border-radius: 10px;
  background: var(--rtn-brand);
  color: #fff;
  font-size: 12px;
  cursor: pointer;
}

.rtn-gate-submit:disabled,
.rtn-gate input:disabled {
  opacity: 0.55;
  cursor: default;
}

.rtn-usage-row {
  display: flex;
  justify-content: flex-end;
  margin-top: 2px;
}

.rtn-round-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: -4px;
  min-height: 16px;
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.4;
}

.rtn-round-usage {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.rtn-round-usage:hover {
  color: var(--rtn-text);
}

.rtn-round-usage .rtn-usage-icon {
  width: 12px;
  height: 12px;
}

.rtn-round-duration {
  font-variant-numeric: tabular-nums;
}

.rtn-usage-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 7px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease;
}

.rtn-usage-btn:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-usage-icon {
  width: 14px;
  height: 14px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  display: block;
}

.rtn-status-usage {
  padding: 1px 4px;
  margin: -1px -4px;
  font-size: 10px;
}

.rtn-status-usage .rtn-usage-icon {
  width: 12px;
  height: 12px;
}

.rtn-usage-popover {
  position: fixed;
  z-index: 80;
  width: 342px;
  max-width: calc(100vw - 24px);
  max-height: min(70vh, 520px);
  overflow-y: auto;
  border: 1px solid var(--rtn-border);
  border-radius: 15px;
  background: var(--rtn-overlay);
  color: var(--rtn-text);
  box-shadow: 0 18px 50px color-mix(in srgb, var(--rtn-text) 18%, transparent),
    0 2px 8px color-mix(in srgb, var(--rtn-text) 7%, transparent);
  backdrop-filter: blur(18px);
}

.rtn-usage-head {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--rtn-border);
}

.rtn-usage-mode-toggle {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--rtn-border);
  border-radius: 9px;
  background: transparent;
  color: var(--rtn-muted);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.rtn-usage-mode-toggle:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-usage-mode-toggle[data-mode='cost'] {
  border-color: color-mix(in srgb, var(--rtn-warn) 50%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-warn) 12%, transparent);
  color: var(--rtn-warn);
}

.rtn-usage-mode-toggle .rtn-usage-icon {
  width: 16px;
  height: 16px;
}

.rtn-usage-title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rtn-usage-title strong {
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.rtn-usage-title span {
  color: var(--rtn-muted);
  font-size: 10px;
}

.rtn-usage-total {
  flex: none;
  color: var(--rtn-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rtn-context-btn {
  appearance: none;
  border: 0;
  background: transparent;
  padding: 0;
  margin: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.rtn-context-btn:hover {
  color: var(--rtn-text);
}

.rtn-context-btn:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--rtn-brand) 55%, transparent);
  outline-offset: 2px;
  border-radius: 6px;
}

.rtn-context-popover {
  width: 332px;
}

.rtn-context-head {
  border-bottom: 0;
  padding-bottom: 3px;
}

.rtn-context-body {
  padding-top: 2px;
}

.rtn-context-seat {
  display: flex;
  align-items: baseline;
  gap: 7px;
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.4;
}

.rtn-context-seat small {
  color: var(--rtn-muted);
  font-size: 10px;
  opacity: 0.82;
}

.rtn-context-progress {
  height: 6px;
  margin: 9px 0 12px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in srgb, var(--rtn-text) 9%, transparent);
}

.rtn-context-progress span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, color-mix(in srgb, var(--rtn-brand) 76%, #7cc4ff), var(--rtn-brand));
  transition: width 0.32s ease;
}

.rtn-context-parts {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.rtn-context-part {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 20px;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.4;
}

.rtn-context-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 2.5px;
  background: #9ca3af;
}

.rtn-context-dot[data-kind='system'] {
  background: #9ca3af;
}

.rtn-context-dot[data-kind='tools'] {
  background: #8b5cf6;
}

.rtn-context-dot[data-kind='conversation'] {
  background: #3b82f6;
}

.rtn-context-label {
  flex: 1;
  min-width: 0;
}

.rtn-context-value {
  flex: none;
  color: var(--rtn-text);
  font-variant-numeric: tabular-nums;
}

.rtn-usage-body {
  padding: 11px 14px 14px;
}

.rtn-usage-models {
  margin-bottom: 7px;
}

.rtn-usage-row-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 2.5px 0;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.45;
}

.rtn-usage-label {
  flex: none;
  color: var(--rtn-muted);
}

.rtn-usage-value {
  min-width: 0;
  color: var(--rtn-text);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.rtn-usage-models-list {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
  min-width: 0;
  text-align: right;
}

.rtn-usage-model-line {
  max-width: 100%;
  color: var(--rtn-text);
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.rtn-usage-divider {
  height: 1px;
  margin: 9px 0 7px;
  background: var(--rtn-border);
}

.rtn-usage-cost-model {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: var(--rtn-text);
  font-size: 11.5px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.rtn-usage-cost-model small {
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

.rtn-usage-cost-amount {
  flex: none;
  color: var(--rtn-text);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rtn-usage-note {
  margin: 10px 0 0;
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.45;
}

.rtn-approx-tip {
  position: fixed;
  z-index: 90;
  max-width: 240px;
  padding: 6px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--rtn-text) 82%, transparent);
  color: var(--rtn-bg);
  font-size: 11px;
  line-height: 1.35;
  box-shadow: 0 6px 18px color-mix(in srgb, var(--rtn-text) 16%, transparent);
  pointer-events: none;
  white-space: nowrap;
}

.rtn-md p {
  margin: 0 0 8px;
}

.rtn-md p:last-child {
  margin-bottom: 0;
}

.rtn-md h3,
.rtn-md h4,
.rtn-md h5,
.rtn-md h6 {
  margin: 14px 0 6px;
  font-weight: 650;
  line-height: 1.4;
}

.rtn-md h3 { font-size: 15px; }
.rtn-md h4 { font-size: 14px; }
.rtn-md h5 { font-size: 13px; }

.rtn-md ul,
.rtn-md ol {
  margin: 0 0 8px;
  padding-left: 20px;
}

.rtn-md li {
  margin: 2px 0;
}

.rtn-md pre {
  margin: 8px 0;
  padding: 10px 12px;
  overflow-x: auto;
  border: 1px solid var(--rtn-border);
  border-radius: 9px;
  background: var(--rtn-layer-2);
}

.rtn-md pre code {
  padding: 0;
  border: 0;
  background: transparent;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11.5px;
}

.rtn-md code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--rtn-layer-2);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.92em;
}

.rtn-md blockquote {
  margin: 8px 0;
  padding-left: 11px;
  border-left: 2px solid color-mix(in srgb, var(--rtn-brand) 35%, var(--rtn-border));
  color: var(--rtn-muted);
}

@media (max-width: 760px) {
  .rtn-side {
    width: 204px;
    padding: 56px 8px 10px;
  }
  .rtn-top {
    padding: 9px 12px;
  }
  .rtn-top-title {
    max-width: min(62%, calc(100% - 170px));
  }
  .rtn-top-settings span {
    display: none;
  }
  .rtn-top-members {
    display: none;
  }
  .rtn-empty {
    padding: 22px 20px;
    border-radius: 18px;
  }
  .rtn-empty-hero {
    gap: 14px;
  }
  .rtn-empty-emblem {
    width: 44px;
    height: 44px;
    border-radius: 14px;
  }
  .rtn-empty-emblem .rtn-side-icon {
    width: 26px;
    height: 26px;
  }
  .rtn-empty-title {
    font-size: 20px;
  }
  .rtn-chat {
    padding: 16px 12px 10px;
  }
  .rtn-composer-wrap {
    padding: 9px 12px 11px;
  }
  .rtn-overlay {
    padding: 10px;
  }
  .rtn-card-editor {
    grid-template-columns: 1fr;
    padding: 14px 14px 18px;
  }
  .rtn-card-preview {
    width: 170px;
    margin: 0 auto;
  }
  .rtn-dialog-head {
    padding: 14px 14px 11px;
  }
  .rtn-dialog-sub {
    display: none;
  }
  .rtn-provider-fields {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .rtn-legacy-ui .skill-manager-dialog {
    width: 96vw;
    height: 88vh;
    max-height: 88vh;
  }
  .rtn-legacy-ui .skill-manager-body {
    padding: 6px 10px 8px;
  }
  .rtn-legacy-ui .skill-manager-grid {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(140px, 38%) minmax(0, 1fr);
  }
  .rtn-legacy-ui .skill-manager-list {
    max-height: 220px;
  }
}

/* Inline project thinking: one collapsed row, expandable tasks and rollups. */
.rtn-trace-icon {
  width: 14px;
  height: 14px;
  flex: none;
  display: block;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.65;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-thinking-panel {
  margin: 3px 0 11px;
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--border) 76%, transparent);
  border-radius: 16px;
  background: color-mix(in srgb, var(--panel) 92%, transparent);
  color: var(--text);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text) 5%, transparent),
    0 10px 28px color-mix(in srgb, var(--text) 4%, transparent);
  backdrop-filter: blur(12px);
}

.rtn-thinking-head {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 44px;
  padding: 9px 13px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.16s ease;
}

.rtn-thinking-head:hover {
  background: color-mix(in srgb, var(--accent) 5%, transparent);
}

.rtn-thinking-head:focus-visible,
.rtn-thinking-item-head:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
  outline-offset: -2px;
}

.rtn-thinking-head-main {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.rtn-thinking-icon {
  display: inline-grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--accent) 11%, transparent);
  color: var(--accent);
}

.rtn-thinking-icon .rtn-trace-icon {
  width: 13px;
  height: 13px;
}

.rtn-thinking-title {
  font-size: 12.5px;
  font-weight: 650;
  letter-spacing: 0.01em;
  white-space: nowrap;
}

.rtn-thinking-phase {
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  color: color-mix(in srgb, var(--accent) 76%, var(--text));
  font-size: 9.5px;
  line-height: 1.45;
  white-space: nowrap;
}

.rtn-thinking-latest {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--muted);
  font-size: 10.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-thinking-head-caret,
.rtn-thinking-row-caret {
  flex: none;
  color: var(--muted);
  font-size: 10px;
  line-height: 1;
  opacity: 0.8;
}

.rtn-thinking-body {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 0 10px 11px;
  border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
  animation: rtn-thinking-in 0.18s ease both;
}

@keyframes rtn-thinking-in {
  from {
    opacity: 0;
    transform: translateY(-3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes rtn-dot-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}

.rtn-thinking-item {
  overflow: hidden;
  border: 1px solid color-mix(in srgb, var(--border) 74%, transparent);
  border-radius: 12px;
  background: color-mix(in srgb, var(--panel) 96%, transparent);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}

.rtn-thinking-item.active {
  border-color: color-mix(in srgb, var(--accent) 38%, var(--border));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 6%, transparent);
}

.rtn-thinking-item.failed {
  border-color: color-mix(in srgb, var(--error) 35%, var(--border));
}

.rtn-thinking-activity {
  margin: -2px 12px 8px 37px;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.rtn-thinking-item.active .rtn-thinking-activity {
  color: color-mix(in srgb, var(--accent) 72%, var(--text));
}

.rtn-thinking-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 38px;
  padding: 7px 9px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.rtn-thinking-item-head:hover {
  background: color-mix(in srgb, var(--accent) 4%, transparent);
}

.rtn-thinking-avatar {
  display: inline-grid;
  place-items: center;
  width: 21px;
  height: 21px;
  flex: none;
  border-radius: 7px;
  color: #fff;
  box-shadow: 0 1px 3px color-mix(in srgb, var(--text) 16%, transparent);
}

.rtn-thinking-avatar .rtn-trace-icon {
  width: 12px;
  height: 12px;
}

.rtn-thinking-worker {
  flex: none;
  max-width: 88px;
  overflow: hidden;
  color: var(--muted);
  font-size: 10px;
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-thinking-task {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 11.5px;
  font-weight: 560;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-thinking-tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  color: color-mix(in srgb, var(--accent) 78%, var(--text));
  font-size: 8.5px;
  line-height: 1.5;
}

.rtn-thinking-status {
  flex: none;
  color: var(--muted);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  white-space: nowrap;
}

.rtn-thinking-item.active .rtn-thinking-status {
  color: color-mix(in srgb, var(--accent) 72%, var(--text));
}

.rtn-thinking-item.failed .rtn-thinking-status {
  color: var(--error);
}

.rtn-thinking-item-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 8px 9px;
  border-top: 1px solid color-mix(in srgb, var(--border) 64%, transparent);
  animation: rtn-thinking-in 0.18s ease both;
}

.rtn-thinking-roll {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 8px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--accent) 4.5%, transparent);
  color: var(--text);
  font-size: 10.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.rtn-thinking-roll-label {
  flex: none;
  padding-top: 1px;
  color: var(--muted);
  font-size: 9px;
  letter-spacing: 0.04em;
  opacity: 0.86;
}

.rtn-step {
  border: 1px solid color-mix(in srgb, var(--border) 68%, transparent);
  border-radius: 9px;
  background: color-mix(in srgb, var(--panel) 88%, transparent);
  overflow: hidden;
}

.rtn-step.running {
  border-color: color-mix(in srgb, var(--accent) 28%, var(--border));
  background: color-mix(in srgb, var(--accent) 3.5%, var(--panel));
}

.rtn-step.failed {
  border-color: color-mix(in srgb, var(--error) 30%, var(--border));
}

.rtn-step summary {
  list-style: none;
}

.rtn-step summary::-webkit-details-marker {
  display: none;
}

.rtn-step-summary-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 30px;
  padding: 5px 7px;
  cursor: pointer;
  user-select: none;
}

.rtn-step-kind {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  color: var(--muted);
  font-size: 9.5px;
  line-height: 1.3;
  white-space: nowrap;
}

.rtn-step-kind .rtn-trace-icon {
  width: 12px;
  height: 12px;
}

.rtn-step-roll {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 10.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-step-running,
.rtn-step-time {
  flex: none;
  color: var(--muted);
  font-size: 9px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rtn-step-running {
  color: var(--accent);
  animation: rtn-dot-pulse 1.15s ease-in-out infinite;
}

.rtn-step-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 7px 8px;
}

.rtn-step-detail-pre,
.rtn-step-block pre {
  max-height: 260px;
  margin: 0;
  padding: 7px 8px;
  overflow: auto;
  border-radius: 7px;
  background: color-mix(in srgb, var(--text) 3.8%, transparent);
  color: var(--text);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.rtn-step-block {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.rtn-step-block > span {
  color: var(--muted);
  font-size: 9px;
}

.rtn-step-block.failed pre {
  color: var(--error);
}

.rtn-plan-raw {
  margin-top: 1px;
  color: var(--muted);
  font-size: 10px;
}

.rtn-plan-raw summary {
  cursor: pointer;
  padding: 3px 0;
  user-select: none;
}

.rtn-plan-raw pre {
  max-height: 220px;
  margin: 4px 0 0;
  padding: 8px;
  overflow: auto;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text) 3.6%, transparent);
  color: var(--muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 9.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.rtn-thinking-output {
  max-height: 380px;
  padding-top: 7px;
  overflow: auto;
  border-top: 1px dashed color-mix(in srgb, var(--border) 74%, transparent);
  color: var(--text);
  font-size: 11.5px;
  line-height: 1.6;
}

.rtn-thinking-block-title {
  margin-bottom: 4px;
  color: var(--muted);
  font-size: 9px;
  letter-spacing: 0.05em;
}

.rtn-thinking-output .md-p,
.rtn-thinking-output p {
  margin: 0 0 6px;
}

.rtn-thinking-feedback {
  padding: 7px 8px;
  border-radius: 8px;
  background: color-mix(in srgb, #d97706 8%, transparent);
  color: color-mix(in srgb, #b45309 70%, var(--text));
  font-size: 10px;
  line-height: 1.5;
}

.rtn-thinking-feedback > span {
  display: block;
  margin-bottom: 2px;
  font-size: 9px;
  opacity: 0.8;
}

.rtn-thinking-error {
  padding: 6px 8px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--error) 7%, transparent);
  color: var(--error);
  font-size: 10px;
  line-height: 1.5;
}

.rtn-thinking-waiting {
  padding: 5px 0 1px;
  color: var(--muted);
  font-size: 10px;
  text-align: center;
  letter-spacing: 0.02em;
}

@media (max-width: 700px) {
  .rtn-thinking-latest {
    display: none;
  }
  .rtn-thinking-worker {
    max-width: 58px;
  }
  .rtn-thinking-item-head {
    gap: 5px;
    padding: 7px 7px;
  }
}

/* P0 artifacts: top-bar trigger and a two-pane workspace drawer. */
.rtn-artifact-glyph {
  width: 16px;
  height: 16px;
  flex: none;
  display: block;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-top-actions {
  position: absolute;
  right: 18px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
}

.rtn-artifact-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--rtn-muted);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: color 0.16s ease, border-color 0.16s ease, background 0.16s ease;
}

.rtn-artifact-btn:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-text) 5%, transparent);
  border-color: var(--rtn-border);
}

.rtn-artifact-btn.active {
  border-color: color-mix(in srgb, var(--rtn-brand) 45%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 9%, var(--rtn-overlay));
  color: color-mix(in srgb, var(--rtn-brand) 80%, var(--rtn-text));
}

.rtn-artifact-btn-icon {
  width: 16px;
  height: 16px;
}

.rtn-artifact-backdrop {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 110;
  background: color-mix(in srgb, var(--rtn-text) 24%, transparent);
  backdrop-filter: blur(3px);
  animation: rtn-artifact-fade 0.2s ease both;
}

.rtn-artifact-sidebar {
  position: relative;
  z-index: 5;
  flex: 0 0 auto;
  align-self: stretch;
  width: clamp(440px, 46vw, 760px);
  height: auto;
  max-height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-left: 1px solid var(--rtn-border);
  background: var(--rtn-overlay);
  color: var(--rtn-text);
  box-shadow: -14px 0 42px color-mix(in srgb, var(--rtn-text) 9%, transparent);
  animation: rtn-artifact-in 0.24s cubic-bezier(0.22, 0.92, 0.3, 1) both;
}

.rtn-artifact-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 18px 8px;
}

.rtn-artifact-head-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rtn-artifact-kicker {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--rtn-muted);
  font-size: 9px;
  letter-spacing: 0.16em;
  line-height: 1.4;
}

.rtn-artifact-kicker-icon {
  width: 14px;
  height: 14px;
  opacity: 0.8;
}

.rtn-artifact-title {
  margin: 1px 0 2px;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.25;
}

.rtn-artifact-root {
  max-width: 100%;
  overflow: hidden;
  color: var(--rtn-muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-head-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.rtn-artifact-icon-btn,
.rtn-artifact-text-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 32px;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: transparent;
  color: var(--rtn-muted);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, border-color 0.15s ease;
}

.rtn-artifact-icon-btn {
  width: 32px;
  padding: 0;
}

.rtn-artifact-text-btn {
  padding: 0 10px;
}

.rtn-artifact-icon-btn:hover,
.rtn-artifact-text-btn:hover {
  color: var(--rtn-text);
  border-color: color-mix(in srgb, var(--rtn-brand) 26%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-artifact-icon-btn.close:hover {
  color: #e5484d;
  border-color: color-mix(in srgb, #e5484d 32%, var(--rtn-border));
  background: color-mix(in srgb, #e5484d 8%, transparent);
}

.rtn-artifact-icon-btn .rtn-artifact-glyph,
.rtn-artifact-text-btn .rtn-artifact-glyph {
  width: 14px;
  height: 14px;
}

.rtn-artifact-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 0 18px 10px;
}

.rtn-artifact-tab-group {
  display: inline-flex;
  padding: 3px;
  border: 1px solid var(--rtn-border);
  border-radius: 11px;
  background: color-mix(in srgb, var(--rtn-text) 3.5%, transparent);
}

.rtn-artifact-tab {
  height: 27px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.rtn-artifact-tab:hover {
  color: var(--rtn-text);
}

.rtn-artifact-tab.active {
  background: var(--rtn-overlay);
  color: var(--rtn-text);
  font-weight: 600;
  box-shadow: 0 1px 4px color-mix(in srgb, var(--rtn-text) 12%, transparent);
}

.rtn-artifact-tab-hint {
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-body {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  border-top: 1px solid var(--rtn-border);
}

.rtn-artifact-list-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--rtn-border);
  background: color-mix(in srgb, var(--rtn-text) 1.8%, transparent);
}

.rtn-artifact-list-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px 6px;
}

.rtn-artifact-crumbs {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 1px;
  overflow: hidden;
}

.rtn-artifact-crumb {
  padding: 2px 3px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--rtn-muted);
  font: inherit;
  font-size: 10px;
  line-height: 1.4;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.14s ease, background 0.14s ease;
}

.rtn-artifact-crumb:hover {
  color: var(--rtn-text);
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.rtn-artifact-crumb.current {
  color: var(--rtn-text);
  font-weight: 560;
}

.rtn-artifact-crumb-sep {
  color: var(--rtn-muted);
  font-size: 9px;
  opacity: 0.5;
}

.rtn-artifact-count {
  flex: none;
  color: var(--rtn-muted);
  font-size: 9px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rtn-artifact-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 0 7px 8px;
  overflow-y: auto;
  scrollbar-width: thin;
}

.rtn-artifact-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 38px;
  padding: 5px 7px;
  border: 0;
  border-radius: 9px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease;
}

.rtn-artifact-row:hover {
  background: color-mix(in srgb, var(--rtn-brand) 5%, transparent);
}

.rtn-artifact-row.selected {
  background: color-mix(in srgb, var(--rtn-brand) 9%, transparent);
}

.rtn-artifact-row-glyph {
  width: 22px;
  height: 22px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: color-mix(in srgb, var(--rtn-text) 4%, transparent);
  color: var(--rtn-muted);
}

.rtn-artifact-row.is-dir .rtn-artifact-row-glyph {
  color: color-mix(in srgb, var(--rtn-brand) 76%, var(--rtn-text));
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
}

.rtn-artifact-row-icon {
  width: 13px;
  height: 13px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-artifact-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rtn-artifact-row-name {
  overflow: hidden;
  color: var(--rtn-text);
  font-size: 11.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-row-meta {
  color: var(--rtn-muted);
  font-size: 9px;
  line-height: 1.4;
}

.rtn-artifact-row-arrow {
  flex: none;
  color: var(--rtn-muted);
  font-size: 15px;
  line-height: 1;
  opacity: 0.6;
}

.rtn-artifact-foot {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--rtn-border);
  color: var(--rtn-muted);
  font-size: 9px;
  line-height: 1.4;
}

.rtn-artifact-foot code {
  overflow: hidden;
  color: var(--rtn-muted);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 9px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-preview-pane {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--rtn-overlay);
}

.rtn-artifact-preview {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.rtn-artifact-preview-head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px 8px;
  border-bottom: 1px solid var(--rtn-border);
}

.rtn-artifact-preview-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rtn-artifact-preview-copy strong {
  overflow: hidden;
  font-size: 12px;
  font-weight: 620;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-preview-copy span {
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-preview-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
}

.rtn-artifact-code {
  flex: 1;
  min-height: 0;
  margin: 0;
  padding: 12px 14px;
  overflow: auto;
  background: color-mix(in srgb, var(--rtn-text) 2.2%, transparent);
  color: var(--rtn-text);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}

.rtn-artifact-image-wrap {
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
  padding: 14px;
  overflow: auto;
  background:
    linear-gradient(45deg, color-mix(in srgb, var(--rtn-text) 3%, transparent) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--rtn-text) 3%, transparent) 75%) 0 0 / 18px 18px,
    linear-gradient(45deg, color-mix(in srgb, var(--rtn-text) 3%, transparent) 25%, transparent 25%, transparent 75%, color-mix(in srgb, var(--rtn-text) 3%, transparent) 75%) 9px 9px / 18px 18px;
}

.rtn-artifact-image {
  max-width: 100%;
  max-height: 100%;
  border-radius: 12px;
  background: #fff;
  box-shadow: 0 12px 34px color-mix(in srgb, var(--rtn-text) 18%, transparent);
}

.rtn-artifact-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 22px;
  color: var(--rtn-muted);
  text-align: center;
}

.rtn-artifact-empty.compact {
  padding: 20px 12px;
  flex: none;
}

.rtn-artifact-empty strong {
  color: var(--rtn-text);
  font-size: 12.5px;
  font-weight: 620;
}

.rtn-artifact-empty p {
  max-width: 270px;
  margin: 0;
  font-size: 10.5px;
  line-height: 1.65;
}

.rtn-artifact-big-glyph {
  display: grid;
  place-items: center;
  width: 50px;
  height: 50px;
  margin-bottom: 3px;
  border-radius: 16px;
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
  color: color-mix(in srgb, var(--rtn-brand) 78%, var(--rtn-text));
}

.rtn-artifact-big-icon {
  width: 25px;
  height: 25px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.55;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-artifact-spinner {
  width: 24px;
  height: 24px;
  margin-bottom: 4px;
  border: 2px solid color-mix(in srgb, var(--rtn-brand) 18%, transparent);
  border-top-color: var(--rtn-brand);
  border-radius: 50%;
  animation: rtn-artifact-spin 0.8s linear infinite;
}

.rtn-artifact-skeleton {
  height: 34px;
  margin: 4px 6px;
  border-radius: 9px;
  background: linear-gradient(90deg,
    color-mix(in srgb, var(--rtn-text) 3%, transparent) 25%,
    color-mix(in srgb, var(--rtn-text) 6%, transparent) 37%,
    color-mix(in srgb, var(--rtn-text) 3%, transparent) 63%);
  background-size: 400% 100%;
  animation: rtn-artifact-shimmer 1.25s ease infinite;
}

.rtn-artifact-retry {
  margin-top: 4px;
  padding: 5px 12px;
  border: 1px solid var(--rtn-border);
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-text);
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
}

.rtn-artifact-retry:hover {
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-artifact-hint {
  flex: none;
  margin: 0;
  padding: 8px 16px;
  border-top: 1px solid var(--rtn-border);
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.5;
}

@keyframes rtn-artifact-in {
  from {
    opacity: 0;
    transform: translateX(26px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@keyframes rtn-artifact-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}

@keyframes rtn-artifact-spin {
  to { transform: rotate(360deg); }
}

@keyframes rtn-artifact-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: 0 0; }
}

@media (max-width: 1180px) {
  .rtn-artifact-sidebar {
    width: clamp(400px, 44vw, 620px);
  }
  .rtn-artifact-body {
    grid-template-columns: 210px minmax(0, 1fr);
  }
}

/* Narrow screens: the preview sidebar floats over the conversation instead of
   squeezing it, mirroring the old drawer while keeping the close button. */
@media (max-width: 1180px) {
  .rtn-artifact-backdrop {
    display: block;
  }
  .rtn-artifact-sidebar {
    position: fixed;
    z-index: 111;
    top: var(--dsh-frame-top-clearance, 0px);
    right: 0;
    bottom: 0;
    width: min(760px, 96vw);
    height: auto;
    box-shadow: -24px 0 70px color-mix(in srgb, var(--rtn-text) 20%, transparent);
  }
  .rtn-artifact-root {
    max-width: 52vw;
  }
}

@media (max-width: 700px) {
  .rtn-artifact-sidebar {
    width: 100vw;
  }
  .rtn-artifact-head {
    padding: 12px 14px 8px;
  }
  .rtn-artifact-tabs {
    padding: 0 14px 9px;
  }
  .rtn-artifact-tab-hint {
    display: none;
  }
  .rtn-artifact-body {
    grid-template-columns: 1fr;
    grid-template-rows: minmax(170px, 40%) minmax(0, 1fr);
  }
  .rtn-artifact-list-pane {
    border-right: 0;
    border-bottom: 1px solid var(--rtn-border);
  }
  .rtn-artifact-root {
    max-width: calc(100vw - 170px);
  }
  .rtn-top-actions {
    right: 10px;
  }
}

/* Failed rounds: deterministic lead-voice abort report; no raw tool markup. */
.project-aborted-card {
  overflow: hidden;
  border: 1px solid color-mix(in srgb, #d97706 34%, var(--border));
  border-radius: 14px;
  background: color-mix(in srgb, #d97706 4%, var(--panel));
  box-shadow: 0 10px 30px color-mix(in srgb, #d97706 8%, transparent);
}

.rtn-abort-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 13px 15px 11px;
  border-bottom: 1px solid color-mix(in srgb, #d97706 18%, var(--border));
  background: color-mix(in srgb, #d97706 6%, transparent);
}

.rtn-abort-glyph {
  display: inline-grid;
  place-items: center;
  width: 25px;
  height: 25px;
  flex: none;
  border-radius: 8px;
  background: #d97706;
  color: #fff;
  font-size: 14px;
  font-weight: 800;
  line-height: 1;
  box-shadow: 0 2px 8px color-mix(in srgb, #d97706 30%, transparent);
}

.rtn-abort-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.rtn-abort-copy strong {
  color: color-mix(in srgb, #b45309 72%, var(--text));
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.rtn-abort-copy span {
  color: var(--muted);
  font-size: 10px;
  line-height: 1.4;
}

.rtn-abort-body {
  padding: 13px 16px 8px;
  color: var(--text);
  font-size: 12px;
  line-height: 1.7;
}

.rtn-abort-body .rtn-md ul {
  margin: 6px 0 8px;
  padding-left: 18px;
}

.rtn-abort-body .rtn-md li {
  margin: 3px 0;
}

.rtn-abort-body .rtn-md p {
  margin: 0 0 8px;
}

.rtn-abort-body .rtn-md p:last-child {
  margin-bottom: 0;
}

.rtn-abort-body .rtn-md strong {
  color: color-mix(in srgb, #b45309 70%, var(--text));
}

.project-aborted-card .project-answer-meta {
  padding: 0 16px 12px;
}

.rtn-raw-tool-warning {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, #d97706 34%, var(--border));
  border-radius: 10px;
  background: color-mix(in srgb, #d97706 6%, var(--panel));
  color: var(--text);
  font-size: 11px;
  line-height: 1.55;
}

.rtn-raw-tool-warning strong {
  color: color-mix(in srgb, #b45309 72%, var(--text));
  font-size: 11.5px;
}

.rtn-raw-tool-warning p {
  margin: 0;
  color: var(--muted);
  font-size: 10.5px;
}

/* ======================================================================
   Task-7: stop control, round end time, clickable links, docked preview
   ====================================================================== */

/* ---------------------------------------------------------- stop controls */
.rtn-stop-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 32px;
  padding: 0 11px;
  border: 1px solid color-mix(in srgb, var(--rtn-error) 34%, var(--rtn-border));
  border-radius: 999px;
  background: var(--rtn-layer);
  color: color-mix(in srgb, var(--rtn-error) 86%, var(--rtn-text));
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  box-shadow: 0 3px 12px color-mix(in srgb, var(--rtn-text) 7%, transparent);
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}

.rtn-stop-btn:hover {
  border-color: color-mix(in srgb, var(--rtn-error) 55%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-error) 7%, var(--rtn-layer));
}

.rtn-stop-btn.stopping {
  opacity: 0.72;
  cursor: default;
}

.rtn-stop-btn-icon {
  width: 11px;
  height: 11px;
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .send-btn.stop {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-color: transparent;
  background: var(--rtn-error);
  color: #fff;
  box-shadow: 0 4px 12px color-mix(in srgb, var(--rtn-error) 30%, transparent);
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .send-btn.stop:hover:not([aria-disabled="true"]) {
  filter: brightness(1.06);
}

.rtn-legacy-ui .rtn-composer-harness .rtn-composer-tools .send-btn.stop.stopping {
  opacity: 0.7;
}

.send-stop-icon {
  width: 12px;
  height: 12px;
}

.rtn-status-busy {
  color: color-mix(in srgb, var(--rtn-brand) 80%, var(--rtn-text));
  font-weight: 560;
}

.rtn-status-busy.stopping {
  color: color-mix(in srgb, var(--rtn-error) 82%, var(--rtn-text));
}

/* --------------------------------------------------- round end timestamps */
.rtn-round-time {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.rtn-round-time.stopped {
  color: color-mix(in srgb, var(--rtn-warn) 84%, var(--rtn-text));
}

.rtn-round-time.aborted {
  color: color-mix(in srgb, #d97706 82%, var(--rtn-text));
}

.rtn-stopped-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--rtn-warn) 38%, var(--rtn-border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--rtn-warn) 10%, transparent);
  color: color-mix(in srgb, var(--rtn-warn) 84%, var(--rtn-text));
  font-size: 9.5px;
  line-height: 1.55;
  white-space: nowrap;
}

.rtn-stopped-body {
  color: var(--rtn-muted);
}

.project-stopped-card {
  border-color: color-mix(in srgb, var(--rtn-brand) 30%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 4%, var(--rtn-layer));
  box-shadow: 0 10px 30px color-mix(in srgb, var(--rtn-brand) 8%, transparent);
}

.project-stopped-card .rtn-abort-head {
  border-bottom-color: color-mix(in srgb, var(--rtn-brand) 18%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 6%, transparent);
}

.project-stopped-card .rtn-abort-glyph {
  background: var(--rtn-brand);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--rtn-brand) 30%, transparent);
  font-size: 11px;
}

.project-stopped-card .rtn-abort-copy strong {
  color: color-mix(in srgb, var(--rtn-brand) 76%, var(--rtn-text));
}

.rtn-abort-failed-members {
  margin: 0 16px 8px;
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.5;
}

/* ------------------------------------------------------- clickable anchors */
.rtn-link {
  color: color-mix(in srgb, var(--rtn-brand) 86%, var(--rtn-text));
  text-decoration: underline;
  text-decoration-color: color-mix(in srgb, var(--rtn-brand) 42%, transparent);
  text-underline-offset: 2px;
  overflow-wrap: anywhere;
  cursor: pointer;
  transition: color 0.14s ease, text-decoration-color 0.14s ease;
}

.rtn-link:hover {
  color: var(--rtn-brand);
  text-decoration-color: currentColor;
}

.rtn-link.rtn-link-code {
  text-decoration: none;
}

.rtn-link.rtn-link-code code {
  color: inherit;
  background: color-mix(in srgb, var(--rtn-brand) 8%, var(--rtn-layer-2));
  border-bottom: 1px dashed color-mix(in srgb, var(--rtn-brand) 48%, transparent);
  border-radius: 4px 4px 2px 2px;
}

.rtn-link.rtn-link-code:hover code {
  background: color-mix(in srgb, var(--rtn-brand) 15%, var(--rtn-layer-2));
}

/* ------------------------------------------- project retry/reassign events */
.rtn-thinking-tag.reassign {
  border-color: color-mix(in srgb, var(--rtn-warn) 40%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-warn) 10%, transparent);
  color: color-mix(in srgb, var(--rtn-warn) 84%, var(--rtn-text));
}

.rtn-thinking-tag.reassign.takeover {
  border-color: color-mix(in srgb, var(--rtn-brand) 40%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 9%, transparent);
  color: color-mix(in srgb, var(--rtn-brand) 84%, var(--rtn-text));
}

.rtn-thinking-tag.retry {
  border-color: color-mix(in srgb, var(--rtn-error) 34%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-error) 8%, transparent);
  color: color-mix(in srgb, var(--rtn-error) 82%, var(--rtn-text));
}

.rtn-thinking-reassign,
.rtn-thinking-retry,
.rtn-thinking-member-failure {
  margin: 5px 0 2px;
  padding: 6px 9px;
  border: 1px dashed var(--rtn-border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--rtn-text) 2.2%, transparent);
  color: var(--rtn-muted);
  font-size: 10.5px;
  line-height: 1.55;
}

.rtn-thinking-reassign > span:first-child,
.rtn-thinking-retry > span:first-child,
.rtn-thinking-member-failure > span:first-child {
  display: inline-block;
  margin-right: 5px;
  color: var(--rtn-text);
  font-weight: 620;
}

.rtn-thinking-reassign > div:not(.rtn-thinking-failed-members),
.rtn-thinking-retry > div,
.rtn-thinking-member-failure > div {
  display: inline;
  overflow-wrap: anywhere;
}

.rtn-thinking-reassign {
  border-color: color-mix(in srgb, var(--rtn-warn) 30%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-warn) 5%, transparent);
}

.rtn-thinking-retry {
  border-color: color-mix(in srgb, var(--rtn-error) 26%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-error) 4%, transparent);
}

.rtn-thinking-member-failure {
  border-color: color-mix(in srgb, var(--rtn-error) 22%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-error) 3%, transparent);
}

.rtn-thinking-failed-members {
  display: block;
  margin-top: 3px;
  color: color-mix(in srgb, var(--rtn-error) 76%, var(--rtn-text));
  font-size: 10px;
}

.rtn-thinking-failures {
  margin-top: 8px;
  padding: 8px 9px;
  border: 1px solid color-mix(in srgb, var(--rtn-error) 22%, var(--rtn-border));
  border-radius: 10px;
  background: color-mix(in srgb, var(--rtn-error) 4%, transparent);
}

.rtn-thinking-failures-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 3px;
  color: var(--rtn-text);
  font-size: 10.5px;
  font-weight: 620;
}

.rtn-thinking-failures-count {
  color: var(--rtn-muted);
  font-size: 9px;
  font-weight: 500;
}

.rtn-thinking-failure-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 3px 8px;
  padding: 4px 0;
  border-top: 1px dashed color-mix(in srgb, var(--rtn-error) 18%, var(--rtn-border));
  color: var(--rtn-muted);
  font-size: 10px;
  line-height: 1.5;
}

.rtn-thinking-failure-row:first-of-type {
  border-top: 0;
}

.rtn-thinking-failure-row strong {
  color: var(--rtn-text);
  font-size: 10.5px;
  font-weight: 600;
}

.rtn-thinking-failure-row span {
  overflow-wrap: anywhere;
}

.rtn-thinking-failure-row small {
  color: var(--rtn-muted);
  font-size: 9.5px;
}

/* ------------------------------------------------ docked preview sidebar UI */
.rtn-artifact-address {
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 18px 10px;
}

.rtn-artifact-address-box {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  padding: 0 4px 0 10px;
  border: 1px solid var(--rtn-border);
  border-radius: 10px;
  background: var(--rtn-layer-2);
  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;
}

.rtn-artifact-address-box:focus-within {
  border-color: color-mix(in srgb, var(--rtn-brand) 55%, var(--rtn-border));
  background: var(--rtn-overlay);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rtn-brand) 10%, transparent);
}

.rtn-artifact-address-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--rtn-text);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 10.5px;
  line-height: 1.4;
}

.rtn-artifact-address-input::placeholder {
  color: var(--rtn-muted);
  font-family: inherit;
  font-size: 10px;
}

.rtn-artifact-address-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}

.rtn-artifact-address .rtn-artifact-icon-btn {
  width: 30px;
  height: 30px;
  border-radius: 9px;
}

.rtn-artifact-icon-btn.copied {
  color: var(--rtn-success);
  border-color: color-mix(in srgb, var(--rtn-success) 36%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-success) 8%, transparent);
  font-size: 13px;
  font-weight: 700;
}

.rtn-artifact-links {
  flex: none;
  display: flex;
  flex-direction: column;
  border-bottom: 1px solid var(--rtn-border);
  background: color-mix(in srgb, var(--rtn-brand) 3%, transparent);
}

.rtn-artifact-links-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 8px 12px 6px;
  border: 0;
  background: transparent;
  color: var(--rtn-text);
  font: inherit;
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}

.rtn-artifact-links-title {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-weight: 620;
}

.rtn-artifact-links-icon {
  width: 12px;
  height: 12px;
  color: color-mix(in srgb, var(--rtn-brand) 82%, var(--rtn-text));
}

.rtn-artifact-links-count {
  color: var(--rtn-muted);
  font-size: 9px;
  font-variant-numeric: tabular-nums;
}

.rtn-artifact-links-caret {
  margin-left: auto;
  color: var(--rtn-muted);
  font-size: 9px;
}

.rtn-artifact-links-body {
  padding: 0 6px 6px;
}

.rtn-artifact-links-list {
  max-height: 164px;
  overflow-y: auto;
  scrollbar-width: thin;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rtn-artifact-link {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.14s ease;
}

.rtn-artifact-link:hover {
  background: color-mix(in srgb, var(--rtn-brand) 7%, transparent);
}

.rtn-artifact-link-glyph {
  flex: none;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--rtn-text) 4%, transparent);
  color: var(--rtn-muted);
}

.rtn-artifact-link.is-url .rtn-artifact-link-glyph {
  color: color-mix(in srgb, var(--rtn-brand) 82%, var(--rtn-text));
  background: color-mix(in srgb, var(--rtn-brand) 9%, transparent);
}

.rtn-artifact-link.is-invalid .rtn-artifact-link-glyph {
  color: color-mix(in srgb, var(--rtn-error) 82%, var(--rtn-text));
  background: color-mix(in srgb, var(--rtn-error) 8%, transparent);
}

.rtn-artifact-link-icon {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.rtn-artifact-link-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.rtn-artifact-link-name {
  overflow: hidden;
  color: var(--rtn-text);
  font-size: 10.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-link-meta {
  overflow: hidden;
  color: var(--rtn-muted);
  font-size: 8.5px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-artifact-link-arrow {
  flex: none;
  color: var(--rtn-muted);
  font-size: 11px;
  opacity: 0.55;
}

.rtn-artifact-links-empty,
.rtn-artifact-links-more {
  padding: 4px 7px 5px;
  color: var(--rtn-muted);
  font-size: 9px;
  line-height: 1.5;
}

.rtn-artifact-temp-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-top: 4px;
  padding: 6px 8px;
  border: 1px dashed var(--rtn-border);
  border-radius: 8px;
  background: transparent;
  color: var(--rtn-muted);
  font: inherit;
  font-size: 9.5px;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease;
}

.rtn-artifact-temp-toggle:hover {
  color: var(--rtn-text);
  border-color: color-mix(in srgb, var(--rtn-brand) 26%, var(--rtn-border));
}

.rtn-artifact-temp-count {
  font-size: 8.5px;
  opacity: 0.8;
}

.rtn-artifact-temp-caret {
  margin-left: auto;
  font-size: 9px;
}

.rtn-artifact-frame-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
}

.rtn-artifact-frame {
  flex: 1;
  display: block;
  width: 100%;
  height: 100%;
  min-height: 0;
  border: 0;
  background: #fff;
}

.rtn-artifact-preview-url {
  background: var(--rtn-overlay);
}

.rtn-artifact-url-notice {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 12px;
  border-bottom: 1px solid var(--rtn-border);
  background: color-mix(in srgb, var(--rtn-brand) 5%, var(--rtn-layer-2));
  color: var(--rtn-muted);
  font-size: 9.5px;
  line-height: 1.5;
}

.rtn-artifact-url-open {
  flex: none;
  padding: 3px 9px;
  border: 1px solid color-mix(in srgb, var(--rtn-brand) 35%, var(--rtn-border));
  border-radius: 999px;
  background: var(--rtn-overlay);
  color: color-mix(in srgb, var(--rtn-brand) 84%, var(--rtn-text));
  font: inherit;
  font-size: 9.5px;
  white-space: nowrap;
  cursor: pointer;
}

.rtn-artifact-url-open:hover {
  background: color-mix(in srgb, var(--rtn-brand) 10%, var(--rtn-overlay));
}

.rtn-artifact-empty-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 7px;
  margin-top: 6px;
}

.rtn-artifact-empty-actions .rtn-artifact-text-btn {
  text-decoration: none;
}

.rtn-artifact-text-btn.primary {
  border-color: color-mix(in srgb, var(--rtn-brand) 40%, var(--rtn-border));
  background: color-mix(in srgb, var(--rtn-brand) 9%, var(--rtn-overlay));
  color: color-mix(in srgb, var(--rtn-brand) 84%, var(--rtn-text));
}

.rtn-artifact-empty.compact.error .rtn-artifact-big-glyph {
  background: color-mix(in srgb, var(--rtn-error) 8%, transparent);
  color: color-mix(in srgb, var(--rtn-error) 84%, var(--rtn-text));
}

.rtn-artifact-sidebar .rtn-artifact-preview-head {
  background: var(--rtn-overlay);
}

@media (max-width: 1180px) {
  .rtn-artifact-address {
    padding: 0 14px 9px;
  }
  .rtn-artifact-head {
    padding: 12px 14px 8px;
  }
  .rtn-artifact-tabs {
    padding: 0 14px 9px;
  }
}

@media (max-width: 700px) {
  .rtn-artifact-address {
    flex-wrap: wrap;
  }
  .rtn-artifact-address-box {
    flex: 1 1 100%;
  }
  .rtn-artifact-address-actions {
    margin-left: auto;
  }
  .rtn-artifact-url-notice {
    flex-direction: column;
    align-items: flex-start;
    gap: 5px;
  }
  .rtn-stop-btn span {
    display: none;
  }
  .rtn-top-actions {
    gap: 6px;
  }
  .rtn-round-meta {
    flex-wrap: wrap;
    row-gap: 2px;
  }
}

/* The legacy .card rule uses a 280px flex-basis for horizontal card rows.
   A debate host card is a direct child of the column .round; left as-is,
   that basis becomes a 280px tall blank box before the host has written a word. */
.rtn-chat-inner .round > .card.host-summary {
  flex: 0 0 auto;
  min-height: 0;
}

.rtn-host-pending {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  align-self: flex-start;
  padding: 4px 2px;
  color: var(--rtn-muted);
  font-size: 12px;
}

.rtn-host-pending .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--rtn-brand);
  animation: rtn-dot-pulse 1.15s ease-in-out infinite;
}

/* Drag-and-drop overlay: files/images dropped anywhere inside the native panel. */
.rtn-drop-overlay {
  position: absolute;
  inset: 0;
  z-index: 450;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: color-mix(in srgb, var(--rtn-bg) 68%, transparent);
  backdrop-filter: blur(2px);
  pointer-events: none;
  animation: rtn-artifact-fade 0.14s ease both;
}

.rtn-drop-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: 360px;
  padding: 22px 30px;
  border: 1.5px dashed color-mix(in srgb, var(--rtn-brand) 58%, var(--rtn-border));
  border-radius: 18px;
  background: var(--rtn-layer);
  box-shadow: 0 18px 48px -24px color-mix(in srgb, var(--rtn-text) 42%, transparent);
  color: var(--rtn-text);
  text-align: center;
}

.rtn-drop-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--rtn-brand) 11%, transparent);
  color: var(--rtn-brand);
  font-size: 24px;
  font-weight: 300;
  line-height: 1;
}

.rtn-drop-card strong {
  font-size: 14px;
  font-weight: 650;
}

.rtn-drop-card span {
  color: var(--rtn-muted);
  font-size: 12px;
  line-height: 1.6;
}

/* Composer image attachments: a real thumbnail, click-to-zoom, close on the corner. */
.rtn-app .attachments {
  align-items: flex-start;
  gap: 10px 12px;
  padding: 2px 2px 4px;
}

.rtn-app .attachments .attachment-image {
  position: relative;
  flex: none;
  width: 92px;
  height: 70px;
  max-width: none;
  padding: 0;
  border: 0;
  border-radius: 13px;
  background: transparent;
  overflow: visible;
}

.rtn-app .attachment-image-open {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 1px solid color-mix(in srgb, var(--rtn-border-strong) 70%, transparent);
  border-radius: 13px;
  background: var(--rtn-layer-2);
  cursor: zoom-in;
  overflow: hidden;
  box-shadow: 0 1px 2px color-mix(in srgb, var(--rtn-text) 9%, transparent);
}

.rtn-app .attachment-image-open:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--rtn-brand) 65%, transparent);
  outline-offset: 2px;
}

.rtn-app .attachment-image .attachment-thumb {
  display: block;
  width: 100%;
  height: 100%;
  max-width: none;
  border-radius: 12px;
  object-fit: cover;
}

.rtn-app .attachment-image .attachment-image-close {
  position: absolute;
  top: 4px;
  right: 4px;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1.5px solid var(--rtn-layer);
  border-radius: 50%;
  background: #1f2329;
  color: #fff;
  font-size: 14px;
  line-height: 1;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.22);
  opacity: 0;
  pointer-events: none;
  transform: scale(0.88);
  transition: opacity 0.14s ease, transform 0.14s ease, background 0.14s ease;
}

.rtn-app .attachment-image:hover .attachment-image-close,
.rtn-app .attachment-image:focus-within .attachment-image-close {
  opacity: 1;
  pointer-events: auto;
  transform: scale(1);
}

.rtn-app .attachment-image .attachment-image-close:hover {
  background: var(--rtn-error);
  color: #fff;
}

@media (hover: none) {
  .rtn-app .attachment-image .attachment-image-close {
    opacity: 1;
    pointer-events: auto;
    transform: none;
  }
}

.rtn-image-lightbox {
  position: fixed;
  inset: 0;
  z-index: 1600;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 42px;
  background: rgba(15, 17, 21, 0.74);
  backdrop-filter: blur(4px);
  cursor: zoom-out;
}

.rtn-image-lightbox-img {
  display: block;
  max-width: min(94vw, 1400px);
  max-height: 86vh;
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 28px 80px rgba(0, 0, 0, 0.42);
  cursor: default;
}

.rtn-image-lightbox-close {
  position: absolute;
  top: 18px;
  right: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.24);
  border-radius: 50%;
  background: rgba(22, 24, 29, 0.78);
  color: #fff;
  font-size: 25px;
  line-height: 1;
  cursor: pointer;
}

.rtn-image-lightbox-close:hover {
  background: var(--rtn-error);
  border-color: transparent;
}

.rtn-image-lightbox-name {
  position: absolute;
  left: 50%;
  bottom: 18px;
  transform: translateX(-50%);
  max-width: min(78vw, 760px);
  padding: 5px 12px;
  border-radius: 999px;
  background: rgba(22, 24, 29, 0.7);
  color: rgba(255, 255, 255, 0.92);
  font-size: 12px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Deliverable cards shown under a final answer (click opens the preview sidebar). */
.rtn-app .rtn-deliverables {
  width: 100%;
  max-width: 860px;
  margin: 12px auto 0;
  padding: 12px 14px 14px;
  border: 1px solid color-mix(in srgb, var(--rtn-border) 80%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--rtn-layer) 80%, var(--rtn-bg));
}

/* Do not force the final answer card to the legacy 280px flex basis; the
   deliverable cards should sit directly under the answer text. */
.rtn-chat-inner .round > .card.project-final {
  flex: 0 0 auto;
}

.rtn-deliverables-head {
  margin-bottom: 9px;
  color: var(--rtn-muted);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.08em;
}

.rtn-deliverables-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 8px;
}

.rtn-file-card {
  display: flex;
  align-items: stretch;
  min-width: 0;
  border: 1px solid color-mix(in srgb, var(--rtn-border) 82%, transparent);
  border-radius: 11px;
  background: var(--rtn-layer);
  overflow: hidden;
  transition: border-color 0.15s ease, box-shadow 0.15s ease, transform 0.15s ease;
}

.rtn-file-card:hover {
  border-color: color-mix(in srgb, var(--rtn-brand) 38%, var(--rtn-border));
  box-shadow: 0 6px 18px -12px color-mix(in srgb, var(--rtn-text) 45%, transparent);
  transform: translateY(-1px);
}

.rtn-file-card-main {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  flex: 1;
  padding: 9px 10px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.rtn-file-card-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--rtn-brand) 10%, transparent);
  color: var(--rtn-brand);
}

.rtn-file-card-glyph {
  width: 18px;
  height: 18px;
}

.rtn-file-card-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.rtn-file-card-text strong {
  overflow: hidden;
  color: var(--rtn-text);
  font-size: 12px;
  font-weight: 650;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.rtn-file-card-text small {
  color: var(--rtn-muted);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.rtn-file-card-reveal {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 36px;
  padding: 0;
  border: 0;
  border-left: 1px solid color-mix(in srgb, var(--rtn-border) 70%, transparent);
  background: transparent;
  color: var(--rtn-muted);
  cursor: pointer;
  transition: color 0.14s ease, background 0.14s ease;
}

.rtn-file-card-reveal:hover {
  background: color-mix(in srgb, var(--rtn-brand) 8%, transparent);
  color: var(--rtn-brand);
}

.rtn-file-card-reveal .rtn-artifact-glyph {
  width: 16px;
  height: 16px;
}

/* Session history rail: fixed-pitch marks like the native Harness turn rail.
   One mark per round; hover previews prompt + response; click jumps to the turn. */
.rtn-main {
  position: relative;
}

.rtn-main.rtn-has-history .rtn-chat {
  padding-left: 58px;
}

.rtn-history-rail {
  position: absolute;
  top: 50%;
  left: 12px;
  z-index: 12;
  width: 28px;
  max-height: min(420px, calc(100% - 200px));
  transform: translateY(-50%);
  pointer-events: auto;
}

.rtn-history-scroller {
  position: relative;
  max-height: inherit;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  padding: 6px 0;
}

.rtn-history-scroller::-webkit-scrollbar {
  display: none;
}

.rtn-history-item {
  position: relative;
  display: block;
  width: 28px;
  height: 10px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  cursor: pointer;
  pointer-events: auto;
}

.rtn-history-item:focus-visible {
  outline: none;
}

.rtn-history-item:focus-visible::after {
  position: absolute;
  inset: 0 auto 0 0;
  width: 20px;
  border-radius: 8px;
  outline: 1px solid var(--rtn-brand);
  outline-offset: -1px;
  content: '';
}

.rtn-history-bar {
  position: absolute;
  top: 50%;
  left: 0;
  display: block;
  width: 20px;
  height: 2px;
  border-radius: 2px;
  background: var(--rtn-border-strong);
  transform: translateY(-50%) scaleX(0.6);
  transform-origin: left center;
  transition: transform 0.14s ease, background-color 0.14s ease;
}

.rtn-history-item:hover .rtn-history-bar,
.rtn-history-item:focus-visible .rtn-history-bar {
  background: var(--rtn-muted);
  transform: translateY(-50%) scaleX(0.9);
}

.rtn-history-item.active .rtn-history-bar {
  background: var(--rtn-text);
  transform: translateY(-50%) scaleX(1);
}

.rtn-history-pop {
  position: absolute;
  top: clamp(0px, calc(var(--history-preview-top, 50%) - 50px), calc(100% - 100px));
  left: calc(100% + 10px);
  box-sizing: border-box;
  width: 300px;
  max-height: 100px;
  overflow: hidden;
  padding: 10px 12px;
  border: 0;
  border-radius: 12px;
  background: var(--rtn-layer);
  box-shadow: 0 16px 42px -18px color-mix(in srgb, var(--rtn-text) 48%, transparent);
  pointer-events: none;
  animation: rtn-history-preview-in 0.12s ease-out;
  transition: top 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
}

.rtn-history-q,
.rtn-history-a {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
}

.rtn-history-q {
  color: var(--rtn-text);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
  -webkit-line-clamp: 1;
}

.rtn-history-a {
  margin-top: 4px;
  color: var(--rtn-muted);
  font-size: 11.5px;
  line-height: 1.45;
  -webkit-line-clamp: 3;
}

@keyframes rtn-history-preview-in {
  from {
    opacity: 0;
    transform: translateX(-4px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@media (max-width: 1024px) {
  .rtn-history-rail {
    display: none;
  }

  .rtn-main.rtn-has-history .rtn-chat {
    padding-left: 20px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .rtn-history-bar,
  .rtn-history-pop {
    transition: none;
    animation: none;
  }
}
`
