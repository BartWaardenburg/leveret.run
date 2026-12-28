/**
 * The styles of the runs of today, from the Today boards of the Paper design.
 * A run is its own size container: a wide run has its largest table in a
 * second column, and a narrow run stacks all parts.
 */
export const todayStyle = `
.rr-today-runs { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 26em), 1fr)); gap: 33px 41px; overflow: clip; overflow-clip-margin: 6px; }
.rr-today-run { position: relative; display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; container-type: inline-size; }
.rr-today-run::before { content: ""; position: absolute; inset: 0 auto 0 -21px; width: 1px; background: var(--color-hairline); }
.rr-today-run::after { content: ""; position: absolute; inset: -17px 0 auto; height: 1px; background: var(--color-hairline); }
.rr-today-layout { display: grid; grid-template-columns: minmax(0, 1fr); grid-template-rows: repeat(3, auto) 1fr; gap: 12px; }
.rr-today-layout > * { min-width: 0; }
.rr-today-head { display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.rr-today-run h3 { margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.3; overflow-wrap: anywhere; }
.rr-today-run h3 a { min-width: 0; color: inherit; text-decoration-color: var(--color-tick); text-underline-offset: 4px; }
.rr-today-readouts { display: flex; flex-wrap: wrap; gap: 12px 32px; margin: 0; }
.rr-today-readouts > div { display: grid; gap: 4px; }
.rr-today-readouts dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-today-readouts dd { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.182; font-variant-numeric: var(--font-numeric); }
.rr-today-strip { display: flex; gap: 2px; height: 22px; }
.rr-today-strip i { display: grid; place-items: center; flex: 1 1 0; min-width: 0; overflow: hidden; border-radius: 3px; container-type: inline-size; color: var(--color-ink); font-size: 9px; font-style: normal; font-weight: 600; line-height: 11px; font-variant-numeric: var(--font-numeric); }
.rr-today-strip[data-dense="true"] { gap: 0; }
.rr-today-strip[data-dense="true"] i { border-radius: 0; }
.rr-today-strip i[data-kind="work"] { color: #FFFFFF; }
.rr-today-strip span { display: none; letter-spacing: 0.02em; text-transform: uppercase; white-space: nowrap; }
@container (min-width: 12px) { .rr-today-strip i[data-kind="work"] span { display: block; } }
@container (min-width: 92px) { .rr-today-strip span { display: block; } }
.rr-today-last { align-self: end; margin: 0; font-size: 12px; font-weight: 500; line-height: 1.333; }
.rr-today-run .rr-compare :is(th, td), .rr-plan-goal .rr-compare :is(th, td) { min-width: 56px; }
.rr-today-run .rr-compare tbody :is(th, td), .rr-plan-goal .rr-compare tbody :is(th, td) { padding-block: 7px; font-size: 13px; line-height: 18px; }
.rr-today-run .rr-compare thead th, .rr-plan-goal .rr-compare thead th { padding-top: 0; }
.rr-today-run .rr-compare tbody th, .rr-plan-goal .rr-compare tbody th { font-weight: 500; }
.rr-today-run .rr-compare :is(th, td):first-child { width: 100%; }
@container (min-width: 480px) {
  .rr-today-layout .rr-compare :is(th, td) { min-width: 96px; }
  .rr-today-layout .rr-compare :is(th, td)[data-text="true"] { min-width: 124px; }
}
@container (min-width: 600px) { .rr-today-run h3 { font-size: 22px; line-height: 1.182; } }
@container (min-width: 720px) {
  .rr-today-layout[data-steps="true"] { grid-template-columns: repeat(2, minmax(0, 1fr)); grid-template-rows: auto auto 1fr; gap: 14px 40px; }
  .rr-today-layout[data-steps="true"][data-mode="single"] { grid-template-areas: "head plan" "strip plan" "last plan"; }
  .rr-today-layout[data-steps="true"][data-mode="compare"] { grid-template-areas: "head measures" "strip measures" "plan measures" "last measures"; grid-template-rows: auto auto 1fr auto; }
  .rr-today-layout[data-steps="true"] > .rr-today-head { grid-area: head; gap: 14px; }
  .rr-today-layout[data-steps="true"] > .rr-today-strip { grid-area: strip; }
  .rr-today-layout[data-steps="true"] > .rr-today-measures { grid-area: measures; }
  .rr-today-layout[data-steps="true"] > .rr-today-plan { grid-area: plan; }
  .rr-today-layout[data-steps="true"] > .rr-today-last { grid-area: last; }
}
@media (max-width: 860px) { .rr-today { padding: 16px; } }
`;
