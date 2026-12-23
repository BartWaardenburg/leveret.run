/** The styles of the plan cards on top of the base stylesheet. Text heights use `em`, so the cards grow with the text size. */
export const planStyle = `
.rr-compare tfoot :is(th, td) { border-top: 1px solid var(--color-border); color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-plan-gap { display: grid; gap: 10px; margin: 0; font-size: 13px; line-height: 18px; }
a.rr-plan-gap { justify-self: start; color: var(--color-deep-olive); font-weight: 600; }
.rr-plan-goal { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.rr-plan-goal .rr-plan-goal-stats { margin: 0; }
.rr-plan-goal .rr-plan-goal-stats > div { width: auto; }
.rr-plan-goal-tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18em), 1fr)); gap: 14px 32px; align-items: start; }
.rr-plan-range { height: auto; min-height: 62px; padding-bottom: 1.4em; }
.rr-plan-range-source { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.rr-plan-info { display: inline-grid; place-items: center; flex: none; width: 1.85em; height: 1.85em; min-width: 24px; min-height: 24px; padding: 0; border: 1px solid var(--color-tick); border-radius: 50%; background: transparent; color: var(--color-muted); font-family: var(--font-serif); font-size: 13px; font-weight: 600; line-height: 1; cursor: pointer; }
.rr-plan-info[aria-expanded="true"] { background: var(--color-well); color: var(--color-ink); }
.rr-plan-goal-form { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.rr-plan-goal-form h2 { margin: 0; }
.rr-plan-goal-inputs { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11em), 1fr)); gap: 12px 16px; align-items: start; }
@media (min-width: 1100px) { .rr-plan-goal-inputs > :has(> [role="group"]) { grid-column: span 2; } }
.rr-plan-goal-inputs :is(.rr-input, .rr-select) { width: 100%; min-width: 0; }
.rr-plan-goal-form small[data-tone="problem"], .rr-plan-goal-inputs small[data-tone="problem"] { color: var(--color-deep-heather); font-weight: 600; }
.rr-plan-conflict { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 16px 20px; box-shadow: inset 0 0 0 1.5px var(--color-deep-heather); }
.rr-plan-conflict:focus-visible, .rr-today-place:focus-visible { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-plan-generate { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rr-plan-dialog { width: min(920px, calc(100vw - 32px)); }
.rr-plan-difference { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.rr-plan-dialog .rr-dialog-actions { position: sticky; bottom: 0; margin: 0 -20px -20px; padding: 12px 20px; border-top: 1px solid var(--color-hairline); background: var(--color-surface); }
.rr-today-place:empty { position: absolute; width: 1px; height: 1px; }
.rr-today { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; padding: 16px 20px; }
.rr-today-rest { margin: 0; font-size: 15px; font-weight: 600; }
.rr-today-table { width: 100%; border-collapse: collapse; }
.rr-today-table :is(th, td) { padding: 8px 0 8px 14px; text-align: right; white-space: nowrap; font-size: 13px; line-height: 1.385; font-variant-numeric: var(--font-numeric); }
.rr-today-table :is(th, td):first-child { padding-left: 0; text-align: left; }
.rr-today-table thead th { padding-block: 0 6px; border-bottom: 1px solid var(--color-border); color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-today-table thead td { padding: 0; border-bottom: 1px solid var(--color-border); }
.rr-today-table :is(th, td):last-child { padding-right: 1px; }
.rr-today-table tbody tr + tr > * { border-top: 1px solid var(--color-hairline); }
.rr-today-name { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-weight: 600; }
.rr-today-table .rr-prep-mini { display: block; width: min(100%, 428px); height: auto; margin-top: 6px; }
.rr-today-reason { color: var(--color-muted); font-size: 12px; font-weight: 500; }
.rr-today-steps { max-width: 60em; margin: 6px 0 0; color: var(--color-muted); font-size: 12px; font-weight: 500; white-space: normal; }
.rr-today-facts { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 0; }
.rr-today-facts > div { display: grid; gap: 4px; }
.rr-today-facts dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-today-facts dd { margin: 0; font-size: 15px; font-weight: 600; font-variant-numeric: var(--font-numeric); }
.rr-today-run { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.rr-today-run + .rr-today-run { padding-top: 16px; border-top: 1px solid var(--color-hairline); }
.rr-today-run h3 { margin: 0; font-size: 17px; line-height: 1.3; }
.rr-today-run h3 a { color: inherit; }
.rr-today-run .rr-prep-mini { display: block; width: min(100%, 428px); height: auto; }
.rr-today-tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 22em), 1fr)); gap: 14px 40px; align-items: start; }
.rr-today-last { margin: 0; font-size: 12px; }
.rr-cal-lock { display: inline-flex; flex: none; align-self: center; color: var(--color-muted); }
.rr-cal-lock svg { width: 1em; height: 1em; }
.rr-rv-effect { padding: 12px 20px; }
.rr-plan-strip { min-width: max-content; }
.rr-plan-weeks { flex: 12 1 auto; min-width: max-content; }
.rr-plan-week, .rr-plan-race { min-width: 6.4em; font-size: 11px; }
.rr-plan-week-tag { width: 100%; contain: inline-size; text-align: center; }
.rr-plan-race { min-width: 8em; }
.rr-plan-phase { height: 2.2em; contain: inline-size; }
`;
