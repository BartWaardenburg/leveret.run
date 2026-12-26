/** The styles of the week card, from the weekly calendar of the Paper design. */

export const weekStyle = `
.rr-cal { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 14px 20px 16px; container-type: inline-size; }
.rr-cal-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; }
.rr-cal-head h2 { margin: 0; color: var(--color-ink); font-weight: 600; }
.rr-cal-head h2 span { margin-left: 10px; color: var(--color-muted); font-weight: 500; }
.rr-cal-changed { color: var(--color-deep-heather); font-size: 12px; font-weight: 600; }
.rr-cal-failed { display: inline-flex; align-items: center; gap: 8px; color: var(--color-deep-heather); font-size: 12px; font-weight: 600; }
.rr-cal-link { align-self: start; }
.rr-cal-pager { display: flex; gap: 6px; margin-left: auto; }
.rr-cal-dot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; }
.rr-cal-body { display: grid; grid-template-columns: minmax(0, 1fr) 18.5em; gap: 12px 20px; align-items: start; }
.rr-cal-rows { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; container-type: inline-size; }
.rr-cal-row h3 { margin: 0 0 8px; font-size: 13px; line-height: 1.231; }
.rr-cal-row h3 span { margin-left: 6px; color: var(--color-muted); font-size: 12px; font-weight: 500; }
.rr-cal-row ul { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 8px; margin: 0; padding: 0; list-style: none; }
.rr-cal-day { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 176px; padding: 10px 11px; border: 1px solid transparent; border-radius: 10px; background: var(--color-surface); }
.rr-cal-day[data-state="rest"], .rr-cal-day[data-state="loading"] { background: #EFECE68C; }
.rr-cal-day[data-state="planned"] { border: 1px dashed var(--color-tick); }
.rr-cal-day[data-state="done"] { box-shadow: var(--shadow-card); }
.rr-cal-day[aria-current="date"] { border: 1.5px dashed var(--color-olive); box-shadow: 0 0 0 4px #56633F1F; }
.rr-cal-day-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px; min-height: 18px; color: var(--color-muted); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-cal-today { padding: 3px 6px; border-radius: 4px; background: var(--color-olive); color: var(--color-paper); font-weight: 600; }
.rr-cal-rest { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 6px; color: var(--color-muted); }
.rr-cal-entry { display: flex; flex: 1 1 auto; flex-direction: column; gap: 6px; min-width: 0; }
.rr-cal-entry + .rr-cal-entry { padding-top: 10px; border-top: 1px solid var(--color-hairline); }
.rr-cal-title { display: flex; align-items: baseline; gap: 7px; min-width: 0; }
.rr-cal-name { min-width: 0; margin: -3px 0; padding: 3px 0; border: 0; background: none; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 1.385; text-align: left; text-decoration: none; overflow-wrap: anywhere; }
.rr-cal-name:is(a, button:enabled):hover { color: var(--color-deep-olive); text-decoration: underline; }
.rr-cal-entry[data-state="skipped"] .rr-cal-name { color: var(--color-muted); }
.rr-cal-route { min-width: 0; color: var(--color-muted); font-size: 12px; overflow-wrap: anywhere; }
.rr-cal-target { min-width: 0; color: var(--color-ink); font-size: 12px; font-variant-numeric: var(--font-numeric); overflow-wrap: anywhere; }
.rr-cal-target span { white-space: nowrap; }
.rr-cal-removed { display: flex; flex-wrap: wrap; align-items: end; justify-content: space-between; gap: 6px; color: var(--color-muted); font-size: 13px; overflow-wrap: anywhere; }
.rr-cal-removed > span { display: grid; gap: 6px; min-width: 0; }
.rr-cal-tag { color: var(--color-muted); font-size: var(--text-micro); font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-cal-values { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; margin-top: auto; }
.rr-cal-bar { display: flex; gap: 1px; height: 8px; border-radius: 2px; overflow: hidden; }
.rr-cal-bar i { flex: 1 1 0; min-width: 1px; }
.rr-cal-entry[data-state="skipped"] .rr-cal-bar { opacity: 0.4; }
.rr-cal-volume :is(th, td) { padding: 1px 0 1px 6px; font-size: 12px; line-height: 1.333; text-align: right; white-space: nowrap; }
.rr-cal-volume :is(th, td):first-child { padding-left: 0; color: var(--color-muted); text-align: left; }
.rr-cal-volume thead th { color: var(--color-label); font-size: var(--text-micro); line-height: 1.2; }
.rr-cal-volume .rr-strong { font-weight: 600; }
.rr-cal-choice { display: grid; gap: 12px; }
.rr-cal-params { display: grid; grid-template-columns: repeat(auto-fit, minmax(7.7em, 1fr)); gap: 12px; }
.rr-cal-params:empty { display: none; }
.rr-cal-choice .rr-prep-mini { display: block; width: 100%; height: 34px; }
.rr-cal-versions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; outline: none; }
.rr-cal-versions p { margin: 0; color: var(--color-deep-heather); font-size: 12px; font-weight: 600; }
.rr-cal-edit { display: flex; flex-wrap: wrap; gap: 8px; }
@container (max-width: 89em) {
  .rr-cal-body { grid-template-columns: minmax(0, 1fr); }
}
/* Seven narrow days: less space around the values keeps the km and the load inside each card. */
@container (max-width: 76em) and (min-width: 66.01em) {
  .rr-cal-row ul { gap: 6px; }
  .rr-cal-day { padding: 10px 6px; }
  .rr-cal-volume :is(th, td) { padding-left: 4px; }
  .rr-cal-volume tbody th { font-size: 11px; }
}
@container (max-width: 66em) {
  .rr-cal-row ul { grid-template-columns: minmax(0, 1fr); }
  .rr-cal-day { min-height: 0; }
  .rr-cal-volume { width: 100%; max-width: 20em; margin-left: auto; table-layout: fixed; }
}
@container (max-width: 66em) and (min-width: 900px) {
  .rr-cal-row ul { grid-template-columns: repeat(auto-fill, minmax(14em, 1fr)); }
}
`;
