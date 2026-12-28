/**
 * The styles of the race plan, from the board of the race power plan in the
 * Paper design. The focus ring of the split table is on its card, because the
 * sticky first column covers a ring inside the table.
 */
export const raceStyle = `
.rr-plan-splits { overflow: clip; }
.rr-plan-splits > .rr-table-wrap:focus-visible { outline: none !important; }
.rr-plan-splits:has(> .rr-table-wrap:focus-visible) { outline: 2px solid var(--color-olive); outline-offset: 2px; }
.rr-plan-splits-head { display: flex; align-items: center; min-height: 38px; padding: 0.6em 18px; border-bottom: 1px solid var(--color-hairline); }
.rr-plan-splits-head h2, .rr-race-splits-title { margin: 0; color: var(--color-ink); font-size: var(--text-micro); font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-plan-splits-head + :not(.rr-race-facts) { border-top: 0; }
.rr-race-splits-title { padding: 14px 18px 8px; border-top: 1px solid var(--color-hairline); }
.rr-race-splits-title span { color: var(--color-muted); font-variant-numeric: var(--font-numeric); }
.rr-race-loading { padding: 18px; }
.rr-race-facts { display: flex; flex-wrap: wrap; margin: 0; overflow: hidden; }
.rr-race-facts > div { display: flex; flex: 1 1 auto; flex-direction: column; gap: 5px; min-width: 0; margin-left: -1px; padding: 14px 18px; border-left: 1px solid var(--color-hairline); }
.rr-race-facts dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-race-facts dd { margin: 0; color: var(--color-muted); font-size: 14px; font-weight: 500; line-height: 1.429; font-variant-numeric: var(--font-numeric); overflow-wrap: anywhere; }
.rr-race-facts b { margin-right: 6px; color: var(--color-ink); font-weight: 600; }
.rr-race-facts dd[data-tone="fuel"]::before { content: ""; display: inline-block; width: 3px; height: 12px; margin-right: 8px; border-radius: 1px; background: var(--color-ochre); vertical-align: -1px; }
.rr-race-facts dd[data-tone="over"] b { color: var(--color-deep-heather); font-weight: 600; }
.rr-race-against { padding: 4px 18px 14px; border-top: 1px solid var(--color-hairline); }
.rr-race-against .rr-compare { max-width: 460px; }
.rr-race-against .rr-compare thead th { padding-top: 10px; }
.rr-race-chart { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; margin: 0; padding: 14px 18px 18px; border-top: 1px solid var(--color-hairline); }
.rr-race-gel { display: inline-block; flex: none; width: 3px; height: 12px; border-radius: 1px; }
.rr-race-plot { position: relative; height: 220px; margin: 1.4em 10px 1.6em 2.6em; color: var(--color-label); font-size: 11px; line-height: 1.2; font-variant-numeric: var(--font-numeric); }
.rr-race-plot svg { display: block; width: 100%; height: 100%; }
.rr-race-plot svg * { vector-effect: non-scaling-stroke; }
.rr-race-plot > span { position: absolute; white-space: nowrap; }
.rr-race-unit { bottom: calc(100% + 4px); left: -2.6em; font-weight: 600; }
.rr-race-level { right: calc(100% + 8px); transform: translateY(-50%); }
.rr-race-mark { top: calc(100% + 5px); transform: translateX(-50%); }
.rr-race-axis { top: calc(100% + 5px); right: calc(100% + 8px); font-weight: 600; }
.rr-plan-split-table { width: max-content; min-width: 100%; }
.rr-plan-split-table :is(th, td) { padding: 0 18px 0 0; text-align: left; white-space: nowrap; }
.rr-plan-split-table :is(th, td):first-child { position: sticky; left: 0; z-index: 1; padding-left: 18px; background: var(--color-surface); }
.rr-plan-split-table :is(th, td):last-child { padding-right: 18px; }
.rr-plan-split-table .rr-num { text-align: right; }
.rr-plan-split-table thead th { height: 32px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-plan-split-table tbody > tr > * { height: 40px; border-top: 1px solid var(--color-hairline); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 1.231; font-variant-numeric: var(--font-numeric); }
.rr-plan-split-table tfoot > tr > * { height: 42px; border-top: 1px solid var(--color-border); color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 1.231; font-variant-numeric: var(--font-numeric); }
.rr-plan-split-table tfoot > tr > :is(th, td):is(:first-child, *) { background: var(--color-ground); }
.rr-plan-split-table :is(tbody th, .rr-plan-power, .rr-plan-total, .rr-plan-balance) { font-weight: 600; }
.rr-plan-split-table :is(tbody, tfoot) .rr-plan-share { color: var(--color-muted); font-size: 12px; font-weight: 500; }
.rr-plan-split-table tfoot .rr-plan-total { font-size: 14px; font-weight: 700; }
.rr-plan-split-table tr[data-over="true"] th::before { content: ""; display: inline-block; width: 3px; height: 14px; margin-right: 8px; border-radius: 1px; background: var(--color-deep-heather); vertical-align: -2px; }
.rr-plan-split-table tr[data-over="true"] :is(.rr-plan-power, .rr-plan-share) { color: var(--color-deep-heather); font-weight: 600; }
.rr-plan-gel { display: inline-flex; align-items: center; gap: 5px; color: #7A5E24; font-size: 11px; font-weight: 600; line-height: 1.273; }
.rr-plan-gel::before { content: ""; width: 3px; height: 10px; border-radius: 1px; background: var(--color-ochre); }
.rr-plan-gel + .rr-plan-gel { margin-left: 10px; }
.rr-race-bar { display: inline-block; width: 120px; height: 4px; margin-right: 10px; border-radius: 2px; background: var(--color-well); vertical-align: 3px; }
.rr-race-bar i { display: block; height: 100%; border-radius: 2px; background: var(--color-olive); }
.rr-race-left { display: inline-block; min-width: 2.4em; }
@media (max-width: 640px) {
  .rr-race-facts > div { flex-basis: 100%; flex-direction: row; justify-content: space-between; gap: 16px; padding-block: 10px; }
  .rr-race-facts > div + div { border-top: 1px solid var(--color-hairline); }
  .rr-race-facts dt { flex: none; line-height: 20px; }
  .rr-race-facts dd { text-align: right; }
  .rr-race-plot { height: 180px; }
  .rr-race-bar { width: 48px; }
}
`;
