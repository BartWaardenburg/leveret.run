/**
 * The styles of the Fitness page, from the "Fitness and Critical Power"
 * artboard and the CP update card of the Paper design. Every rule sits
 * under `.rr-fit`, the root of the page, so no other page changes.
 */

/** The width of the column of the power duration card, in pixels. */
const SIDE_WIDTH = 436;

/**
 * The dark ochre of a new record in the Best Efforts strip, and the field of
 * the zone badge of the zone shift preview. White text on the ochre of the
 * Paper badge measures 3.2:1, so the badge uses this field at 6.1:1.
 */
const NEW_RECORD = "#7A5E24";

/** The pale ink of the previous power duration curve. */
const PREVIOUS_CURVE = "#1F1D1A42";

/** The olive tint behind the change of a new CP. */
const OLIVE_TINT = "#56633F1F";

export const fitnessStyle = `
.rr-fit-body { display: contents; }
.rr-ribbon-change[data-tone="up"] { color: var(--color-olive); }
.rr-ribbon-change[data-tone="down"] { color: var(--color-label); }
.rr-fit .rr-card-title { color: var(--color-ink); font-weight: 600; }
.rr-fit .rr-status, .rr-fit .rr-alert { margin: 0; }

.rr-fit-heroes { display: flex; min-height: 116px; }
.rr-fit-hero { display: flex; flex: 1 1 0; min-width: 0; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 14px 20px; border-right: 1px solid var(--color-hairline); }
.rr-fit-hero:last-child { border-right: 0; }
.rr-fit-hero-main { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.rr-fit-hero-label { display: flex; align-items: center; gap: 6px; }
.rr-fit-hero-number { display: flex; align-items: baseline; gap: 4px; }
.rr-fit-hero-value { color: var(--color-ink); font-size: 40px; font-weight: 600; letter-spacing: -0.03em; line-height: 40px; font-variant-numeric: var(--font-numeric); }
.rr-fit-hero-unit { color: var(--color-label); font-size: 13px; font-weight: 500; line-height: 16px; }
.rr-fit-hero-detail { color: var(--color-label); font-size: 11px; font-weight: 600; line-height: 13px; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-fit-hero-detail[data-tone="up"] { color: var(--color-olive); }
.rr-fit-hero-detail[data-tone="load"] { color: var(--color-deep-heather); }
.rr-fit-hero-spark { flex: none; padding-bottom: 2px; }
.rr-fit-hero-spark svg { display: block; }

.rr-fit-load { padding: 13px 16px 10px; }
.rr-fit-load-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-bottom: 10px; }
.rr-fit-load-title { display: flex; align-items: center; gap: 10px; }
.rr-fit-load-title .rr-micro { font-variant-numeric: var(--font-numeric); }
.rr-fit-load-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
.rr-fit-legend-item { display: inline-flex; align-items: center; gap: 6px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-swatch { display: inline-flex; flex: none; gap: 2px; }
.rr-fit-legend-item[data-series="load"] .rr-fit-swatch { width: 8px; height: 10px; border-radius: 2px; background: var(--color-line); }
.rr-fit-legend-item[data-series="fitness"] .rr-fit-swatch { width: 14px; height: 2.2px; background: var(--color-deep-olive); }
.rr-fit-legend-item[data-series="fatigue"] .rr-fit-swatch { width: 14px; height: 1.5px; background: var(--color-deep-heather); }
.rr-fit-swatch > i { display: block; width: 5px; height: 9px; border-radius: 1.5px; background: var(--color-olive); }
.rr-fit-swatch > i + i { background: var(--color-ochre); }
.rr-fit-chart-frame { min-width: 720px; }
.rr-fit-chart { display: block; width: 100%; height: auto; }

.rr-fit-row { display: flex; align-items: stretch; gap: 12px; }
.rr-fit-side { display: flex; flex: 0 0 ${SIDE_WIDTH}px; flex-direction: column; gap: 12px; min-width: 0; }

.rr-fit-history { flex: 1 1 auto; min-width: 0; overflow: clip; }
.rr-fit-history-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; padding: 0 18px; border-bottom: 1px solid var(--color-hairline); }
.rr-fit-legend { display: flex; align-items: center; gap: 8px; }
.rr-fit-legend-type { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: var(--radius-sm); font-size: 9px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-legend-type[data-type="test"], .rr-fit-type[data-type="test"] { background: var(--color-ink); color: var(--color-paper); }
.rr-fit-legend-type[data-type="auto"], .rr-fit-type[data-type="auto"] { background: var(--color-well); color: var(--color-muted); }
.rr-fit-legend-type[data-type="unknown"], .rr-fit-type[data-type="unknown"] { color: var(--color-muted); box-shadow: inset 0 0 0 1px var(--color-tick); }
.rr-fit-empty { margin: 0; padding: 14px 18px; }
.rr-fit-table { min-width: 720px; }
.rr-fit-table th { height: 34px; padding: 0 0 0 12px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: left; text-transform: uppercase; white-space: nowrap; }
.rr-fit-table td { height: 34px; padding: 0 0 0 12px; border-top: 1px solid var(--color-hairline); color: var(--color-ink); font-size: 12px; line-height: 14px; white-space: nowrap; }
.rr-fit-table th:first-child, .rr-fit-table td:first-child { padding-left: 18px; }
.rr-fit-table th:last-child, .rr-fit-table td:last-child { padding-right: 18px; }
.rr-fit-table .rr-num { text-align: right; }
.rr-fit-table .rr-strong { font-weight: 600; }
.rr-fit-table .rr-fit-soft { color: var(--color-muted); }
.rr-fit-col-type { width: 96px; }
.rr-fit-col-effort { width: 84px; }
.rr-fit-col-cp { width: 72px; }
.rr-fit-table th.rr-fit-col-range { width: 180px; text-align: center; }
.rr-fit-col-change { width: 76px; }
.rr-fit-range-cell { text-align: center; }
.rr-fit-range-cell svg { display: inline-block; vertical-align: middle; }
.rr-fit-date a { color: var(--color-ink); font-weight: 500; text-decoration: none; font-variant-numeric: var(--font-numeric); }
.rr-fit-date a:hover { text-decoration: underline; }
.rr-fit-table tr[data-newest="true"] td { background: var(--color-ground); }
.rr-fit-table tr[data-newest="true"] .rr-fit-date a { font-weight: 600; }
.rr-fit-change { font-weight: 600; }
.rr-fit-change[data-tone="up"] { color: var(--color-olive); }
.rr-fit-change[data-tone="down"] { color: var(--color-label); }
.rr-fit-table tbody tr:not(.rr-fit-why):hover td { background: #F7F5F0; }

.rr-fit-why td { height: auto; padding: 10px 18px; background: var(--color-ground); white-space: normal; }
.rr-fit-why-body { display: flex; align-items: flex-start; gap: 24px; }
.rr-fit-why-efforts { display: flex; flex: 1 1 0; flex-direction: column; gap: 6px; min-width: 0; }
.rr-fit-why-checks { display: flex; flex: 0 0 196px; flex-direction: column; gap: 6px; }
.rr-fit-effort-list { display: flex; flex-wrap: wrap; gap: 6px; }
.rr-fit-effort { display: inline-flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px; border-radius: 6px; background: var(--color-surface); box-shadow: inset 0 0 0 1px var(--color-border); white-space: nowrap; }
.rr-fit-effort-value { color: var(--color-ink); font-size: 11.5px; font-weight: 600; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-fit-effort-source { color: var(--color-label); font-size: 11px; font-weight: 500; line-height: 14px; }
.rr-fit-effort-role { color: var(--color-deep-olive); font-size: 9px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-effort[data-role="maintained"] .rr-fit-effort-role { color: var(--color-muted); }
.rr-fit-effort[data-role="dropped"] { background: transparent; }
.rr-fit-effort[data-role="dropped"] .rr-fit-effort-value { color: var(--color-label); text-decoration: line-through 1px; }
.rr-fit-effort[data-role="dropped"] .rr-fit-effort-role { color: var(--color-deep-heather); }
.rr-fit-checks { display: flex; align-items: center; gap: 12px; min-height: 24px; }
.rr-fit-check { display: inline-flex; align-items: center; gap: 4px; color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-fit-check svg { flex: none; }
.rr-fit-check[data-ok="false"] { color: var(--color-muted); }
.rr-fit-note { margin: 0; color: var(--color-muted); font-size: 11px; font-weight: 500; line-height: 14px; }

.rr-fit-pd { display: flex; flex: 1 1 auto; flex-direction: column; gap: 8px; padding: 13px 16px 12px; }
.rr-fit-pd-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.rr-fit-pd-legend { display: flex; align-items: center; gap: 12px; }
.rr-fit-pd-legend span { display: inline-flex; align-items: center; gap: 5px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-pd-legend i { display: block; width: 14px; height: 2px; background: var(--color-ink); }
.rr-fit-pd-legend [data-series="previous"] i { background: ${PREVIOUS_CURVE}; }
.rr-fit-pd-chart { display: block; width: 100%; height: auto; }
.rr-fit-model { display: flex; flex-direction: column; gap: 6px; margin-top: auto; padding-top: 10px; border-top: 1px solid var(--color-hairline); }
.rr-fit-model-line { display: flex; justify-content: space-between; gap: 12px; }
.rr-fit-model-value { color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-fit-model .rr-fit-note { font-size: 11.5px; line-height: 16px; }
.rr-fit-unfitted { display: flex; flex-direction: column; gap: 8px; }
.rr-fit-unfitted h3 { margin: 6px 0 0; color: var(--color-ink); font-size: 13px; font-weight: 600; line-height: 16px; }

.rr-fit-consent { display: flex; flex-direction: column; gap: 14px; padding: 16px 20px; }
.rr-fit-consent-title { margin: 0; font-family: var(--font-serif); font-size: 20px; font-weight: 600; letter-spacing: -0.01em; line-height: 24px; }
.rr-fit-consent-values { display: flex; align-items: flex-end; gap: 20px; }
.rr-fit-consent-new { display: flex; flex-direction: column; gap: 4px; }
.rr-fit-consent-label { color: var(--color-label); font-size: 12px; font-weight: 500; line-height: 14px; }
.rr-fit-consent-number { display: flex; align-items: baseline; gap: 10px; }
.rr-fit-consent-value { color: var(--color-ink); font-size: 44px; font-weight: 700; letter-spacing: -0.03em; line-height: 46px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-fit-consent-value span { color: var(--color-muted); font-size: 20px; font-weight: 600; letter-spacing: 0; }
.rr-fit-consent-delta { padding: 2px 8px; border-radius: var(--radius-full); background: ${OLIVE_TINT}; color: var(--color-deep-olive); font-size: 13px; font-weight: 700; line-height: 18px; font-variant-numeric: var(--font-numeric); }
.rr-fit-consent-delta[data-tone="down"] { background: var(--color-well); color: var(--color-muted); }
.rr-fit-consent-side { display: flex; flex-direction: column; gap: 4px; padding-left: 20px; border-left: 1px solid var(--color-border); }
.rr-fit-consent-new + .rr-fit-consent-side { margin-left: auto; }
.rr-fit-consent-current, .rr-fit-consent-wprime { color: var(--color-muted); font-size: 20px; font-weight: 600; line-height: 24px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-fit-consent-wprime { color: var(--color-ink); }
.rr-fit-consent-efforts { display: flex; flex-direction: column; gap: 6px; }
.rr-fit-consent-effort { display: flex; align-items: center; gap: 10px; padding: 7px 12px; border-bottom: 1px solid var(--color-hairline); }
.rr-fit-consent-effort:last-child { border-bottom: 0; }
.rr-fit-consent-effort[data-test="true"] { padding: 9px 12px; border-bottom: 0; border-radius: var(--radius-md); background: var(--color-ground); }
.rr-fit-consent-kind { flex: none; width: 38px; color: var(--color-label); font-size: 11px; font-weight: 600; line-height: 14px; }
.rr-fit-consent-effort[data-test="true"] .rr-fit-consent-kind { padding: 2px 0; border-radius: var(--radius-sm); background: var(--color-ink); color: var(--color-surface); font-weight: 700; text-align: center; }
.rr-fit-consent-effort-text { color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-fit-consent-effort[data-test="true"] .rr-fit-consent-effort-text { font-weight: 600; }
.rr-fit-consent-role { margin-left: auto; color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; }
.rr-fit-consent-actions { display: flex; gap: 8px; margin-top: auto; padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.rr-fit-consent-actions .rr-button { flex: 1 1 0; min-height: 36px; }
.rr-fit-consent-actions .rr-button-quiet { font-weight: 600; box-shadow: var(--shadow-control); }
.rr-fit-zone-shift { display: flex; flex-direction: column; gap: 6px; }
.rr-fit-zone-row { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--color-hairline); }
.rr-fit-zone-id { display: flex; flex: none; justify-content: center; width: 28px; padding: 2px 0; border-radius: 4px; background: ${NEW_RECORD}; color: var(--color-surface); font-size: 11px; font-weight: 700; line-height: 14px; }
.rr-fit-zone-from { color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-fit-zone-arrow { color: var(--color-tick); font-size: 13px; font-weight: 600; line-height: 18px; }
.rr-fit-zone-to { color: var(--color-ink); font-size: 13px; font-weight: 700; line-height: 18px; font-variant-numeric: var(--font-numeric); white-space: pre; }
.rr-fit-zone-note { color: var(--color-muted); font-size: 12px; font-weight: 600; line-height: 16px; }

.rr-fit-bests { display: flex; align-items: center; gap: 28px; min-height: 64px; padding: 0 18px; }
.rr-fit-bests-name { display: flex; flex: 0 0 148px; flex-direction: column; gap: 4px; }
.rr-fit-bests-list { display: flex; flex: 1 1 auto; align-items: center; min-width: 0; margin: 0; }
.rr-fit-best { display: flex; flex: 1 1 0; flex-direction: column; gap: 3px; min-width: 0; padding-left: 16px; border-left: 1px solid var(--color-hairline); }
.rr-fit-best-top { display: flex; align-items: baseline; gap: 8px; }
.rr-fit-best-label { color: var(--color-label); font-size: var(--text-micro); font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; white-space: nowrap; }
.rr-fit-best-value { color: var(--color-ink); font-size: 20px; font-weight: 600; letter-spacing: -0.02em; line-height: 24px; font-variant-numeric: var(--font-numeric); white-space: nowrap; }
.rr-fit-best-meta { overflow: hidden; color: var(--color-label); font-size: 11px; font-weight: 500; line-height: 14px; text-decoration: none; text-overflow: ellipsis; white-space: nowrap; }
a.rr-fit-best-meta:hover { color: var(--color-ink); text-decoration: underline; }
.rr-fit-best-meta[data-new="true"] { color: ${NEW_RECORD}; font-weight: 600; }
.rr-fit-bests .rr-tabs { flex: none; }

@media (max-width: 1180px) {
  .rr-fit-row { flex-direction: column; }
  .rr-fit-side { flex-basis: auto; flex-direction: row; flex-wrap: wrap; }
  .rr-fit-side > * { flex: 1 1 360px; }
  .rr-fit-bests { flex-wrap: wrap; padding: 14px 18px; }
  .rr-fit-bests-list { flex-basis: 100%; order: 3; flex-wrap: wrap; row-gap: 12px; }
}

@media (max-width: 860px) {
  .rr-fit-heroes { flex-wrap: wrap; }
  .rr-fit-hero { flex: 1 1 50%; border-bottom: 1px solid var(--color-hairline); }
  .rr-fit-hero:nth-child(2n) { border-right: 0; }
  .rr-fit-hero:nth-child(n + 3) { border-bottom: 0; }
  .rr-fit-hero-spark { display: none; }
  .rr-fit-why-body { flex-direction: column; gap: 12px; }
  .rr-fit-why-checks { flex-basis: auto; }
}

@media (max-width: 560px) {
  .rr-fit-hero { padding: 12px 14px; }
  .rr-fit-hero-value { font-size: 32px; line-height: 34px; }
  .rr-fit-consent-values { flex-wrap: wrap; }
  .rr-fit-consent-new { flex-basis: 100%; }
  .rr-fit-consent-new + .rr-fit-consent-side { margin-left: 0; padding-left: 0; border-left: 0; }
  .rr-fit-best { flex: 1 1 45%; }
  .rr-fit-bests-list > :nth-child(odd) { padding-left: 0; border-left: 0; }
}
`;
