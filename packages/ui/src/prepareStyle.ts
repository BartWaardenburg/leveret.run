/**
 * The classes of the prepare page: the route library, the workout
 * catalogue and builder, and the Personal Stretches. Each rule follows a
 * frame of the Paper design. The rules use only `rr-prep-*` classes, so
 * they do not change other pages. `reedRhythmStyle` in `./styles.ts`
 * appends this sheet.
 */

/** The olive tint of the edited work row, from the step table of the Paper design. */
const WORK_ROW_TINT = "#56633F12";

/** The tint of the chosen stretch row, from the stretch list of the Paper design. */
const CHOSEN_STRETCH = "#F6F2EA";

/** The tint of the newest attempt row, from the attempts table of the Paper design. */
const LATEST_ATTEMPT = "#EEF1E3";

/** The rules of the prepare page. */
export const prepareStyle = `
.rr-ribbon-cell[data-order="value"] > dt { order: 2; }

.rr-prep-routes { gap: 16px; }
.rr-prep-import { display: flex; align-items: center; gap: 12px; }
.rr-prep-drop { display: flex; flex: 1 1 auto; align-items: center; gap: 16px; min-width: 0; min-height: 60px; padding: 0 16px; border: 1px dashed #B9B0A2; border-radius: var(--radius-lg); background: var(--color-surface); }
.rr-prep-drop-zone { position: relative; display: flex; flex: 1 1 auto; align-items: center; gap: 14px; min-width: 0; padding: 12px 0; cursor: pointer; }
.rr-prep-drop-zone input { position: absolute; inset: 0; width: 100%; opacity: 0; cursor: pointer; }
.rr-prep-drop-zone:focus-within { outline: 2px solid var(--color-olive); outline-offset: 2px; border-radius: 6px; }
.rr-prep-drop-icon { display: grid; flex: none; place-items: center; width: 34px; height: 34px; border-radius: 8px; background: var(--color-surface); color: var(--color-ink); box-shadow: 0 0 0 1px #1F1D1A1A, 0 1px 2px #1F1D1A12; }
.rr-prep-drop-text { display: grid; gap: 3px; min-width: 0; }
.rr-prep-drop-text label { font-size: 13px; font-weight: 500; line-height: 16px; cursor: pointer; }
.rr-prep-drop-text small { color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-link { color: var(--color-ink); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; }
.rr-prep-drop-last { display: flex; flex: 0 1 auto; align-items: center; gap: 16px; min-width: 0; font-size: 12px; }
.rr-prep-drop-last b { min-width: 0; overflow: hidden; font-weight: 500; text-overflow: ellipsis; white-space: nowrap; }

.rr-prep-route-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.rr-prep-route { display: flex; flex-direction: column; overflow: hidden; }
.rr-prep-map { display: block; padding: 16px; background: var(--color-paper); border-bottom: 1px solid var(--color-hairline); }
.rr-prep-map svg { display: block; width: 100%; height: auto; }
.rr-prep-route-body { display: flex; flex: 1 1 auto; flex-direction: column; gap: 14px; min-width: 0; padding: 14px 16px 16px; }
.rr-prep-route-title { min-width: 0; }
.rr-prep-route-title h2 { margin: 0; font-size: 15px; font-weight: 600; line-height: 20px; overflow-wrap: anywhere; }
.rr-prep-route-title p { display: flex; align-items: center; gap: 6px; margin: 2px 0 0; color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-route-title p svg { flex: none; color: var(--color-muted); }
.rr-prep-facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin: 0; }
.rr-prep-fact { display: grid; gap: 4px; align-content: start; }
.rr-prep-fact dd { margin: 0; font-size: 20px; font-weight: 500; line-height: 24px; font-variant-numeric: var(--font-numeric); }
.rr-prep-fact dd small { color: var(--color-muted); font-size: 12px; font-weight: 400; }
.rr-prep-fact .rr-prep-fact-detail { color: var(--color-muted); font-size: 11px; font-weight: 400; line-height: 14px; }
.rr-prep-breakdown { display: grid; gap: 8px; }
.rr-prep-breakdown-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.rr-prep-legend { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 4px 12px; color: var(--color-muted); font-size: 11px; line-height: 14px; }
.rr-prep-legend > span { display: inline-flex; align-items: center; gap: 5px; }
.rr-prep-legend i { width: 6px; height: 6px; border-radius: 3px; }
.rr-prep-legend b { color: var(--color-ink); font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-prep-bar { display: flex; gap: 4px; height: 4px; }
.rr-prep-bar > span { display: block; min-width: 4px; height: 4px; border-radius: 2px; }
.rr-prep-card-foot { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-top: auto; padding-top: 14px; border-top: 1px solid var(--color-hairline); }
.rr-prep-card-foot > b { margin-right: auto; color: var(--color-deep-heather); font-size: 12px; font-weight: 600; }
.rr-prep-card-foot .rr-button { min-height: 32px; padding: 0 12px; font-size: 12px; }

.rr-prep-workouts { display: grid; grid-template-columns: 460px minmax(0, 1fr); gap: 16px; align-items: start; }
.rr-prep-catalogue { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; min-width: 0; }
.rr-prep-catalogue-head { margin: 0; padding: 6px 16px 0; color: var(--color-label); font-size: var(--text-micro); font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-prep-catalogue-none { margin: 0; padding: 0 16px 6px; color: var(--color-muted); font-size: 13px; }
.rr-prep-catalogue > .rr-banner { margin: 0; }
.rr-prep-catalogue ul { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.rr-prep-workout { display: grid; gap: 10px; width: 100%; padding: 14px 16px 12px; border: 0; border-radius: var(--radius-lg); background: var(--color-surface); color: var(--color-ink); text-align: left; box-shadow: var(--shadow-card); }
.rr-prep-workout-skeleton .rr-skeleton:first-child { width: 55%; }
.rr-prep-workout-skeleton .rr-skeleton:last-child { height: 30px; }
button.rr-prep-workout:hover { box-shadow: var(--shadow-card), 0 0 0 1px #1F1D1A24; }
.rr-prep-workout[aria-pressed="true"] { box-shadow: 0 0 0 1.5px var(--color-ink), var(--shadow-card); }
.rr-prep-workout-head { display: grid; grid-template-columns: minmax(0, 1fr) 64px 72px; align-items: center; }
.rr-prep-workout-head > :not(:first-child) { text-align: right; font-variant-numeric: var(--font-numeric); }
.rr-prep-workout-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-width: 0; }
.rr-prep-workout-head b[data-tone="tight"] { color: #6E5216; }
.rr-prep-workout-head b[data-tone="empty"] { color: var(--color-deep-heather); }
.rr-prep-workout-cols { padding: 0 16px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-prep-workout-head b { font-size: 14.5px; font-weight: 600; line-height: 18px; }
.rr-prep-grow { flex: 1 1 auto; }
.rr-prep-mini { display: block; width: 100%; height: auto; }

.rr-prep-builder-column { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0; }
.rr-prep-builder { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 18px 20px 20px; }
.rr-prep-builder-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; }
.rr-prep-builder-name { flex: 1 1 260px; max-width: 360px; min-width: 0; font-size: 15px; font-weight: 600; }
.rr-prep-status { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 10px; font-size: 12px; font-weight: 500; }
.rr-prep-status:is([data-state="Failed"], [data-state="Conflicted"]) > [role="status"] { color: var(--color-deep-heather); font-weight: 600; }
.rr-prep-builder-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.rr-prep-builder-head .rr-muted { font-size: 12px; font-variant-numeric: var(--font-numeric); }
.rr-prep-builder-head .rr-button { align-self: center; min-height: 32px; padding: 0 12px; font-size: 12px; }
.rr-prep-steps-wrap { position: relative; overflow-x: auto; }
.rr-prep-steps { position: relative; min-width: 560px; padding: 22px 0 18px; }
.rr-prep-steps svg { display: block; width: 100%; height: auto; }
.rr-prep-steps-count { position: absolute; top: 22px; display: inline-flex; align-items: center; height: 16px; padding: 0 7px; border-radius: 8px; background: var(--color-deep-olive); color: var(--color-paper); font-size: 11px; font-weight: 600; line-height: 12px; transform: translate(-50%, -2px); }
.rr-prep-steps-cp { position: absolute; top: calc(22px + (100% - 40px) * 0.27); right: 0; color: var(--color-ink); font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; transform: translateY(-120%); }
.rr-prep-steps-name { position: absolute; bottom: 30px; color: var(--color-ink); font-size: 11px; font-weight: 500; line-height: 14px; white-space: nowrap; }
.rr-prep-time { position: relative; height: 14px; margin-top: 6px; color: var(--color-label); font-size: 11px; line-height: 12px; font-variant-numeric: var(--font-numeric); }
.rr-prep-time > span { position: absolute; top: 0; transform: translateX(-50%); }
.rr-prep-time > span[data-edge="start"] { transform: none; }
.rr-prep-time > span[data-edge="end"] { transform: translateX(-100%); }
.rr-prep-steps .rr-prep-time { position: absolute; right: 0; bottom: 0; left: 0; }
.rr-prep-family { min-height: 32px; font-size: 12px; }
.rr-prep-new-workout { justify-self: start; }
.rr-prep-totals dd { font-size: 15px; }
.rr-prep-problem { flex-basis: 100%; margin: 0; color: var(--color-deep-heather); font-size: 12px; font-weight: 500; line-height: 16px; white-space: normal; }
.rr-prep-length > .rr-prep-problem, .rr-prep-target > .rr-prep-problem { width: 0; min-width: 100%; }
.rr-prep-step-table-wrap { position: relative; container-type: inline-size; }
.rr-prep-step-table { width: 100%; font-size: 13px; }
.rr-prep-step-table :where(thead) th { height: 28px; padding: 0 6px; border-bottom: 1px solid var(--color-hairline); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: left; text-transform: uppercase; white-space: nowrap; }
.rr-prep-step-table :where(thead) th:nth-child(1) { padding-left: 34px; }
.rr-prep-step-table .rr-prep-watts { width: 56px; text-align: right; }
.rr-prep-step-table :where(tbody th) { text-align: left; font-weight: inherit; }
.rr-prep-step-table td, .rr-prep-step-table :where(tbody) th { height: 42px; padding: 5px 6px; vertical-align: middle; white-space: nowrap; }
.rr-prep-step-table tbody > tr:not(.rr-prep-repeat-head) > * { border-bottom: 1px solid var(--color-hairline); }
.rr-prep-step-table tr[data-edited] > * { background: ${WORK_ROW_TINT}; }
.rr-prep-repeat tr > :first-child { box-shadow: inset 2px 0 0 var(--color-deep-olive); }
.rr-prep-step-table .rr-prep-repeat-head td { padding-bottom: 2px; }
.rr-prep-repeat-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.rr-prep-repeat-bar .rr-muted { font-size: 11.5px; font-variant-numeric: var(--font-numeric); }
.rr-prep-repeat-bar .rr-prep-problem { flex-basis: auto; }
.rr-prep-repeat-chip { display: inline-flex; align-items: center; height: 20px; margin-left: 8px; padding: 0 8px; border-radius: 5px; background: var(--color-deep-olive); color: var(--color-paper); font-size: 11px; font-weight: 600; line-height: 14px; }
.rr-prep-repeat-foot .rr-prep-add { padding-left: 8px; }
.rr-prep-kind { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; padding-left: 10px; }
.rr-prep-kind i { width: 12px; height: 12px; flex: none; border-radius: 3px; }
.rr-prep-kind small { flex-basis: 100%; padding-left: 28px; color: var(--color-muted); font-size: 11px; line-height: 14px; }
.rr-prep-length, .rr-prep-target { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.rr-prep-target > span:not(.rr-prep-field) { color: var(--color-muted); font-size: 12px; }
.rr-prep-select { flex: none; min-height: 30px; padding: 0 26px 0 8px; background-position: right 8px center; background-color: transparent; font-weight: 500; box-shadow: none; field-sizing: content; }
.rr-prep-select:hover { background-color: var(--color-surface); box-shadow: var(--shadow-field); }
.rr-prep-field { display: inline-flex; align-items: center; height: 30px; padding: 0 8px; border-radius: 6px; background: var(--color-surface); box-shadow: var(--shadow-field); }
.rr-prep-field:focus-within { box-shadow: 0 0 0 2px var(--color-ink), 0 0 0 4px #1F1D1A14; }
.rr-prep-field[data-wrong]:not(:focus-within) { box-shadow: 0 0 0 1.5px var(--color-deep-heather); }
.rr-prep-field input { width: 44px; height: 28px; padding: 0; border: 0; background: transparent; font-size: 13px; font-weight: 500; text-align: right; font-variant-numeric: var(--font-numeric); -moz-appearance: textfield; appearance: textfield; }
.rr-prep-field input::-webkit-outer-spin-button, .rr-prep-field input::-webkit-inner-spin-button { margin: 0; -webkit-appearance: none; }
.rr-prep-field input:focus-visible { outline: none; }
.rr-prep-field > span { margin-left: 4px; color: var(--color-label); font-size: 11px; }
.rr-prep-field[data-field="count"] input { width: 26px; }
.rr-prep-watts { font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-prep-acts { display: flex; justify-content: flex-end; }
.rr-prep-act { display: grid; flex: none; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--color-muted); }
.rr-prep-act:hover:not(:disabled) { background: var(--color-surface); color: var(--color-ink); box-shadow: var(--shadow-field); }
.rr-prep-act:focus-visible { outline: 2px solid var(--color-ink); outline-offset: -1px; }
.rr-prep-act:disabled { opacity: 0.35; }
.rr-prep-add { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rr-prep-add .rr-button { min-height: 32px; padding: 0 12px; font-size: 12px; }

@container (max-width: 640px) {
  .rr-prep-step-table, .rr-prep-step-table tbody, .rr-prep-step-table td, .rr-prep-step-table tbody th { display: block; }
  .rr-prep-step-table thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  .rr-prep-step-table .rr-prep-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; padding: 8px 4px; border-bottom: 1px solid var(--color-hairline); }
  .rr-prep-step-table tbody > .rr-prep-row:not(.rr-prep-repeat-head) > * { grid-column: 1 / -1; height: auto; padding: 2px 4px; border-bottom: 0; background: none; }
  .rr-prep-step-table tbody > .rr-prep-row:not(.rr-prep-repeat-head) > :first-child { grid-column: 1; box-shadow: none; }
  .rr-prep-step-table tbody > .rr-prep-row:not(.rr-prep-repeat-head) > :last-child { grid-column: 2; grid-row: 1; }
  .rr-prep-step-table .rr-prep-row > .rr-prep-watts { display: none; }
  .rr-prep-step-table .rr-prep-row[data-edited] { background: ${WORK_ROW_TINT}; }
  .rr-prep-repeat { box-shadow: inset 2px 0 0 var(--color-deep-olive); }
  .rr-prep-repeat tr > :first-child { box-shadow: none; }
  .rr-prep-repeat-head, .rr-prep-repeat-foot { display: block; }
  .rr-prep-step-table .rr-prep-repeat-head td, .rr-prep-step-table .rr-prep-repeat-foot td { height: auto; padding: 6px 4px; }
  .rr-prep-kind { padding-left: 6px; }
  .rr-prep-length, .rr-prep-target { padding-left: 26px; }
  .rr-prep-act { width: 40px; height: 44px; }
  .rr-prep-repeat-bar .rr-muted, .rr-prep-repeat-bar .rr-prep-problem { flex-basis: 100%; order: 1; padding-left: 8px; }
  .rr-prep-field { height: 44px; }
  .rr-prep-field[data-field="count"] input { width: 34px; }
  .rr-prep-target { margin-top: 4px; }
  .rr-prep-field input { width: 52px; height: 42px; font-size: 16px; }
  .rr-prep-select { min-height: 44px; }
  .rr-prep-repeat-foot .rr-prep-add .rr-button { min-height: 44px; }
}

.rr-prep-balance-card { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 16px 20px 18px; }
.rr-prep-balance-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; }
.rr-prep-balance-head h3 { margin: 0; font-size: 13px; font-weight: 600; line-height: 16px; }
.rr-prep-verdict { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 10px; border-radius: 12px; font-size: 11.5px; font-weight: 500; line-height: 14px; }
.rr-prep-verdict[data-ok="true"] { background: #EEF1E6; color: #37422A; box-shadow: inset 0 0 0 1px #56633F33; }
.rr-prep-verdict[data-ok="false"] { background: #F4EAF1; color: #7D4470; box-shadow: inset 0 0 0 1px #C9A9C066; }
.rr-prep-readouts { display: flex; flex-wrap: wrap; gap: 4px 20px; margin: 0; }
.rr-prep-readouts > div { display: flex; align-items: baseline; gap: 6px; }
.rr-prep-readouts dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-prep-readouts dd { margin: 0; font-size: 12.5px; font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-prep-chart-scroll { position: relative; overflow-x: auto; padding-top: 6px; }
.rr-prep-balance { display: grid; grid-template-columns: 34px minmax(0, 1fr); gap: 8px; min-width: 560px; }
.rr-prep-balance-y { display: flex; flex-direction: column; justify-content: space-between; height: 132px; margin-top: -6px; color: var(--color-label); font-size: 11px; line-height: 12px; font-variant-numeric: var(--font-numeric); }
.rr-prep-balance-main { min-width: 0; }
.rr-prep-balance-plot { position: relative; }
.rr-prep-balance-plot svg { display: block; width: 100%; height: 120px; }
.rr-prep-balance-plot svg * { vector-effect: non-scaling-stroke; }
.rr-prep-balance-dot { position: absolute; width: 8px; height: 8px; border: 1.8px solid var(--color-ink); border-radius: 50%; background: var(--color-surface); transform: translate(-50%, -50%); }
.rr-prep-balance-rep { position: absolute; bottom: 6px; color: var(--color-ink); font-size: 11px; font-weight: 500; line-height: 12px; white-space: nowrap; transform: translateX(-50%); }
.rr-prep-balance-floor { position: absolute; top: 0; right: 0; display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 5px; background: var(--color-ink); color: var(--color-surface); font-size: 11px; font-weight: 500; line-height: 14px; white-space: nowrap; }
.rr-prep-balance-safety { position: absolute; right: 12px; bottom: 12px; color: var(--color-deep-heather); font-size: 11px; font-weight: 500; line-height: 12px; }

.rr-prep-stretches { display: grid; gap: 12px; }
.rr-prep-stretch-body { display: flex; align-items: flex-start; gap: 16px; }
.rr-prep-stretch-list { flex: 0 0 380px; overflow: hidden; }
.rr-prep-stretch-list-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 56px; padding: 12px 16px; border-bottom: 1px solid var(--color-hairline); }
.rr-prep-stretch-list-head h2 { margin: 0 0 4px; }
.rr-prep-stretch-list-head p { margin: 0; color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-stretch-list-head .rr-button { min-height: 32px; padding: 0 12px; font-size: 12px; }
.rr-prep-stretch-form { padding: 14px 16px; border-bottom: 1px solid var(--color-hairline); grid-template-columns: repeat(2, minmax(0, 1fr)); }
.rr-prep-stretch-list ul { margin: 0; padding: 0; list-style: none; }
.rr-prep-stretch-list li + li { border-top: 1px solid var(--color-hairline); }
.rr-prep-stretch-row { position: relative; display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 4px 12px; width: 100%; min-height: 72px; padding: 0 16px; border: 0; background: transparent; color: var(--color-ink); text-align: left; }
.rr-prep-stretch-row:hover { background: #F7F5F0; }
.rr-prep-stretch-row:focus-visible { outline-offset: -2px !important; }
.rr-prep-stretch-list > :last-child li:last-child > .rr-prep-stretch-row:focus-visible { border-radius: 0 0 var(--radius-lg) var(--radius-lg); }
.rr-prep-stretch-row[aria-pressed="true"] { background: ${CHOSEN_STRETCH}; }
.rr-prep-stretch-row[aria-pressed="true"]::before { position: absolute; top: 16px; left: 0; width: 3px; height: 40px; border-radius: 0 2px 2px 0; background: var(--color-olive); content: ""; }
.rr-prep-stretch-icon { display: grid; grid-area: 1 / 1 / 3 / 2; align-self: center; place-items: center; width: 32px; height: 32px; border-radius: 7px; background: var(--color-ground); box-shadow: 0 0 0 1px #1F1D1A14; }
.rr-prep-stretch-row[aria-pressed="true"] .rr-prep-stretch-icon { background: var(--color-surface); }
.rr-prep-stretch-cols, .rr-prep-stretch-values { display: grid; grid-template-columns: 40px 60px 66px minmax(48px, 1fr) 64px; align-items: baseline; text-align: right; }
.rr-prep-stretch-cols { padding: 10px 16px 8px 60px; border-bottom: 1px solid var(--color-hairline); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; white-space: nowrap; }
.rr-prep-stretch-name { grid-area: 1 / 2; align-self: end; overflow: hidden; font-size: 13px; font-weight: 600; line-height: 16px; text-overflow: ellipsis; white-space: nowrap; }
.rr-prep-stretch-values { grid-area: 2 / 2; align-self: start; color: var(--color-muted); font-size: 12px; line-height: 16px; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-prep-stretch-values b { color: var(--color-muted); font-size: 13px; font-weight: 600; }
.rr-prep-stretch-values b[data-better="true"] { color: var(--color-deep-olive); }
.rr-prep-stretch-filter { display: flex; padding: 10px 16px; border-bottom: 1px solid var(--color-hairline); }
.rr-prep-stretch-archive { border-top: 1px solid var(--color-hairline); }
.rr-prep-stretch-archive > p { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; margin: 0; padding: 0 16px; color: var(--color-muted); font-size: 12px; line-height: 16px; }
.rr-prep-stretch-archive > p > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-prep-stretch-archive > p > button { min-width: 44px; min-height: 32px; padding: 0; border: 0; background: transparent; color: var(--color-ink); font-size: 12px; font-weight: 600; text-align: right; text-decoration: underline; text-underline-offset: 2px; }
.rr-prep-stretch-archive > ul { border-top: 1px solid var(--color-hairline); }
.rr-prep-stretch-empty { margin: 0; padding: 16px; }
.rr-prep-stretch-detail { flex: 1 1 auto; min-width: 0; overflow: hidden; }
.rr-prep-stretch-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 24px; padding: 18px 20px; border-bottom: 1px solid var(--color-hairline); }
.rr-prep-stretch-head h2 { margin: 0 0 4px; font-family: var(--font-serif); font-size: 26px; font-weight: 600; letter-spacing: var(--tracking-tight); line-height: 32px; }
.rr-prep-stretch-head p { margin: 0; color: var(--color-muted); font-size: 12px; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-prep-stretch-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 10px; }
.rr-prep-stretch-actions .rr-button { min-height: 32px; padding: 0 12px; font-size: 12px; }
.rr-prep-stretch-actions > b { flex-basis: 100%; color: var(--color-deep-heather); font-size: 12px; font-weight: 600; }
.rr-prep-stretch-actions .rr-alert { margin: 0; font-size: 13px; }
.rr-prep-rename { margin-top: auto; padding-top: 14px; }
.rr-prep-matching { margin-right: auto; color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-stretch-head dl { display: flex; margin: 0; }
.rr-prep-stretch-head dl > div { display: grid; gap: 4px; padding: 0 20px; }
.rr-prep-stretch-head dl > div + div { border-left: 1px solid var(--color-hairline); }
.rr-prep-stretch-head dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-prep-stretch-head dd { margin: 0; font-size: 22px; font-weight: 500; line-height: 26px; font-variant-numeric: var(--font-numeric); }
.rr-prep-eff { container-type: inline-size; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 18px 20px; border-bottom: 1px solid var(--color-hairline); }
.rr-prep-eff-head { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 8px 16px; }
.rr-prep-eff-head h3 { margin: 0 0 6px; }
.rr-prep-eff-head p { margin: 0; color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-eff-head .rr-prep-eff-avg { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
.rr-prep-eff-avg::before { content: ""; width: 16px; border-top: 1px dashed var(--color-tick); }
.rr-prep-eff-value { display: grid; gap: 4px; justify-items: end; }
.rr-prep-eff-value p { color: var(--color-ink); }
.rr-prep-eff-value b { font-size: 22px; font-weight: 500; line-height: 26px; font-variant-numeric: var(--font-numeric); }
.rr-prep-eff-chip { display: inline-flex; align-items: center; height: 18px; padding: 0 7px; border-radius: 9px; font-size: 10.5px; font-weight: 600; line-height: 12px; }
.rr-prep-eff-chip[data-up="true"] { background: #EEF1E6; color: #37422A; }
.rr-prep-eff-chip[data-up="false"] { background: #F4EAF1; color: #7D4470; }
.rr-prep-eff-chart { display: flex; width: 100%; min-width: 880px; }
.rr-prep-eff-chart > svg { display: block; flex-basis: 0; min-width: 0; height: auto; }
.rr-prep-eff-axis { position: sticky; left: 0; background: var(--color-surface); }
.rr-prep-eff-chart text { fill: var(--color-label); font-size: calc(11px * tan(atan2(880px, max(100cqi, 880px)))); font-variant-numeric: var(--font-numeric); }
.rr-prep-stretch-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); border-bottom: 1px solid var(--color-hairline); }
.rr-prep-stretch-split > .rr-prep-eff { border-bottom: 0; border-left: 1px solid var(--color-hairline); }
.rr-prep-stretch-split .rr-prep-eff-chart { min-width: 426px; }
.rr-prep-stretch-split .rr-prep-eff-chart text { font-size: calc(11px * tan(atan2(426px, max(100cqi, 426px)))); }
.rr-prep-stretch-route { display: grid; align-content: start; gap: 10px; min-width: 0; padding: 18px 20px; }
.rr-prep-stretch-route h3 { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rr-prep-stretch-route .rr-prep-map { padding: 0; border: 1px solid var(--color-hairline); border-radius: var(--radius-md); overflow: hidden; }
.rr-prep-stretch-route .rr-map { border-radius: var(--radius-md); overflow: hidden; }
.rr-prep-stretch-detail > .rr-prep-stretch-route { border-bottom: 1px solid var(--color-hairline); }
.rr-prep-ground-elevation { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; min-width: 0; }
.rr-prep-ground-elevation[data-known="true"] { margin-top: 6px; }
.rr-prep-ground-values { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: var(--font-numeric); }
.rr-prep-ground-values th { padding: 0; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: right; text-transform: uppercase; }
.rr-prep-ground-values td { padding: 4px 0 0; font-size: 13px; line-height: 16px; text-align: right; }
.rr-prep-attempts { display: grid; gap: 10px; padding: 18px 20px 20px; }
.rr-prep-attempts-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 16px; }
.rr-prep-attempts-head h3 { margin: 0; }
.rr-prep-attempts-head p { display: flex; gap: 16px; margin: 0; color: var(--color-muted); font-size: 11.5px; line-height: 14px; }
.rr-prep-attempt-table { min-width: 720px; font-size: 13px; }
.rr-prep-attempt-table :where(thead) th { height: 32px; padding: 0 10px; border-bottom: 1px solid var(--color-hairline); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: left; text-transform: uppercase; white-space: nowrap; }
.rr-prep-attempt-table :where(thead) th.rr-num { text-align: right; }
.rr-prep-attempt-table :where(tbody th) { text-align: left; font-weight: inherit; }
.rr-prep-attempt-table td, .rr-prep-attempt-table :where(tbody) th { height: 40px; padding: 0 10px; border-bottom: 1px solid var(--color-hairline); white-space: nowrap; }
.rr-prep-attempt-table .rr-num { text-align: right; font-variant-numeric: var(--font-numeric); }
.rr-prep-attempt-table tr[data-latest] > * { background: ${LATEST_ATTEMPT}; }
.rr-prep-attempt-table tr[data-latest] > :first-child { box-shadow: inset 2px 0 0 var(--color-deep-olive); }
.rr-prep-attempt-table th:first-child, .rr-prep-attempt-table td:first-child { padding-left: 10px; }
.rr-prep-time-cell { font-weight: 600; }
.rr-prep-date { display: inline-flex; align-items: center; gap: 8px; }
.rr-prep-row-chip { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: 8px; color: var(--color-ink); font-size: 9.5px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; box-shadow: inset 0 0 0 1px #1F1D1A33; }
.rr-prep-hr { display: inline-grid; gap: 3px; justify-items: start; }
.rr-prep-eff-cell { display: inline-flex; align-items: center; justify-content: flex-end; gap: 30px; }
.rr-prep-eff-bar { position: relative; display: block; width: 64px; height: 4px; border-radius: 2px; background: var(--color-border); }
.rr-prep-eff-bar > span { display: block; height: 4px; border-radius: 2px; background: var(--color-tick); }
.rr-prep-eff-bar[data-better="true"] > span { background: var(--color-deep-olive); }
.rr-prep-eff-bar > i { position: absolute; top: -4px; left: 50%; width: 1.5px; height: 12px; border-radius: 1px; background: var(--color-ink); }

@media (max-width: 1280px) {
  .rr-prep-route-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rr-prep-workouts { grid-template-columns: minmax(0, 1fr); }
  .rr-prep-stretch-body { flex-direction: column; align-items: stretch; }
  .rr-prep-stretch-list { flex: none; }
}

@media (max-width: 860px) {
  .rr-prep-import { flex-direction: column; align-items: stretch; }
  .rr-prep-drop { flex-direction: column; align-items: stretch; gap: 0; }
  .rr-prep-drop-last { padding: 0 0 12px; }
  .rr-prep-stretch-split { grid-template-columns: minmax(0, 1fr); }
  .rr-prep-stretch-split > .rr-prep-eff { border-top: 1px solid var(--color-hairline); border-left: 0; }
  .rr-prep-route-grid { grid-template-columns: minmax(0, 1fr); }
  .rr-prep-builder, .rr-prep-balance-card { padding: 14px 16px 16px; }
  .rr-prep-builder > .rr-prep-add .rr-button, .rr-prep-builder-head :is(.rr-button, .rr-select) { min-height: 44px; }
  .rr-prep-stretch-head dl > div { padding: 0 14px; }
  .rr-prep-stretch-head dl > div:first-child { padding-left: 0; }
  .rr-prep-stretch-head dd { font-size: 18px; }
  .rr-prep-stretch-form { grid-template-columns: minmax(0, 1fr); }
}

@media (max-width: 480px) {
  .rr-prep-facts { gap: 8px; }
  .rr-prep-fact dd { font-size: 17px; }
}

@media (max-width: 400px) {
  .rr-prep-stretch-row { grid-template-columns: minmax(0, 1fr); padding: 0 12px; }
  .rr-prep-stretch-icon { display: none; }
  .rr-prep-stretch-name { grid-area: 1 / 1; }
  .rr-prep-stretch-values { grid-area: 2 / 1; }
  .rr-prep-stretch-cols { padding: 10px 12px 8px; }
  .rr-prep-stretch-cols, .rr-prep-stretch-values { grid-template-columns: 30px 56px 66px minmax(46px, 1fr) 66px; }
}
`;
