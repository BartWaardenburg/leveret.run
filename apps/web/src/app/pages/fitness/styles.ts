/**
 * The styles of the Fitness page, from the "Fitness and Critical Power"
 * artboard of the Paper design. Every rule sits
 * under `.rr-fit`, the root of the page, so no other page changes.
 */
import { CONTROL_EDGE } from "@leveret/tokens/tokens";
import { screenText } from "../../screenText.ts";

/** The width of the column of the power duration card, in pixels. */
const SIDE_WIDTH = 436;

/** The width of the load chart in the units of its view box. */
const LOAD_CHART_WIDTH = 1296;

/** The load chart below this width has room for fewer day labels, in pixels. */
const NARROW_CHART = 1100;

/** The dark ochre of a new record in the Best Efforts strip. */
const NEW_RECORD = "#7A5E24";

/** The pale ink of the previous power duration curve. */
const PREVIOUS_CURVE = "#1F1D1A42";

export const fitnessStyle = `
.rr-fit-body { display: contents; }
.rr-fit .rr-card-title { color: var(--color-ink); font-weight: 600; }

.rr-fit-heroes { display: flex; min-height: 116px; }
.rr-fit-hero { display: flex; flex: 1 1 0; min-width: 0; align-items: flex-end; justify-content: space-between; gap: 12px; padding: 14px 20px; border-right: 1px solid var(--color-hairline); }
.rr-fit-hero:last-child { border-right: 0; }
.rr-fit-hero-main { display: flex; flex: 0 0 auto; flex-direction: column; gap: 8px; max-width: 100%; }
.rr-fit-hero-label { display: flex; align-items: center; gap: 6px; }
.rr-fit-hero-number { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; }
.rr-fit-hero-value { color: var(--color-ink); font-size: 40px; font-weight: 600; letter-spacing: -0.03em; line-height: 40px; font-variant-numeric: var(--font-numeric); }
.rr-fit-hero-unit { color: var(--color-label); font-size: 13px; font-weight: 500; line-height: 16px; }
.rr-fit-hero-source { margin-left: 6px; color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 16px; }
.rr-fit-hero-detail { color: var(--color-label); font-size: 11px; font-weight: 600; line-height: 1.182; font-variant-numeric: var(--font-numeric); }
.rr-fit-hero-detail[data-tone="up"] { color: var(--color-olive); }
.rr-fit-hero-detail[data-tone="load"] { color: var(--color-deep-heather); }
.rr-fit-hero-spark { flex: 0 1 auto; min-width: 0; padding-bottom: 2px; }
.rr-fit-hero-spark svg { display: block; max-width: 100%; height: auto; }

.rr-fit-load { padding: 13px 16px 10px; }
.rr-fit-load-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px 16px; margin-bottom: 10px; }
.rr-fit-load-title { display: flex; align-items: center; gap: 10px; }
.rr-fit-load-title .rr-micro { font-variant-numeric: var(--font-numeric); }
.rr-fit-load-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; }
.rr-fit-legend-item { display: inline-flex; align-items: center; gap: 6px; color: var(--color-label); font-size: 11px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-swatch { display: inline-flex; flex: none; gap: 2px; }
.rr-fit-legend-item[data-series="load"] .rr-fit-swatch { width: 8px; height: 10px; border-radius: 2px; background: var(--color-line); box-shadow: inset 0 0 0 1px ${CONTROL_EDGE}; }
.rr-fit-legend-item[data-series="fitness"] .rr-fit-swatch { width: 14px; height: 2.2px; background: var(--color-deep-olive); }
.rr-fit-legend-item[data-series="fatigue"] .rr-fit-swatch { width: 14px; height: 1.5px; background: var(--color-deep-heather); }
.rr-fit-swatch > i { display: block; width: 5px; height: 9px; border-radius: 1.5px; background: var(--color-olive); }
.rr-fit-swatch > i + i { background: var(--color-ochre); }
.rr-fit-chart-frame { display: flex; min-width: 720px; container: load-chart / inline-size; }
.rr-fit-chart-frame text { font-size: ${screenText(LOAD_CHART_WIDTH)}; }
@container load-chart (width < ${NARROW_CHART}px) {
  .rr-fit-chart-frame text[data-tight] { display: none; }
}
.rr-fit-chart-frame svg { display: block; min-width: 0; height: auto; }
.rr-fit-chart-axis { position: sticky; left: 0; flex: 60 1 0; background: var(--color-surface); }
.rr-fit-chart { flex: 1236 1 0; }

.rr-fit-row { display: flex; align-items: stretch; gap: 12px; }
.rr-fit-side { display: flex; flex: 0 0 ${SIDE_WIDTH}px; flex-direction: column; gap: 12px; min-width: 0; }

.rr-fit-history { flex: 1 1 auto; min-width: 0; overflow: clip; }
.rr-fit-history > .rr-table-wrap:focus-visible { outline-offset: -2px !important; }
.rr-fit-history > .rr-table-wrap:last-child:focus-visible { border-radius: 0 0 var(--radius-lg) var(--radius-lg); }
.rr-fit-history-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 38px; padding: 0 18px; border-bottom: 1px solid var(--color-hairline); }
.rr-fit-legend { display: flex; flex: none; align-items: center; gap: 8px; }
.rr-fit-legend .rr-micro, .rr-fit-type { font-size: 11px; }
.rr-fit-legend-type { display: inline-flex; align-items: center; height: 16px; padding: 0 6px; border-radius: var(--radius-sm); font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-legend-type[data-type="test"], .rr-fit-type[data-type="test"] { background: var(--color-ink); color: var(--color-paper); }
.rr-fit-legend-type[data-type="auto"], .rr-fit-type[data-type="auto"] { background: var(--color-well); color: var(--color-muted); }
.rr-fit-legend-type[data-type="unknown"], .rr-fit-type[data-type="unknown"] { color: var(--color-muted); box-shadow: inset 0 0 0 1px var(--color-tick); }
.rr-fit-empty { margin: 0; padding: 14px 18px; }
.rr-fit-table { min-width: 720px; }
.rr-fit-table > thead > tr > th { height: 34px; padding: 0 0 0 12px; color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-align: left; text-transform: uppercase; white-space: nowrap; }
.rr-fit-table > tbody > tr > :is(th, td) { height: 34px; padding: 0 0 0 12px; border-top: 1px solid var(--color-hairline); color: var(--color-ink); font-size: 12px; font-weight: 400; line-height: 14px; text-align: left; white-space: nowrap; }
.rr-fit-table > thead > tr > th:first-child, .rr-fit-table > tbody > tr > :is(th, td):first-child { padding-left: 18px; }
.rr-fit-table > thead > tr > th:last-child, .rr-fit-table > tbody > tr > :is(th, td):last-child { padding-right: 18px; }
.rr-fit-table > * > tr > .rr-num { text-align: right; }
.rr-fit-table > * > tr > .rr-strong { font-weight: 600; }
.rr-fit-table .rr-fit-soft { color: var(--color-muted); }
.rr-fit-col-type { width: 96px; }
.rr-fit-col-effort { width: 84px; }
.rr-fit-col-cp { width: 72px; }
.rr-fit-table > thead > tr > th.rr-fit-col-range { width: 180px; text-align: center; }
.rr-fit-col-change { width: 76px; }
.rr-fit-table > * > tr > .rr-fit-range-cell { text-align: center; }
.rr-fit-range-cell svg { display: inline-block; vertical-align: middle; }
.rr-fit-date a { color: var(--color-ink); font-weight: 500; text-decoration: none; font-variant-numeric: var(--font-numeric); }
.rr-fit-date a:hover { text-decoration: underline; }
.rr-fit-table tr[data-newest="true"] :is(th, td) { background: var(--color-ground); }
.rr-fit-table tr[data-newest="true"] .rr-fit-date a { font-weight: 600; }
.rr-fit-table > * > tr > .rr-fit-change { font-weight: 600; }
.rr-fit-change[data-tone="up"] { color: var(--color-olive); }
.rr-fit-change[data-tone="down"] { color: var(--color-label); }
.rr-fit-table tbody tr:not(.rr-fit-why):hover :is(th, td) { background: #F7F5F0; }

.rr-fit-table > tbody > .rr-fit-why > td { height: auto; padding: 10px 18px; background: var(--color-ground); white-space: normal; }
.rr-fit-why-body { display: flex; align-items: flex-start; gap: 24px; }
.rr-fit-why-efforts { display: flex; flex: 1 1 0; flex-direction: column; gap: 6px; min-width: 0; }
.rr-fit-why-checks { display: flex; flex: 0 0 196px; flex-direction: column; gap: 6px; }
.rr-fit-checks { display: flex; align-items: center; gap: 12px; min-height: 24px; }
.rr-fit-check { display: inline-flex; align-items: center; gap: 4px; color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-fit-check svg { flex: none; }
.rr-fit-check[data-ok="false"] { color: var(--color-muted); }
.rr-fit-prediction { padding: 12px 18px; border-top: 1px solid var(--color-hairline); }

.rr-fit-pd { display: flex; flex: 1 1 auto; flex-direction: column; gap: 8px; padding: 13px 16px 12px; }
.rr-fit-pd-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.rr-fit-pd-legend { display: flex; align-items: center; gap: 12px; }
.rr-fit-pd-legend span { display: inline-flex; align-items: center; gap: 5px; color: var(--color-label); font-size: 11px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase; }
.rr-fit-pd-legend i { display: block; width: 14px; height: 2px; background: var(--color-ink); }
.rr-fit-pd-legend [data-series="previous"] i { background: ${PREVIOUS_CURVE}; }
.rr-fit-pd-plot { container-type: inline-size; }
.rr-fit-pd-chart { display: block; width: 100%; height: auto; }
.rr-fit-pd-chart text { font-size: ${screenText(404)}; }
.rr-fit-model { display: flex; flex-direction: column; gap: 6px; margin: auto 0 0; padding-top: 10px; border-top: 1px solid var(--color-hairline); }
.rr-fit-model-line { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; }
.rr-fit-model-value { margin: 0; color: var(--color-ink); font-size: 12px; font-weight: 600; line-height: 14px; font-variant-numeric: var(--font-numeric); }
.rr-fit-start { container: start-cp / inline-size; }
.rr-fit-start-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 44px; padding: 0 24px; border-bottom: 1px solid var(--color-hairline); }
.rr-fit-start > .rr-banner { margin: 16px 24px 0; }
.rr-fit-ways { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.rr-fit-ways > * + * { border-left: 1px solid var(--color-hairline); }
.rr-fit-way { display: flex; flex-direction: column; justify-content: space-between; gap: 20px; height: 100%; padding: 24px; }
.rr-fit-way-body { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; }
.rr-fit-way-body:has(> .rr-table-wrap) { gap: 12px; }
.rr-fit-way-head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 12px; }
.rr-fit-way-head h3 { margin: 0; font-size: 15px; line-height: 20px; }
.rr-fit-way-head span { color: var(--color-muted); font-size: 12px; font-weight: 500; line-height: 16px; font-variant-numeric: var(--font-numeric); }
.rr-fit-way-fields { display: flex; flex-wrap: wrap; align-items: start; gap: 12px 16px; }
.rr-fit-way .rr-field { font-size: 12px; line-height: 16px; }
.rr-fit-way .rr-input { width: 132px; padding: 0 10px; font-variant-numeric: var(--font-numeric); }
.rr-fit-way .rr-tabs { display: inline-flex; flex-wrap: nowrap; height: 34px; box-shadow: inset 0 0 0 1px ${CONTROL_EDGE}; }
.rr-fit-way .rr-tabs[data-wrong] { box-shadow: var(--shadow-field-error); }
.rr-fit-way .rr-tabs { justify-self: start; }
.rr-fit-way .rr-tab { display: inline-flex; flex: none; align-items: center; gap: 6px; padding: 0 16px; font-size: 13px; line-height: 16px; }
.rr-fit-way .rr-tab[aria-pressed="true"] { padding: 0 14px; box-shadow: 0 1px 2px #1F1D1A33, 0 0 0 0.5px #1F1D1A29; }
.rr-fit-way .rr-tab svg { stroke-width: 3.2; }
.rr-fit-way-action { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; min-height: 34px; }
.rr-fit-way-action p { margin: 0; font-size: 13px; }
.rr-fit-way-action p:empty { display: none; }
.rr-fit-way-action .rr-form-alert { flex-basis: 100%; }
.rr-fit-way-action .rr-skeleton { width: 150px; height: 34px; }
.rr-fit-way-date { display: grid; gap: 4px; margin: 0; }
.rr-fit-way-date dd { margin: 0; color: var(--color-ink); font-size: 22px; font-weight: 600; letter-spacing: -0.02em; line-height: 26px; font-variant-numeric: var(--font-numeric); }
.rr-fit-way .rr-compare { table-layout: fixed; }
.rr-fit-way .rr-compare :is(th, td) { height: 30px; padding: 0; overflow: hidden; font-size: 13px; line-height: 18px; text-overflow: ellipsis; }
.rr-fit-way .rr-compare thead th { height: 24px; font-size: var(--text-micro); line-height: 12px; }
.rr-fit-way .rr-compare thead th:first-child { width: 96px; }
.rr-fit-way .rr-compare thead th:last-child { width: 72px; }
.rr-fit-way .rr-table-wrap { container: efforts / inline-size; }
@container efforts (width < 310px) {
  .rr-fit-way .rr-compare thead th:is(:first-child, :last-child) { width: 60px; }
}
.rr-fit-way .rr-compare td:not([data-strong]) { font-weight: 400; }
.rr-fit-way .rr-compare a { color: inherit; text-decoration: none; }
.rr-fit-way .rr-compare a:hover { text-decoration: underline; }
.rr-fit-way .rr-compare a:focus-visible { outline-offset: -2px; }
@container start-cp (width < 960px) {
  .rr-fit-start-head { padding: 0 16px; }
  .rr-fit-start > .rr-banner { margin: 16px 16px 0; }
  .rr-fit-ways { grid-template-columns: minmax(0, 1fr); }
  .rr-fit-ways > * + * { border-top: 1px solid var(--color-hairline); border-left: 0; }
  .rr-fit-way { gap: 16px; padding: 16px; }
  .rr-fit-way-action > :is(.rr-button, .rr-skeleton) { width: 100%; min-height: 40px; }
}
.rr-fit-start-refusal { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin: 0; padding-top: 8px; border-top: 1px solid var(--color-hairline); font-size: 12px; font-weight: 600; }

.rr-fit-bests { display: flex; align-items: center; gap: 28px; min-height: 64px; padding: 8px 18px; }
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

/* A phone shows the load chart at its own size. */
@media (max-width: 760px) {
  .rr-fit-chart-frame { min-width: ${LOAD_CHART_WIDTH}px; }
}

@media (max-width: 560px) {
  .rr-fit-why-efforts .rr-compare :is(th, td) { padding-left: 8px; }
  .rr-fit-why-efforts .rr-compare :is(th, td):first-child { padding-left: 0; }
  .rr-fit-why-efforts .rr-compare thead th { letter-spacing: 0.04em; }
  .rr-fit-hero { padding: 12px 14px; }
  .rr-fit-hero-value { font-size: 32px; line-height: 34px; }
  .rr-fit-best { flex: 1 1 45%; }
  .rr-fit-best-top { flex-wrap: wrap; row-gap: 0; }
  .rr-fit-bests-list > :nth-child(odd) { padding-left: 0; border-left: 0; }
}
`;
