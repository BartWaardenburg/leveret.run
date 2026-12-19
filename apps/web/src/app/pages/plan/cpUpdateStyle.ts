/**
 * The styles of the CP update card of the Plan page and of the bottom row
 * that holds it beside the Adapt plan card, from the "Plan Adaptation,
 * 12-Week Season & CP Consent" artboard of the Paper design.
 */

export const cpUpdateStyle = `
.rr-plan-bottom { display: flex; align-items: stretch; gap: 16px; }
.rr-plan-bottom > .rr-plan-adapt { flex: 1.35 1 0; min-width: 0; }
.rr-cp-update-slot { display: contents; }
.rr-cp-update-head { display: flex; align-items: center; justify-content: space-between; }
.rr-cp-update .rr-alert { margin: 0; }
.rr-cp-update { display: flex; flex: 1 1 0; flex-direction: column; gap: 14px; min-width: 0; padding: 16px 20px; }
.rr-cp-update-title { margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 24px; }
.rr-cp-update-values { display: grid; margin: 0; grid-auto-flow: column; grid-template-rows: auto auto; justify-content: start; column-gap: 28px; row-gap: 4px; }
.rr-cp-update-values dd { margin: 0; }
.rr-cp-update-new, .rr-cp-update-side { display: grid; grid-row: span 2; grid-template-rows: subgrid; align-items: baseline; }
.rr-cp-update-label { color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 14px; }
.rr-cp-update-value { color: var(--color-ink); font-size: 44px; font-weight: 700; letter-spacing: -0.03em; line-height: 46px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-update-value span { color: var(--color-muted); font-size: 20px; font-weight: 600; letter-spacing: 0; }
.rr-cp-update-current { color: var(--color-muted); font-size: 20px; font-weight: 600; line-height: 24px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-update-current[data-tone="up"] { color: var(--color-deep-olive); }
.rr-cp-update-efforts { display: flex; flex-direction: column; gap: 6px; }
.rr-cp-update-actions { display: flex; gap: 8px; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-cp-update-actions .rr-button { flex: 1 1 0; min-height: 36px; }
.rr-cp-update-actions .rr-button-quiet { font-weight: 600; box-shadow: var(--shadow-control); }
.rr-cp-update-zones { display: flex; flex-direction: column; gap: 6px; }
.rr-cp-zone-note { color: var(--color-muted); font-size: 12px; font-weight: 600; line-height: 16px; }

@media (max-width: 1120px) {
  .rr-plan-bottom { flex-direction: column; }
  .rr-plan-bottom > .rr-plan-adapt, .rr-cp-update { flex: none; }
}

@media (max-width: 560px) {
  .rr-cp-update-values { column-gap: 14px; justify-content: space-between; }
  .rr-cp-update-value { font-size: 32px; line-height: 36px; }
  .rr-cp-update-value span { font-size: 16px; }
  .rr-cp-update-current { font-size: 16px; }
  .rr-cp-update .rr-compare :is(th, td) { padding-left: 8px; }
  .rr-cp-update .rr-compare :is(th, td):first-child { padding-left: 0; }
  .rr-cp-update .rr-compare thead th { letter-spacing: 0.04em; }
}
`;
