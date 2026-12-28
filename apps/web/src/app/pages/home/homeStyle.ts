/**
 * The stylesheet of the homepage of a visitor. Every class starts with
 * `rr-home`. From 1280 px the sections have the columns of the wide Paper
 * board. Below it they stack, and below 900 px the short cards of the phone
 * board replace the builder and the streams.
 */
import { watchStyle } from "./watchStyle.ts";

/** The uppercase micro label. */
const MICRO =
  "font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 12px; text-transform: uppercase;";

const pageRules = `
.rr-home { color: var(--color-ink); }
.rr-home :is(h1, h2) { margin: 0; font-family: var(--font-serif); font-weight: 600; letter-spacing: -0.02em; }
.rr-home p { margin: 0; }
.rr-home b, .rr-home strong { font-weight: 600; }
.rr-home-drawing :is(i, small) { font-style: normal; }
.rr-home h1 { padding-top: 20px; font-size: 64px; line-height: 68px; }
.rr-home h2 { font-size: 44px; line-height: 48px; }
.rr-home-eyebrow { color: var(--color-label); font-size: 11px; font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 14px; text-transform: uppercase; }
.rr-home-lede { color: var(--color-muted); font-size: 15px; line-height: 24px; text-wrap: pretty; }

.rr-home-signin { position: relative; display: inline-flex; align-items: center; height: 34px; padding: 0 14px; border-radius: var(--radius-md); background: var(--color-surface); box-shadow: var(--shadow-control); color: var(--color-ink); font-size: 13px; font-weight: 500; line-height: 18px; text-decoration: none; }
.rr-home-signin::after { content: ""; position: absolute; inset: -5px 0; }
.rr-home-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 20px; }
.rr-home-primary { display: inline-flex; align-items: center; justify-content: center; gap: 10px; height: 44px; padding: 0 18px; border-radius: var(--radius-md); background: var(--color-deep-olive); box-shadow: var(--shadow-button); color: var(--color-paper); font-size: 15px; font-weight: 600; line-height: 20px; text-decoration: none; transition: background-color 120ms ease; }
.rr-home-primary:hover { background: var(--color-olive); }
.rr-home-link { display: inline-flex; align-items: center; min-height: 44px; color: var(--color-ink); font-size: 15px; font-weight: 500; line-height: 20px; text-decoration: underline 1px var(--color-tick); text-underline-offset: 4px; }

.rr-home-hero { display: grid; grid-template-columns: 640px 574px; grid-template-rows: auto 1fr; justify-content: space-between; padding: 24px 48px; }
.rr-home-copy { padding-top: 82px; }
.rr-home-copy .rr-home-lede { max-width: 520px; padding-top: 24px; font-size: 17px; line-height: 26px; }
.rr-home-copy .rr-home-actions { padding-top: 32px; }
.rr-home-stage { grid-column: 2; grid-row: 1 / 3; }
.rr-home-workout { padding-top: 88px; }
.rr-home-workout-head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; margin-bottom: 12px; font-size: 11px; letter-spacing: var(--tracking-micro); line-height: 14px; text-transform: uppercase; }
.rr-home-workout-head span { color: var(--color-label); font-weight: 500; }
.rr-home-workout > p { padding-top: 12px; color: var(--color-muted); font-size: 13px; line-height: 18px; }
.rr-home-timeline { position: relative; }
.rr-home-timeline > i { position: absolute; top: -5px; left: 67.9%; width: 2px; height: 30px; border-radius: 1px; background: var(--color-ink); box-shadow: 0 0 0 1.5px var(--color-ground); }
.rr-home-strip svg { display: block; width: 100%; height: auto; }
.rr-home-strip[data-layout="narrow"] { display: none; }
.rr-home-strip:is(.rr-home-plan *, .rr-home-result *) { display: block; max-width: 480px; }

.rr-home-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 24px 48px; }
.rr-home-head h2 { padding-top: 12px; }
.rr-home-head .rr-home-lede { flex: 0 1 468px; }
.rr-home-prepare, .rr-home-run, .rr-home-review { display: grid; grid-template-columns: minmax(0, 1fr); gap: 40px; }
.rr-home-prepare { margin: 0 48px; padding: 56px 0 96px; border-top: 1px solid var(--color-border); }
.rr-home-review { padding: 96px 48px; }

.rr-home-closing { display: flex; align-items: flex-end; justify-content: space-between; gap: 32px 48px; margin: 0 48px; padding: 72px 0; border-top: 1px solid var(--color-border); }
.rr-home-closing h2 { max-width: 620px; padding-top: 28px; }
.rr-home-closing svg { display: block; }
.rr-home-closing .rr-home-actions { flex-direction: row-reverse; }
.rr-home-closing .rr-home-actions + p { padding-top: 14px; color: var(--color-muted); font-size: 13px; line-height: 18px; text-align: right; }
.rr-home footer { display: flex; align-items: center; justify-content: space-between; min-height: 72px; margin: 0 48px; border-top: 1px solid var(--color-border); }
.rr-home footer .rr-onb-lockup { font-size: 17px; line-height: 24px; }
.rr-home footer > a { display: inline-flex; align-items: center; min-height: 44px; color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 18px; text-decoration: none; }
.rr-home footer > a:hover { text-decoration: underline; }
`;

const prepareRules = `
.rr-home-instruments { display: grid; grid-template-columns: minmax(0, 852fr) minmax(0, 468fr); align-items: start; gap: 24px; }
.rr-home-column { display: grid; gap: 12px; }
.rr-home-plan { display: none; }

.rr-home-builder { display: grid; gap: 14px; padding: 18px 20px; }
.rr-home-card-head { display: flex; align-items: center; gap: 12px; }
.rr-home-card-head > b, .rr-home-plan-head > b { font-family: var(--font-serif); font-size: 24px; letter-spacing: -0.02em; line-height: 28px; white-space: nowrap; }
.rr-home-card-head > span:nth-child(2) { flex: 1 1 auto; color: var(--color-muted); font-size: 12px; }
.rr-home-drawing .rr-button { min-height: 32px; font-size: 12px; }
.rr-home-drawing .rr-button-quiet { padding: 0 12px; }

.rr-home-chart { position: relative; padding: 26px 0 20px; }
.rr-home-chart > svg { display: block; width: 100%; height: auto; }
.rr-home-chart > :is(b, small, .rr-home-cp) { position: absolute; font-size: 11px; line-height: 14px; white-space: nowrap; }
.rr-home-chart > b { bottom: 28px; }
.rr-home-chart > small { bottom: 0; color: var(--color-label); transform: translateX(-50%); }
.rr-home-chart > small:first-of-type { transform: none; }
.rr-home-chart > small:last-of-type { transform: translateX(-100%); }
.rr-home-cp { top: 40px; right: 0; font-weight: 600; letter-spacing: var(--tracking-micro); text-transform: uppercase; }
.rr-home-bracket { position: absolute; top: 4px; display: flex; justify-content: center; height: 14px; border: solid var(--color-deep-olive); border-width: 1.5px 1.5px 0; border-radius: 4px 4px 0 0; }
.rr-home-bracket b { height: 18px; margin-top: -10px; padding: 0 8px; border-radius: 9px; background: var(--color-deep-olive); color: var(--color-paper); font-size: 11px; font-weight: 700; line-height: 18px; }

.rr-home-rows { display: grid; gap: 2px; }
.rr-home-row { display: grid; grid-template-columns: 18px 170px 96px 178px 56px 56px minmax(0, 1fr) 24px; align-items: center; column-gap: 10px; height: 38px; padding: 0 8px; border-radius: var(--radius-md); }
.rr-home-row[data-open="true"] { background: color-mix(in srgb, var(--color-olive) 7%, transparent); }
.rr-home-row-head { height: 26px; border-bottom: 1px solid var(--color-hairline); border-radius: 0; color: var(--color-label); ${MICRO} }
.rr-home-row-head span:nth-child(n + 5) { text-align: right; white-space: nowrap; }
.rr-home-row > strong { font-size: 13px; text-align: right; }
.rr-home-row[data-open="true"] > strong { color: var(--color-deep-olive); }
.rr-home-row > svg:last-child { justify-self: end; color: var(--color-label); }
.rr-home-row-note { padding-left: 16px; color: var(--color-muted); font-size: 11px; line-height: 14px; }
.rr-home-field { display: flex; align-items: center; gap: 8px; height: 28px; padding: 0 8px; border-radius: 6px; background: var(--color-surface); box-shadow: inset 0 0 0 1px #1F1D1A1F; color: var(--color-label); }
.rr-home-field[data-align="end"] { justify-content: flex-end; gap: 4px; }
.rr-home-field[data-focus="true"] { box-shadow: inset 0 0 0 1.5px var(--color-ink), 0 0 0 3px color-mix(in srgb, var(--color-olive) 20%, transparent); }
.rr-home-field i { width: 12px; height: 12px; border-radius: 3px; }
.rr-home-field b { flex: 1 1 auto; color: var(--color-ink); font-size: 12.5px; font-weight: 500; }
.rr-home-field[data-align="end"] b { flex: none; }
.rr-home-field small { font-size: 11px; }
.rr-home-range { display: grid; grid-template-columns: 64px 1fr 74px; align-items: center; justify-items: stretch; color: var(--color-muted); font-size: 12px; text-align: center; }
.rr-home-range .rr-home-field { text-align: left; }
.rr-home-repeat { display: grid; border-left: 2px solid var(--color-deep-olive); border-radius: 2px; }
.rr-home-repeat .rr-home-row { padding-left: 6px; }
.rr-home-repeat > p { display: flex; align-items: center; gap: 16px; height: 26px; padding: 0 6px; color: var(--color-muted); font-size: 11px; line-height: 14px; }
.rr-home-repeat > p b { height: 18px; margin-right: -8px; padding: 0 8px; border-radius: 9px; background: var(--color-deep-olive); color: var(--color-paper); font-weight: 700; line-height: 18px; }
.rr-home-add { display: flex; align-items: center; gap: 8px; height: 30px; padding: 0 36px; color: var(--color-deep-olive); font-size: 12px; }
.rr-home-add span { margin-left: 8px; color: var(--color-label); font-size: 11px; }

.rr-home-route { overflow: clip; }
.rr-home-map { display: grid; gap: 4px; padding: 10px 12px; border-bottom: 1px solid var(--color-hairline); background: var(--color-paper); }
.rr-home-map svg { display: block; width: 100%; height: auto; }
.rr-home-map p { display: flex; justify-content: space-between; gap: 12px; padding-top: 2px; color: var(--color-muted); font-size: 11px; line-height: 12px; }
.rr-home-map p span { display: inline-flex; align-items: center; gap: 6px; }
.rr-home-map i { width: 6px; height: 6px; border-radius: 3px; background: var(--color-deep-heather); }
.rr-home-map [data-mark="steep"] i { width: 12px; height: 3px; border-radius: 2px; background: var(--color-ochre); }
.rr-home-route-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.rr-home-route-head b { font-size: 15px; line-height: 18px; }
.rr-home-route-head p { display: flex; flex-wrap: wrap; align-items: center; gap: 0 16px; padding-top: 3px; color: var(--color-muted); font-size: 11.5px; line-height: 16px; }
.rr-home-route-head p svg { margin-right: -10px; }
.rr-home-tag { padding: 3px 8px; border-radius: var(--radius-full); background: var(--color-well); font-size: 11px; font-weight: 500; line-height: 14px; }
.rr-home-route .rr-prep-fact dd:not(.rr-prep-fact-detail) { font-weight: 600; letter-spacing: -0.01em; }
.rr-home-route-foot { display: flex; align-items: center; gap: 8px; padding-top: 12px; border-top: 1px solid var(--color-hairline); color: var(--color-label); font-size: 11px; line-height: 14px; }
.rr-home-route-foot > span:first-child { flex: 1 1 auto; }
.rr-home-planned { display: flex; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 14px 16px; }
.rr-home-planned p { display: grid; gap: 4px; }
.rr-home-planned b { font-size: 13px; font-weight: 500; line-height: 18px; }
.rr-home-planned > span { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; font-weight: 500; white-space: nowrap; }
.rr-home-planned i { width: 6px; height: 6px; border-radius: 3px; background: var(--color-olive); }

.rr-home-plan { gap: 12px; padding: 16px; }
.rr-home-plan-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.rr-home-plan-head > b { font-size: 20px; line-height: 26px; }
.rr-home-plan > p { margin-top: -8px; color: var(--color-muted); font-size: 13px; line-height: 18px; }
.rr-home-plan :is(th, td) { padding: 0 0 0 8px; font-size: 13px; line-height: 18px; text-align: right; white-space: nowrap; }
.rr-home-plan :is(th, td):first-child { padding-left: 0; text-align: left; }
.rr-home-plan thead th { height: 24px; color: var(--color-label); ${MICRO} }
.rr-home-plan tr { border-bottom: 1px solid var(--color-hairline); }
.rr-home-plan tbody tr { height: 36px; }
.rr-home-plan tbody tr:last-child { border-bottom: 0; }
.rr-home-plan [data-kind="work"] td:last-child { font-weight: 600; }
.rr-home-plan th i { display: inline-block; width: 10px; height: 10px; margin-right: 8px; border-radius: 2px; }
.rr-home-plan [data-kind="warmUp"] i { background: var(--step-warm-up); }
.rr-home-plan [data-kind="work"] i { background: var(--step-work); }
.rr-home-plan [data-kind="recovery"] i { background: var(--step-recovery); box-shadow: var(--shadow-field); }
.rr-home-plan [data-kind="coolDown"] i { background: var(--step-cool-down); }
`;

const reviewRules = `
.rr-home-review .rr-review { gap: 12px; }
.rr-home-review .rr-rv-compare tfoot { display: none; }
.rr-home-review .rr-rv-compare-rows tbody th { white-space: nowrap; }
.rr-home-review .rr-rv-compare { align-content: space-between; }
.rr-home-review .rr-rv-compare-head .rr-card-title { color: var(--color-label); font-weight: 500; }
.rr-home-review .rr-rv-streams-body { position: relative; }
.rr-home-crosshair { position: absolute; top: 0; bottom: 5.5%; width: 1px; background: var(--color-ink); }
.rr-home-readout { position: absolute; top: 76px; }
.rr-home-result { display: none; gap: 12px; padding: 16px; }
.rr-home-result-head { display: flex; align-items: center; justify-content: space-between; }
.rr-home-result > p { display: flex; flex-wrap: wrap; gap: 0 16px; color: var(--color-muted); font-size: 12px; line-height: 16px; }
`;

const narrowRules = `
@media (max-width: 1279px) {
  .rr-home-hero { grid-template-columns: minmax(0, 1fr); padding: 24px 0 0; }
  .rr-home-copy { padding: 40px 48px 0; }
  .rr-home-copy .rr-home-lede { max-width: 640px; }
  .rr-home-stage { grid-column: 1; grid-row: auto; margin-top: 40px; }
  .rr-home-workout { padding: 40px 48px 56px; }
  .rr-home-instruments { grid-template-columns: minmax(0, 1fr); }
}

@media (max-width: 1023px) {
  .rr-home-readout { transform: translateX(calc(-100% - 20px)); }
}

@media (max-width: 899px) {
  .rr-home-builder, .rr-home-review .rr-rv-gauge, .rr-home-review .rr-rv-grid, .rr-home-review .rr-rv-streams { display: none; }
  .rr-home-plan, .rr-home-result { display: grid; }
  .rr-home-review .rr-rv-readouts[data-layout] { grid-template-columns: minmax(0, 1fr); }
  .rr-home-head { flex-direction: column; align-items: flex-start; gap: 12px; }
  .rr-home-head .rr-home-lede { flex: none; }
  .rr-home-closing { flex-direction: column; align-items: flex-start; }
  .rr-home-closing .rr-home-actions { flex-direction: row; }
  .rr-home-closing .rr-home-actions + p { text-align: left; }
}

@media (max-width: 560px) {
  .rr-onb-frame[data-page="loading"] .rr-onb-main > .rr-muted { margin-inline: 20px; }
  .rr-onb-frame:is([data-page="home"], [data-page="loading"]) .rr-onb-bar { height: 56px; padding: 0 20px; }
  .rr-onb-frame:is([data-page="home"], [data-page="loading"]) .rr-onb-bar .rr-onb-lockup { position: relative; font-size: 18px; line-height: 24px; }
  .rr-onb-frame:is([data-page="home"], [data-page="loading"]) .rr-onb-bar .rr-onb-lockup::after { content: ""; position: absolute; inset: -10px 0; }
  .rr-onb-frame:is([data-page="home"], [data-page="loading"]) .rr-onb-bar .rr-onb-lockup svg { width: 24px; height: 24px; }
  .rr-home h1 { padding-top: 14px; font-size: 38px; line-height: 42px; }
  .rr-home h2 { font-size: 32px; line-height: 36px; }
  .rr-home-lede { line-height: 23px; }
  .rr-home-hero { padding: 0; }
  .rr-home-copy { padding: 28px 20px 0; }
  .rr-home-copy .rr-home-lede { padding-top: 16px; font-size: 16px; line-height: 24px; }
  .rr-home-copy .rr-home-actions { padding-top: 24px; }
  .rr-home-actions, .rr-home-closing .rr-home-actions { flex-direction: column; align-items: stretch; gap: 4px; }
  .rr-home-primary { height: 48px; font-size: 16px; }
  .rr-home-link { justify-content: center; }
  .rr-home-stage { margin-top: 20px; }
  .rr-home-workout { padding: 28px 20px 48px; }
  .rr-home-strip[data-layout="wide"] { display: none; }
  .rr-home-strip[data-layout="narrow"] { display: block; }
  .rr-home-prepare, .rr-home-run, .rr-home-review { gap: 24px; }
  .rr-home-prepare { margin: 0 20px; padding: 40px 0 56px; }
  .rr-home-review { padding: 56px 20px; }
  .rr-home-head { gap: 12px; }
  .rr-home-head h2 { padding-top: 10px; }
  .rr-home-route-foot { display: none; }
  .rr-home-planned { flex-direction: column; align-items: flex-start; }
  .rr-home-closing { align-items: stretch; gap: 20px; margin: 0 20px; padding: 48px 0; }
  .rr-home-closing h2 { padding-top: 20px; font-size: 30px; }
  .rr-home-closing svg { width: 48px; height: 48px; }
  .rr-home-closing .rr-home-primary svg { width: 16px; height: 16px; }
  .rr-home-closing .rr-home-actions + p { padding-top: 12px; text-align: center; }
  .rr-home footer { min-height: 64px; margin: 0 20px; }
}

@media (max-width: 389px) {
  .rr-home-plan :is(th, td) { padding-left: 6px; font-size: 12px; }
  .rr-home-plan th i { margin-right: 6px; }
}

@media (max-width: 349px) {
  .rr-home-plan { padding: 16px 12px; }
  .rr-home-plan :is(th, td) { font-size: 11px; }
}
`;

/** The stylesheet of the homepage. */
export const homeStyle = `${pageRules}${prepareRules}${watchStyle}${reviewRules}${narrowRules}`;
