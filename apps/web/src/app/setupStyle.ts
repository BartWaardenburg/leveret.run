/**
 * The stylesheet of the setup pages: the settings, the sign-in steps, the
 * pairing of the Watch, the FIT import, and the banners of the empty and
 * failed states. Each value comes from the Paper design file: "Settings
 * Depth", "Account, Privacy, Data Export", "Onboarding: Sign In, Auto-Sync
 * & Watch Setup" and "Empty, First-Run & Offline States". The rules read
 * the custom properties of `@leveret/tokens` and add to `reedRhythmStyle`.
 * Every class starts with `rr-set-`, `rr-onb-` or `rr-banner`.
 */

import { CONTROL_EDGE } from "@leveret/tokens/tokens";

/** The dark ochre text of a shoe near its limit, from the shoe catalog of the Paper design. */
const OCHRE_TEXT = "#7A5A1E";

/** The ring of a quiet button of the Paper settings design. */
const QUIET_RING = "0 1px 2px #1F1D1A1A, 0 0 0 1px #1F1D1A1F";

/** The focus ring of a field: the control edge in olive. */
const FOCUS_RING = "0 0 0 2px var(--color-olive), 0 1px 2px #1F1D1A1A";

/** The rules of the settings page. */
const settingsRules = `
.rr-set-page { padding-top: 28px; gap: 20px; }
.rr-set-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 8px 16px; margin-bottom: -4px; }
.rr-set-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 14px; }
.rr-set-h1 { margin: 0; font-size: 30px; line-height: 34px; letter-spacing: -0.02em; }
.rr-set-sub { color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 16px; }
.rr-set-status { display: flex; align-items: center; gap: 8px; margin: 0; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-status > span { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--color-olive); box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-olive) 18%, transparent); }
.rr-set-tabs { display: flex; gap: 24px; margin: -5px -5px 0; padding: 5px 5px 0; background: linear-gradient(var(--color-border) 0 0) 0 100% / 100% 1px no-repeat content-box content-box; overflow-x: auto; scrollbar-width: none; }
.rr-set-tabs::-webkit-scrollbar { display: none; }
.rr-set-tabs button { flex: none; margin: 0; padding: 0 0 10px; border: 0; border-bottom: 2px solid transparent; border-radius: 0; background: transparent; color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 16px; white-space: nowrap; }
.rr-set-tabs button:hover { color: var(--color-ink); }
.rr-set-tabs button[aria-selected="true"] { border-bottom-color: var(--color-ink); color: var(--color-ink); font-weight: 600; }
.rr-set-tabs button:focus-visible { margin: -5px -5px 0; padding: 5px 5px 10px; outline-offset: -2px !important; }

.rr-set-cols { display: grid; grid-template-columns: 404px minmax(0, 1fr) 392px; align-items: start; gap: 16px; }
.rr-set-cols:not([data-tab="general"]) { grid-template-columns: minmax(0, 1fr); }
.rr-set-cols[data-tab="zones"], .rr-set-cols[data-tab="shoes"], .rr-set-cols[data-tab="sync"] { max-width: 640px; }
.rr-set-cols > .rr-set-part { display: grid; gap: 16px; min-width: 0; }
.rr-set-cols > .rr-set-part[hidden] { display: none; }
.rr-set-stack { display: grid; gap: 16px; align-content: start; min-width: 0; }
.rr-set-account { display: grid; grid-template-columns: 404px minmax(0, 1fr); align-items: start; gap: 16px; }

.rr-set-card { display: flex; flex-direction: column; min-width: 0; padding: 18px 20px; border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: var(--shadow-card); }
.rr-set-card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; padding-bottom: 10px; }
.rr-set-title { margin: 0; color: var(--color-ink); font-family: var(--font-sans); font-size: 16px; font-weight: 600; line-height: 20px; }
.rr-set-flush { margin: 10px 0 0; }
.rr-set-empty { margin: 0; padding: 9px 0; border-top: 1px solid var(--color-hairline); color: var(--color-muted); font-size: 12px; font-weight: 500; }
.rr-set-notice { margin: 10px 0 0; color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 18px; }
.rr-set-notice:empty { position: absolute; margin: 0; }
.rr-set-fields .rr-set-notice { margin: 0; }
.rr-set-card-note { margin: 10px 0 0; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; text-align: center; }

.rr-set-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 9px 0; border-top: 1px solid var(--color-hairline); }
.rr-set-row-text { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.rr-set-row-name { color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-set-row-detail { margin: 0; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }

.rr-set-row-detail span + span, .rr-set-shoes-foot span + span { margin-left: 14px; }
.rr-set-seg { display: flex; flex: none; padding: 2px; border-radius: 7px; background: var(--color-well); }
.rr-set-seg[data-width="row"] { width: 200px; }
.rr-set-seg button { flex: 1 1 0; min-width: max-content; padding: 4px 10px; border: 0; border-radius: 5px; background: transparent; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; white-space: nowrap; font-variant-numeric: var(--font-numeric); }
.rr-set-seg[data-width="fit"] button { flex: none; }
.rr-set-seg button:hover:not(:disabled) { color: var(--color-ink); }
.rr-set-seg button[aria-pressed="true"] { background: var(--color-surface); color: var(--color-ink); font-weight: 600; box-shadow: 0 1px 2px #1F1D1A1A; }

.rr-set-switch { position: relative; flex: none; width: 36px; height: 22px; margin: 0; border-radius: 11px; background: var(--color-well); box-shadow: inset 0 0 0 1px ${CONTROL_EDGE}; appearance: none; cursor: pointer; transition: background-color 120ms ease; }
.rr-set-switch::after { content: ""; position: absolute; left: 2px; top: 2px; width: 18px; height: 18px; border-radius: 9px; background: #FFFFFF; box-shadow: var(--shadow-knob); transition: transform 120ms ease; }
.rr-set-switch:checked { background: var(--color-olive); box-shadow: none; }
.rr-set-switch:checked::after { transform: translateX(14px); }

.rr-set-preview { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; margin-top: 6px; padding: 10px 12px; border-radius: var(--radius-md); background: var(--color-paper); box-shadow: 0 0 0 1px var(--color-line); color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-preview b { color: var(--color-ink); font-weight: 600; }

.rr-set-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 14px; border: 0; border-radius: var(--radius-md); background: var(--color-surface); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; white-space: nowrap; text-decoration: none; box-shadow: ${QUIET_RING}; transition: background-color 120ms ease; }
.rr-set-btn:hover:not(:disabled) { background: #F7F5F0; text-decoration: none; }
.rr-set-btn-sm { height: 30px; padding: 0 12px; font-size: 12px; }
.rr-set-btn-solid { background: var(--color-deep-olive); color: var(--color-paper); font-weight: 600; box-shadow: none; }
.rr-set-btn-solid:hover:not(:disabled) { background: var(--color-olive); }
.rr-set-btn-danger { background: var(--color-deep-heather); color: #FFFFFF; font-weight: 600; box-shadow: none; }
.rr-set-btn-danger:hover:not(:disabled) { background: #6B3A60; }
.rr-set-btn-wide { width: 100%; height: 36px; }
.rr-set-textbtn { display: inline-flex; align-items: center; gap: 4px; min-height: 24px; padding: 0; border: 0; background: transparent; color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 16px; }
.rr-set-textbtn:hover { text-decoration: underline; text-underline-offset: 3px; }
.rr-set-textbtn-olive { color: var(--color-deep-olive); }
.rr-set-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.rr-set-actions-end { display: flex; flex-wrap: wrap; gap: 8px; }
.rr-set-actions-rule { padding-top: 14px; border-top: 1px solid var(--color-hairline); }

.rr-set-retry { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }

.rr-set-cp { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; margin-top: 8px; }
.rr-set-cp-readout { display: flex; flex-direction: column; gap: 4px; }
.rr-set-cp-label { color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-set-cp-value { display: flex; flex-wrap: wrap; align-items: baseline; gap: 5px; color: var(--color-muted); font-size: 15px; font-weight: 500; line-height: 18px; font-variant-numeric: var(--font-numeric); }
.rr-set-cp-source { margin-left: 6px; color: var(--color-ink); }
.rr-set-cp-value b { color: var(--color-ink); font-size: 36px; font-weight: 600; letter-spacing: -0.02em; line-height: 38px; }
.rr-set-cp-controls { display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
.rr-set-manual { display: flex; align-items: flex-end; gap: 8px; }
.rr-set-manual .rr-set-well { width: 104px; }

.rr-set-zones { display: flex; flex-direction: column; gap: 14px; margin: 18px 0 0; }
.rr-set-zone-table { width: 100%; border-collapse: collapse; font-variant-numeric: var(--font-numeric); }
.rr-set-zone-table :where(thead) th { padding: 0 10px 8px 0; color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 16px; text-align: left; white-space: nowrap; }
.rr-set-zone-table td, .rr-set-zone-table :where(tbody) th { padding: 8px 10px 8px 0; border-top: 1px solid var(--color-hairline); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; text-align: left; white-space: nowrap; vertical-align: middle; }
.rr-set-zone-table th:first-child, .rr-set-zone-table td:first-child { width: 50px; }
.rr-set-zone-table th:nth-child(3), .rr-set-zone-table td:nth-child(3) { width: 132px; }
.rr-set-zone-table .rr-set-num { width: 56px; }
.rr-set-zone-table th:last-child, .rr-set-zone-table td:last-child { padding-right: 0; }
.rr-set-zone-table .rr-set-num { text-align: right; }
.rr-set-zone-table .rr-set-strong { font-weight: 600; }
.rr-set-zone-id { display: inline-flex; align-items: center; gap: 7px; vertical-align: top; font-weight: 600; }
.rr-set-zone-bar { width: 3px; height: 16px; flex: none; border-radius: 2px; }
.rr-set-zone-range { display: inline-flex; align-items: center; gap: 6px; }
.rr-set-zone-from, .rr-set-zone-input { display: inline-grid; place-items: center; width: 54px; height: 30px; flex: none; border-radius: 6px; font-size: 13px; font-weight: 600; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-zone-from { background: var(--color-ground); box-shadow: 0 0 0 1px var(--color-border); color: var(--color-label); }
.rr-set-zone-to { color: var(--color-label); font-size: 12px; font-weight: 400; }
.rr-set-zone-input { padding: 0 4px; border: 0; background: var(--color-well); box-shadow: 0 0 0 1px ${CONTROL_EDGE}; color: var(--color-ink); text-align: center; appearance: textfield; -moz-appearance: textfield; }
.rr-set-zone-input::-webkit-inner-spin-button, .rr-set-zone-input::-webkit-outer-spin-button { margin: 0; appearance: none; }
.rr-set-zone-input:focus-visible { outline: none; background: var(--color-surface); box-shadow: 0 0 0 1.5px var(--color-ink); }
.rr-set-zone-input[aria-invalid="true"] { background: var(--color-surface); box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
.rr-set-zone-problem td { padding-top: 0; border-top: 0; white-space: normal; font-size: 12px; }
.rr-set-strip { display: flex; flex-direction: column; gap: 6px; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-set-strip-bars { display: flex; gap: 2px; height: 8px; }
.rr-set-strip-bars span { flex-basis: 0; }
.rr-set-strip-bars span:first-child { border-radius: 4px 0 0 4px; }
.rr-set-strip-bars span:last-child { border-radius: 0 4px 4px 0; }
.rr-set-strip-scale { display: flex; justify-content: space-between; color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }

.rr-set-catalog { padding: 16px 20px; }
.rr-set-catalog > .rr-set-card-head { padding-bottom: 0; }
.rr-set-micro { margin: 0; color: var(--color-label); font-family: var(--font-sans); font-size: 10px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-set-shoes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px 12px; margin: 14px 0 0; padding: 0; list-style: none; }
.rr-set-cols[data-tab="general"] .rr-set-shoes { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.rr-set-shoe { display: flex; flex-direction: column; min-width: 0; }
.rr-set-shoe-art { display: grid; place-items: center; height: 84px; border-radius: 10px; background: var(--color-paper); box-shadow: 0 0 0 1px var(--color-line); }
.rr-set-shoe-art svg { max-width: 80%; height: auto; }
.rr-set-shoe-name { margin: 10px 0 0; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-set-shoe-model { margin: 2px 0 0; color: var(--color-muted); font-size: 11.5px; font-weight: 500; line-height: 14px; }
.rr-set-shoe-track { display: flex; height: 4px; margin-top: 6px; border-radius: 2px; background: var(--color-well); overflow: hidden; }
.rr-set-shoe-track > span { display: block; height: 4px; border-radius: 2px; background: var(--color-olive); }
.rr-set-shoe-track > span[data-tone="near"] { background: var(--color-ochre); }
.rr-set-shoe-track > span[data-tone="over"] { background: var(--color-deep-heather); }
.rr-set-catalog .rr-compare { margin-top: 14px; }
.rr-set-shoe-defaults { display: flex; align-items: center; gap: 6px; margin: 6px 0 0; }
.rr-set-shoe-defaults span { color: var(--color-label); font-size: 9.5px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-set-shoe-defaults b { padding: 0 6px; border-radius: var(--radius-sm); background: var(--color-well); color: var(--color-ink); font-size: 11px; font-weight: 600; line-height: 18px; }
.rr-set-shoe-action { align-self: flex-start; margin-top: 4px; color: var(--color-deep-heather); }
.rr-set-shoe-action[data-verb="restore"] { color: var(--color-deep-olive); }
.rr-set-shoe[data-retired="true"] .rr-set-shoe-name { color: var(--color-muted); }
.rr-set-shoes-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 12px; margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--color-hairline); color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-shoes-foot b { color: ${OCHRE_TEXT}; font-weight: 600; }

.rr-set-drawer { border-radius: 14px; box-shadow: 0 0 0 1px #1F1D1A1F, 0 4px 10px -2px #1F1D1A14, 0 24px 48px -16px #1F1D1A2E; }
.rr-set-close { display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 14px; background: var(--color-well); color: var(--color-muted); }
.rr-set-close:hover { color: var(--color-ink); }
.rr-set-fields { display: flex; flex-direction: column; gap: 14px; margin-top: 6px; }
.rr-set-pair { display: flex; gap: 10px; }
.rr-set-pair > * { flex: 1 1 0; min-width: 0; }
.rr-set-field { display: flex; flex-direction: column; gap: 6px; }
.rr-set-field-name { color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-set-well { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 36px; padding: 0 12px; border-radius: var(--radius-md); background: var(--color-well); box-shadow: 0 0 0 1px ${CONTROL_EDGE}; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-set-well:focus-within { background: var(--color-surface); box-shadow: ${FOCUS_RING}; }
.rr-set-well input { flex: 1 1 auto; width: 100%; min-width: 0; height: 100%; padding: 0; border: 0; background: transparent; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; font-variant-numeric: var(--font-numeric); appearance: textfield; -moz-appearance: textfield; }
.rr-set-well input::-webkit-inner-spin-button, .rr-set-well input::-webkit-outer-spin-button { margin: 0; appearance: none; }
.rr-set-well input:focus-visible { outline: none; }
.rr-set-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.rr-set-chips button { padding: 5px 10px; border: 0; border-radius: var(--radius-full); background: transparent; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; box-shadow: inset 0 0 0 1px var(--color-border); }
.rr-set-chips button:hover { color: var(--color-ink); }
.rr-set-chips button[aria-pressed="true"] { background: var(--color-deep-olive); color: #FFFFFF; font-weight: 600; box-shadow: none; }

.rr-set-retire { padding: 16px 20px; box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-deep-heather) 28%, transparent), 0 1px 1px #1F1D1A08, 0 3px 6px -2px #1F1D1A0D; }
.rr-set-retire-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; }
.rr-set-retire-head h3 { margin: 0; color: var(--color-ink); font-size: 14px; font-weight: 600; line-height: 18px; }
.rr-set-retire-head span { color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-retire-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 12px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--color-hairline); color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; }

.rr-set-item, .rr-set-session { display: flex; align-items: center; gap: 12px; padding: 11px 0; border-top: 1px solid var(--color-hairline); }
.rr-set-item > .rr-set-row-text, .rr-set-session > .rr-set-row-text { flex: 1 1 auto; }
.rr-set-item-glyph { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: var(--radius-md); background: var(--color-well); color: var(--color-muted); }
.rr-set-chip { display: inline-flex; align-items: center; gap: 8px; padding: 4px 10px; border-radius: var(--radius-full); background: color-mix(in srgb, var(--color-olive) 14%, transparent); color: var(--color-deep-olive); font-size: 12px; font-weight: 600; line-height: 16px; }
.rr-set-chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--color-olive); }
.rr-set-identity { display: flex; align-items: center; gap: 14px; margin-top: 6px; padding: 14px; border-radius: 10px; background: var(--color-paper); box-shadow: 0 0 0 1px var(--color-line); }
.rr-set-identity-glyph { display: grid; place-items: center; width: 40px; height: 40px; flex: none; border-radius: 20px; background: var(--color-surface); box-shadow: 0 0 0 1px #1F1D1A14; color: var(--color-deep-olive); }
.rr-set-identity-name { color: var(--color-ink); font-size: 14px; font-weight: 600; line-height: 18px; }
.rr-set-list-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 18px; padding-bottom: 8px; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-set-list-head h3 { margin: 0; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-set-sessions { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.rr-set-session-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.rr-set-tag { padding: 1px 6px; border-radius: var(--radius-sm); background: color-mix(in srgb, var(--color-olive) 14%, transparent); color: var(--color-deep-olive); font-size: 11px; font-weight: 600; line-height: 14px; }
.rr-set-session-end { flex: none; min-width: 64px; padding: 0; border: 0; background: transparent; color: var(--color-deep-heather); font-size: 12px; font-weight: 600; line-height: 16px; text-align: right; }
span.rr-set-session-end { color: var(--color-label); }
button.rr-set-session-end { min-height: 24px; }
button.rr-set-session-end:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }

.rr-set-passkey { display: grid; grid-template-columns: 32px minmax(0, 1fr) auto; align-items: center; gap: 2px 12px; padding: 11px 0; border-top: 1px solid var(--color-hairline); overflow-wrap: anywhere; }
.rr-set-passkey > .rr-set-item-glyph { grid-row: 1 / span 2; }
.rr-set-passkey-actions { display: flex; gap: 14px; }
.rr-set-passkey-actions button { min-height: 24px; padding: 0; border: 0; background: transparent; color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 16px; white-space: nowrap; }
.rr-set-passkey-actions button[data-verb="remove"] { color: var(--color-deep-heather); }
.rr-set-passkey-actions button:hover:not(:disabled) { text-decoration: underline; text-underline-offset: 3px; }
.rr-set-passkey-dates { display: grid; grid-column: 2 / -1; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-passkey-form { display: flex; flex-direction: column; gap: 10px; grid-column: 1 / -1; margin-top: 10px; }
.rr-set-passkey-form p { margin: 0; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 18px; }
.rr-set-passkey-form .rr-set-actions-end { justify-content: flex-end; }
.rr-set-passkeys-foot { display: flex; justify-content: flex-end; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-set-notice:not(:empty) + .rr-set-passkeys-foot { margin-top: 10px; }

.rr-set-facts { margin: 14px 0 0; }
.rr-set-facts > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 12px; padding: 9px 0; border-top: 1px solid var(--color-hairline); font-size: 12px; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-facts dt { color: var(--color-muted); font-weight: 500; }
.rr-set-facts dd { margin: 0; color: var(--color-ink); font-weight: 600; }
.rr-set-export { display: flex; align-items: center; gap: 12px; margin-top: 6px; padding: 12px; border-radius: 10px; background: var(--color-ink); color: #FFFFFF; text-decoration: none; }
.rr-set-export:hover { background: #37342F; text-decoration: none; }
.rr-set-export-glyph { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: var(--radius-md); background: #FFFFFF1F; }
.rr-set-export b { font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-set-archives { margin: 6px 0 0; padding: 0; list-style: none; font-size: 12px; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-set-archives li + li { border-top: 1px solid var(--color-hairline); }
.rr-set-archives a { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; padding: 10px 0; color: var(--color-ink); text-decoration: none; }
.rr-set-archives svg { flex: none; color: var(--color-muted); }
.rr-set-archives a:hover b { text-decoration: underline; text-underline-offset: 3px; }
.rr-set-archives b { font-weight: 600; }
.rr-set-archives span { margin-left: auto; font-weight: 600; text-align: right; }
.rr-set-export .rr-set-row-text span { color: #FFFFFFB3; font-size: 12px; font-weight: 500; line-height: 16px; }

.rr-set-danger-card { box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-deep-heather) 28%, transparent), 0 1px 1px #1F1D1A08, 0 3px 6px -2px #1F1D1A0D; }
.rr-set-danger-card .rr-set-title + .rr-set-row-detail { margin-top: 1px; }
.rr-set-steps { margin: 16px 0 0; padding: 0; list-style: none; }
.rr-set-step { display: flex; align-items: center; gap: 12px; padding-bottom: 14px; }
.rr-set-step + .rr-set-step { padding-top: 14px; padding-bottom: 0; border-top: 1px solid var(--color-hairline); }
.rr-set-step > .rr-set-row-text { flex: 1 1 auto; }
.rr-set-step-number { display: grid; place-items: center; width: 26px; height: 26px; flex: none; border-radius: 13px; background: var(--color-olive); color: #FFFFFF; font-size: 12px; font-weight: 700; line-height: 16px; }
.rr-set-step[data-step="2"] .rr-set-step-number { background: var(--color-surface); box-shadow: inset 0 0 0 1.5px var(--color-deep-heather); color: var(--color-deep-heather); }
.rr-set-danger-card .rr-set-steps + .rr-set-btn, .rr-set-danger-card .rr-set-steps + .rr-set-confirm, .rr-set-danger-card .rr-set-steps + .rr-set-scheduled { margin-top: 14px; }
.rr-set-confirm { display: flex; flex-direction: column; gap: 8px; }
.rr-set-confirm p { margin: 0; color: var(--color-ink); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-set-scheduled { display: flex; flex-direction: column; gap: 8px; }
.rr-set-scheduled p { margin: 0; color: var(--color-deep-heather); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-set-secret { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; border-radius: var(--radius-md); background: color-mix(in srgb, var(--color-olive) 12%, transparent); box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-olive) 40%, transparent); }
.rr-set-secret-text { display: block; padding: 8px 10px; border-radius: var(--radius-sm); background: var(--color-paper); color: var(--color-ink); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; line-height: 18px; overflow-wrap: anywhere; user-select: all; }
.rr-set-secret .rr-set-actions-end { display: flex; gap: 8px; }
`;

/** The shadow of an onboarding card. */
const ONB_CARD_SHADOW =
  "0 0 0 1px #1F1D1A0F, 0 2px 4px -1px #1F1D1A0A, 0 16px 32px -20px #1F1D1A14";

/** The cloud glyph of the offline banner, as a mask. */
const CLOUD_MASK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M6 15.5h8.2a3.3 3.3 0 0 0 .6-6.5 4.8 4.8 0 0 0-9.2-.9A3.7 3.7 0 0 0 6 15.5z' fill='none' stroke='black' stroke-width='1.5' stroke-linejoin='round'/%3E%3Cpath d='M3 3l14 14' stroke='black' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E\")";

/** The lock glyph of the signed-out banner, as a mask. */
const LOCK_MASK =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Crect x='4.5' y='9' width='11' height='8' rx='2' fill='none' stroke='black' stroke-width='1.5'/%3E%3Cpath d='M7 9V6.5a3 3 0 0 1 6 0V9' fill='none' stroke='black' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E\")";

/** The rules of the onboarding, the Watch pairing, the import, and the banners. */
const onboardingRules = `
.rr-onb-frame { display: flex; flex-direction: column; min-height: 100vh; background: var(--color-ground); }
.rr-onb-bar { display: flex; flex: none; align-items: center; justify-content: space-between; height: 64px; padding: 0 48px; }
.rr-onb-lockup { display: inline-flex; align-items: center; gap: 6px; color: var(--color-ink); font-family: var(--font-serif); font-size: 21px; font-weight: 600; letter-spacing: -0.02em; line-height: 28px; text-decoration: none; }
.rr-onb-lockup:focus-visible, .rr-onb-signout:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; border-radius: 4px; }
.rr-onb-signout { padding: 0; border: 0; background: none; color: var(--color-muted); font: inherit; font-size: 14px; font-weight: 500; line-height: 20px; cursor: pointer; }
.rr-onb-signout:disabled { opacity: 0.55; cursor: default; }
.rr-onb-bar .rr-rail-alert { position: absolute; top: calc(100% + 8px); right: 0; bottom: auto; left: auto; width: 260px; }
.rr-onb-bar .rr-rail-alert.rr-rail-busy { width: max-content; }
[inert] > .rr-onb-main, [inert] .rr-onb-lockup { opacity: 0.5; transition: opacity 120ms ease 400ms; }
.rr-onb-main { flex: 1 1 auto; }
.rr-onb { gap: 40px; padding-top: 36px; }
.rr-onb-main > .rr-onb { max-width: none; padding: 36px 48px 48px; }
.rr-onb-head { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px 24px; }
.rr-onb-head h1 { margin: 0; color: var(--color-ink); font-family: var(--font-serif); font-size: 44px; font-weight: 500; letter-spacing: -0.02em; line-height: 48px; }
.rr-onb-steps { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }
.rr-onb-card { display: flex; flex-direction: column; min-height: 440px; padding: 36px; border-radius: 20px; background: var(--color-surface); box-shadow: ${ONB_CARD_SHADOW}; }
.rr-onb-progress { display: flex; align-items: center; justify-content: space-between; color: var(--color-label); font-size: 12px; font-weight: 600; letter-spacing: 0.08em; line-height: 16px; text-transform: uppercase; }
.rr-onb-segments { display: flex; gap: 4px; }
.rr-onb-segments span { width: 28px; height: 4px; border-radius: 2px; background: var(--color-border); }
.rr-onb-segments span[data-on="true"] { background: var(--color-deep-olive); }
.rr-onb-intro { display: flex; flex-direction: column; align-items: flex-start; padding-top: 48px; }
.rr-onb-emblem { display: flex; align-items: center; height: 56px; }
.rr-onb-olive { stroke: var(--color-olive); }
.rr-onb-deep { stroke: var(--color-deep-olive); }
.rr-onb-intro :is(h1, h2) { margin: 28px 0 0; color: var(--color-ink); font-family: var(--font-serif); font-size: 32px; font-weight: 500; letter-spacing: -0.02em; line-height: 38px; }
.rr-onb-action { display: flex; flex-direction: column; gap: 14px; padding-top: 32px; }
.rr-onb-primary { display: flex; align-items: center; justify-content: center; gap: 10px; height: 56px; padding: 0 20px; border: 0; border-radius: 14px; background: var(--color-deep-olive); box-shadow: inset 0 1px 0 #FFFFFF24, 0 6px 14px -8px #1F1D1A33; color: var(--color-paper); font: inherit; font-size: 17px; font-weight: 600; line-height: 22px; text-decoration: none; cursor: pointer; }
.rr-onb-primary:disabled { opacity: 0.55; cursor: default; }
.rr-onb-primary:focus-visible, .rr-onb-secondary:focus-visible, .rr-onb-option:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-onb-secondary { display: flex; align-items: center; justify-content: center; height: 48px; padding: 0 20px; border: 0; border-radius: 14px; background: var(--color-surface); box-shadow: ${QUIET_RING}; color: var(--color-ink); font: inherit; font-size: 15px; font-weight: 600; line-height: 20px; cursor: pointer; }
.rr-onb-secondary:disabled { opacity: 0.55; cursor: default; }
.rr-onb-note { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 0; color: var(--color-muted); font-size: 14px; font-weight: 500; line-height: 20px; text-align: center; }
.rr-onb-note svg { flex: none; }
.rr-onb-status, .rr-onb-alert { margin: 0; font-size: 13px; line-height: 20px; text-align: center; }
.rr-onb-status { color: var(--color-muted); }
.rr-onb-alert { color: var(--color-deep-heather); font-weight: 500; }
.rr-onb-foot { margin: auto 0 0; padding-top: 32px; color: var(--color-label); font-size: 13px; line-height: 20px; }
.rr-onb-foot a { color: inherit; text-decoration: underline 1px; text-underline-position: from-font; }
.rr-onb-option { display: flex; align-items: center; gap: 14px; padding: 18px; border-radius: 16px; background: var(--color-surface); box-shadow: 0 0 0 1px var(--color-line); color: var(--color-ink); text-decoration: none; }
.rr-onb-option:hover { box-shadow: 0 0 0 1.5px var(--color-olive); }
.rr-onb-tile { display: grid; place-items: center; width: 44px; height: 44px; flex: none; border-radius: 12px; background: var(--color-surface); box-shadow: 0 0 0 1px #1F1D1A14, 0 3px 8px -4px #1F1D1A14; color: var(--color-olive); }
.rr-onb-option b { flex: 1 1 0; min-width: 0; color: var(--color-ink); font-size: 17px; font-weight: 600; line-height: 22px; }
.rr-onb-chevron { display: flex; flex: none; color: var(--color-label); }
.rr-onb-single { justify-items: center; }
.rr-onb-single .rr-onb-card { width: min(100%, 432px); min-height: 0; }
.rr-onb-code { display: flex; flex-direction: column; gap: 14px; }
.rr-onb-code-panel { display: flex; flex-direction: column; align-items: center; gap: 18px; padding: 28px 16px 32px; border-radius: 16px; background: var(--color-ground); box-shadow: 0 0 0 1px ${CONTROL_EDGE}; }
.rr-onb-code-panel:focus-within { box-shadow: 0 0 0 2px var(--color-olive); }
.rr-onb-code-label { color: var(--color-label); font-size: 12px; font-weight: 600; letter-spacing: 0.08em; line-height: 16px; text-transform: uppercase; }
.rr-onb-code-input { width: 100%; padding: 0; border: 0; background: transparent; color: var(--color-deep-olive); font: inherit; font-size: 56px; font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: 0.02em; line-height: 68px; text-align: center; }
.rr-onb-code-input::placeholder { color: var(--color-label); opacity: 1; }
.rr-onb-code-input:focus-visible { outline: none; }
.rr-onb-code-input[aria-invalid="true"] { color: var(--color-deep-heather); }
.rr-onb-paired { display: flex; align-items: center; gap: 10px; color: var(--color-muted); font-size: 14px; font-weight: 500; line-height: 20px; }
.rr-onb-paired i { width: 6px; height: 6px; border-radius: 3px; background: var(--color-olive); }

.rr-imp-card { display: grid; gap: 18px; max-width: 760px; padding: 20px 24px 22px; border-radius: var(--radius-lg); background: var(--color-surface); box-shadow: var(--shadow-card); }
.rr-imp-drop { position: relative; display: flex; flex-direction: column; align-items: flex-start; gap: 14px; cursor: pointer; }
.rr-imp-drop input[type="file"] { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.rr-imp-mark { display: grid; place-items: center; width: 56px; height: 56px; border-radius: 50%; background: var(--color-ground); box-shadow: 0 0 0 1px #1F1D1A0F; color: var(--color-olive); }
.rr-imp-title { color: var(--color-ink); font-family: var(--font-serif); font-size: 22px; font-weight: 600; letter-spacing: -0.015em; line-height: 26px; }
.rr-imp-detail { margin-top: -8px; color: var(--color-muted); font-size: 13px; line-height: 19px; }
.rr-imp-choose { display: inline-flex; align-items: center; height: 34px; margin-top: 4px; padding: 0 14px; border-radius: 8px; background: var(--color-deep-olive); box-shadow: inset 0 1px 0 #FFFFFF1F, 0 1px 2px #1F1D1A29; color: var(--color-paper); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-imp-drop:focus-within .rr-imp-choose { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-imp-strava { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.rr-imp-status { margin: 0; color: var(--color-muted); font-size: 13px; line-height: 19px; overflow-wrap: anywhere; }
.rr-imp-status[role="alert"] { color: var(--color-deep-heather); }
.rr-imp-status:focus-visible, .rr-imp-failures:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-imp-progress { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.rr-imp-progress progress { flex: 1 1 160px; height: 8px; border: 0; border-radius: 4px; background: var(--color-well); accent-color: var(--color-olive); overflow: hidden; }
.rr-imp-progress progress::-webkit-progress-bar { background: var(--color-well); }
.rr-imp-progress progress::-webkit-progress-value { background: var(--color-olive); }
.rr-imp-progress progress::-moz-progress-bar { background: var(--color-olive); }
.rr-imp-count { color: var(--color-ink); font-size: 13px; font-weight: 500; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-imp-failures { max-height: 320px; overflow-y: auto; }
.rr-imp-failures .rr-table { width: 100%; }
.rr-imp-failures .rr-table thead th { position: sticky; top: 0; z-index: 1; background: var(--color-surface); }
.rr-imp-failures .rr-table :is(td, tbody th) { height: 36px; white-space: normal; overflow-wrap: anywhere; }
.rr-imp-failures .rr-table :is(th, td):first-child { width: 45%; }
.rr-imp-results .rr-table { width: 100%; }
.rr-imp-results .rr-imp-file { min-width: 9em; font-weight: 500; white-space: normal; overflow-wrap: anywhere; }
.rr-imp-cp { max-width: 200px; }

.rr-banner { position: relative; display: flex; align-items: center; gap: 12px; margin: 0; padding: 12px 14px 12px 18px; overflow: clip; border-radius: 10px; background: var(--color-surface); box-shadow: inset 3px 0 0 var(--color-tick), 0 0 0 1px #1F1D1A12; color: var(--color-muted); font-size: 12px; line-height: 16px; }
.rr-banner::before { content: ""; width: 30px; height: 30px; flex: none; border-radius: 8px; background: var(--color-well) center / 16px 16px no-repeat; }
.rr-banner::after { content: ""; position: absolute; left: 25px; top: 50%; width: 16px; height: 16px; margin-top: -8px; background: var(--color-muted); -webkit-mask: ${LOCK_MASK} center / contain no-repeat; mask: ${LOCK_MASK} center / contain no-repeat; }
.rr-banner[data-tone="offline"]::after { -webkit-mask-image: ${CLOUD_MASK}; mask-image: ${CLOUD_MASK}; }
.rr-banner b { flex: 1 1 auto; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-banner :is(a, button) { display: inline-flex; border: 0; font-family: inherit; cursor: pointer; align-items: center; height: 30px; padding: 0 12px; border-radius: 8px; background: var(--color-surface); box-shadow: 0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12; color: var(--color-ink); font-size: 12px; font-weight: 500; line-height: 16px; text-decoration: none; }
.rr-banner button:disabled { opacity: 0.55; cursor: default; }
.rr-banner :is(a, button):focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }

@media (max-width: 1120px) {
  .rr-onb-steps { grid-template-columns: minmax(0, 1fr); max-width: 560px; }
  .rr-onb-card { min-height: 0; }
}

@media (max-width: 560px) {
  .rr-onb-bar { padding: 0 16px; }
  .rr-onb-main > .rr-onb { padding: 20px 16px 32px; }
  .rr-onb { gap: 24px; padding-top: 20px; }
  .rr-onb-head h1 { font-size: 32px; line-height: 38px; }
  .rr-onb-card { padding: 24px; }
  .rr-onb-intro { padding-top: 28px; }
  .rr-onb-intro :is(h1, h2) { margin-top: 20px; font-size: 28px; line-height: 34px; }
  .rr-onb-code-input { font-size: 44px; line-height: 56px; }
}
`;

/** The rules of the narrow layouts. */
const narrowRules = `
@media (max-width: 1320px) {
  .rr-set-cols[data-tab="general"] { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
  .rr-set-cols[data-tab="general"] > [data-part="shoes"] { grid-column: 1 / -1; }
  .rr-set-cols[data-tab="general"] .rr-set-shoes { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 1120px) {
  .rr-set-cols[data-tab="general"], .rr-set-account { grid-template-columns: minmax(0, 1fr); max-width: 640px; }
}

@media (max-width: 560px) {
  .rr-set-page { padding-top: 20px; gap: 16px; }
  .rr-set-h1 { font-size: 28px; }
  .rr-set-card { padding: 16px; }
  .rr-set-shoes, .rr-set-cols[data-tab="general"] .rr-set-shoes { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-set-row { flex-wrap: wrap; }
  .rr-set-seg[data-width="row"] { width: 100%; }
  .rr-set-zone-table th:nth-child(2), .rr-set-zone-table td.rr-set-zone-name { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
  .rr-set-cp-controls { align-items: flex-start; }
  .rr-set-cp-controls .rr-set-seg { max-width: 100%; flex-wrap: wrap; }
  .rr-set-pair { flex-direction: column; }
}
`;

/** The stylesheet of the setup pages. */
export const setupStyle = `${settingsRules}${onboardingRules}${narrowRules}`;
