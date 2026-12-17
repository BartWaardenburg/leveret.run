/**
 * The styles of the CP update card of the Plan page and of the bottom row
 * that holds it beside the Adapt plan card, from the "Plan Adaptation,
 * 12-Week Season & CP Consent" artboard of the Paper design.
 */

/** The olive tint behind the change of a new CP. */
const OLIVE_TINT = "#56633F1F";

/**
 * The field of the zone badge. White text on the ochre of the Paper badge
 * measures 3.2:1, so the badge uses the dark ochre of the Paper design,
 * which measures 6.1:1.
 */
const ZONE_FIELD = "#7A5E24";

export const cpUpdateStyle = `
.rr-plan-bottom { display: flex; align-items: stretch; gap: 16px; }
.rr-plan-bottom > .rr-plan-adapt { flex: 1.35 1 0; min-width: 0; }
.rr-cp-update-slot { display: contents; }
.rr-cp-update-head { display: flex; align-items: center; justify-content: space-between; }
.rr-cp-update .rr-alert { margin: 0; }
.rr-cp-update { display: flex; flex: 1 1 0; flex-direction: column; gap: 14px; min-width: 0; padding: 16px 20px; }
.rr-cp-update-title { margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 24px; }
.rr-cp-update-values { display: flex; align-items: flex-end; gap: 20px; }
.rr-cp-update-new { display: flex; flex-direction: column; gap: 4px; }
.rr-cp-update-label { color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 14px; }
.rr-cp-update-number { display: flex; align-items: baseline; gap: 10px; }
.rr-cp-update-value { color: var(--color-ink); font-size: 44px; font-weight: 700; letter-spacing: -0.03em; line-height: 46px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-update-value span { color: var(--color-muted); font-size: 20px; font-weight: 600; letter-spacing: 0; }
.rr-cp-update-delta { padding: 2px 8px; border-radius: var(--radius-full); background: ${OLIVE_TINT}; color: var(--color-deep-olive); font-size: 13px; font-weight: 700; line-height: 18px; font-variant-numeric: var(--font-numeric); }
.rr-cp-update-delta[data-tone="down"] { background: var(--color-well); color: var(--color-muted); }
.rr-cp-update-side { display: flex; flex-direction: column; gap: 4px; padding-left: 20px; border-left: 1px solid var(--color-border); }
.rr-cp-update-new + .rr-cp-update-side { margin-left: auto; }
.rr-cp-update-current, .rr-cp-update-wprime { color: var(--color-muted); font-size: 20px; font-weight: 600; line-height: 24px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-update-wprime { color: var(--color-ink); }
.rr-cp-update-efforts { display: flex; flex-direction: column; gap: 6px; }
.rr-cp-update-effort { display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-bottom: 1px solid var(--color-hairline); }
.rr-cp-update-effort:last-child { border-bottom: 0; }
.rr-cp-update-effort[data-test="true"] { padding: 9px 12px; border-bottom: 0; border-radius: var(--radius-md); background: var(--color-ground); }
.rr-cp-update-kind { flex: none; width: 38px; color: var(--color-label); font-size: 11px; font-weight: 600; line-height: 14px; }
.rr-cp-update-effort[data-test="true"] .rr-cp-update-kind { padding: 2px 0; border-radius: var(--radius-sm); background: var(--color-ink); color: var(--color-surface); font-weight: 700; text-align: center; }
.rr-cp-update-effort-text { color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-update-effort[data-test="true"] .rr-cp-update-effort-text { font-weight: 600; }
.rr-cp-update-role { margin-left: auto; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-cp-update-actions { display: flex; gap: 8px; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-cp-update-actions .rr-button { flex: 1 1 0; min-height: 36px; }
.rr-cp-update-actions .rr-button-quiet { font-weight: 600; box-shadow: var(--shadow-control); }
.rr-cp-update-zones { display: flex; flex-direction: column; gap: 6px; }
.rr-cp-zone-row { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-cp-zone-id { display: flex; flex: none; justify-content: center; width: 28px; padding: 2px 0; border-radius: 4px; background: ${ZONE_FIELD}; color: var(--color-surface); font-size: 11px; font-weight: 700; line-height: 14px; }
.rr-cp-zone-from { color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-zone-arrow { color: var(--color-tick); font-size: 13px; font-weight: 600; line-height: 18px; }
.rr-cp-zone-to { color: var(--color-ink); font-size: 13px; font-weight: 700; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-cp-zone-note { color: var(--color-muted); font-size: 12px; font-weight: 600; line-height: 16px; }

@media (max-width: 1120px) {
  .rr-plan-bottom { flex-direction: column; }
  .rr-plan-bottom > .rr-plan-adapt, .rr-cp-update { flex: none; }
}

@media (max-width: 560px) {
  .rr-cp-update-values { flex-wrap: wrap; }
  .rr-cp-update-new { flex-basis: 100%; }
  .rr-cp-update-new + .rr-cp-update-side { margin-left: 0; padding-left: 0; border-left: 0; }
}
`;
