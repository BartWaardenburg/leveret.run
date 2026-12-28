/**
 * The rules of the watch on the homepage: the drawn Apple Watch of the hero,
 * and the black Run section. A narrow page shows the live screen without the
 * case.
 */

/** The typeface of the micro labels on the watch. */
const WATCH_LABEL =
  "color: var(--watch-label); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-weight: 600; text-transform: uppercase;";

const deviceRules = `
.rr-home-watch { position: relative; width: 466px; height: 558px; margin: 82px 54px 84px; }
.rr-home-watch > i { position: absolute; }
.rr-home-watch > [data-part^="band"] { left: 78px; width: 310px; height: 140px; background: linear-gradient(90deg, var(--watch-part-band-dark), var(--watch-part-band-light) 50%, var(--watch-part-band-dark)); }
.rr-home-watch > [data-part="band-top"] { top: -66px; border-radius: 44px 44px 0 0; }
.rr-home-watch > [data-part="band-bottom"] { top: 484px; border-radius: 0 0 44px 44px; }
.rr-home-watch > [data-part="action"] { top: 204px; left: -8px; width: 14px; height: 104px; border-radius: 6px; background: var(--watch-part-action); }
.rr-home-watch > :is([data-part="guard"], [data-part="crown"], [data-part="side"]) { background: linear-gradient(90deg, var(--watch-part-case-mid), var(--watch-part-case-dark)); }
.rr-home-watch > [data-part="guard"] { top: 148px; left: 452px; width: 30px; height: 250px; border-radius: 14px; }
.rr-home-watch > [data-part="crown"] { top: 172px; left: 474px; width: 20px; height: 98px; border-radius: 7px; }
.rr-home-watch > [data-part="side"] { top: 298px; left: 478px; width: 8px; height: 76px; border-radius: 4px; }
.rr-home-case { position: relative; width: 466px; height: 558px; padding: 10px; border-radius: 118px; background: linear-gradient(145deg, var(--watch-part-case-light), var(--watch-part-case-mid) 45%, var(--watch-part-case-dark)); box-shadow: 0 30px 60px -30px #1F1D1A66; }
.rr-home-glass { padding: 18px; border-radius: 108px; background: var(--watch-part-glass); }
`;

const screenRules = `
.rr-home-screen { width: 410px; height: 502px; padding: 30px 26px 26px; border-radius: 90px; background: var(--watch-ground); color: var(--color-surface); overflow: hidden; }
.rr-home-screen > svg { display: block; margin-top: 12px; }
.rr-home-screen-top { display: flex; align-items: center; justify-content: space-between; height: 30px; padding: 0 22px; }
.rr-home-screen-top small { ${WATCH_LABEL} font-size: 20px; line-height: 24px; }
.rr-home-screen-top time { font-size: 23px; font-weight: 500; line-height: 30px; opacity: 0.82; }
.rr-home-screen-main { display: flex; align-items: flex-end; justify-content: space-between; padding-top: 6px; }
.rr-home-screen-power { display: flex; align-items: baseline; color: var(--watch-over); }
.rr-home-screen-power b { font-size: 118px; font-weight: 800; letter-spacing: -0.03em; line-height: 116px; }
.rr-home-screen-power i { margin-left: 6px; font-size: 28px; font-weight: 600; }
.rr-home-screen-left { display: grid; justify-items: end; padding-bottom: 14px; }
.rr-home-screen-left b { font-size: 48px; font-weight: 700; letter-spacing: -0.02em; line-height: 48px; }
.rr-home-screen-left small { ${WATCH_LABEL} font-size: 17px; line-height: 22px; }
.rr-home-screen-state { display: flex; align-items: center; gap: 8px; height: 30px; margin-top: 10px; color: var(--watch-over); }
.rr-home-screen-state b { font-size: 22px; font-weight: 700; }
.rr-home-screen-state span { color: var(--watch-label); font-size: 22px; font-weight: 500; white-space: nowrap; }
.rr-home-screen-state > i { position: relative; flex: 1 1 0; height: 16px; margin-left: 6px; background: linear-gradient(color-mix(in srgb, var(--watch-in-target) 66%, transparent) 0 0) 51% 50% / 33% 8px no-repeat, linear-gradient(var(--watch-part-hairline) 0 0) 0 50% / 100% 4px no-repeat; }
.rr-home-screen-state > i::after { content: ""; position: absolute; left: 73%; width: 4px; height: 16px; border-radius: 2px; background: currentColor; }
.rr-home-screen-paces { display: grid; grid-template-columns: 1fr 1fr; margin-top: 18px; border-top: 1px solid var(--watch-part-hairline); border-bottom: 1px solid var(--watch-part-hairline); }
.rr-home-screen-paces > div { padding: 14px 0; }
.rr-home-screen-paces > div + div { padding-left: 16px; border-left: 1px solid var(--watch-part-hairline); }
.rr-home-screen :is(.rr-home-screen-paces, .rr-home-screen-foot) small { display: block; ${WATCH_LABEL} font-size: 17px; line-height: 22px; white-space: nowrap; }
.rr-home-screen-paces span { display: flex; align-items: baseline; gap: 4px; }
.rr-home-screen-paces b { font-size: 56px; letter-spacing: -0.02em; line-height: 58px; }
.rr-home-screen-paces i { color: var(--watch-label); font-size: 18px; font-weight: 500; }
.rr-home-screen-foot { display: grid; grid-template-columns: 110px 106px 1fr; padding-top: 14px; }
.rr-home-screen-foot small span { display: inline-flex; align-items: center; gap: 5px; }
.rr-home-screen-foot b { font-size: 36px; letter-spacing: -0.02em; line-height: 40px; }
`;

const runRules = `
.rr-home-run { gap: 56px; padding: 96px 48px; background: var(--watch-ground); }
.rr-home-run h2 { color: var(--color-surface); }
.rr-home-run :is(.rr-home-eyebrow, .rr-home-lede) { color: var(--watch-label); }
.rr-home-states { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }
.rr-home-state { display: grid; align-content: start; gap: 20px; padding-top: 24px; border-top: 1px solid var(--watch-part-hairline); }
.rr-home-state[data-tone="in"] { color: var(--watch-in-target); }
.rr-home-state[data-tone="over"] { color: var(--watch-over); }
.rr-home-state[data-tone="under"] { color: var(--watch-under); }
.rr-home-state-value { display: grid; padding: 12px; }
.rr-home-state-value b { font-size: 150px; font-weight: 800; letter-spacing: -0.03em; line-height: 128px; }
.rr-home-state-value small { ${WATCH_LABEL} order: -1; font-size: 20px; line-height: 24px; }
.rr-home-state-value small i { opacity: 0.6; }
.rr-home-state-status { display: grid; gap: 10px; max-width: 398px; padding: 14px; }
.rr-home-state-status p { display: flex; align-items: center; gap: 8px; }
.rr-home-state-status b { font-size: 24px; font-weight: 700; line-height: 28px; white-space: nowrap; }
.rr-home-state-status span { padding-left: 4px; color: var(--watch-label); font-size: 22px; font-weight: 500; line-height: 28px; opacity: 0.85; white-space: nowrap; }
.rr-home-lane { position: relative; height: 18px; background: linear-gradient(var(--watch-part-hairline) 0 0) 0 50% / 100% 2px no-repeat; }
.rr-home-lane i { position: absolute; }
.rr-home-lane i:first-child { top: 3px; left: 35.29%; width: 29.41%; height: 12px; border-radius: 3px; background: color-mix(in srgb, var(--watch-in-target) 22%, transparent); box-shadow: inset 0 0 0 1.5px color-mix(in srgb, var(--watch-in-target) 60%, transparent); }
.rr-home-lane i:last-child { top: 0; width: 6px; height: 18px; margin-left: -3px; border-radius: 3px; background: currentColor; box-shadow: 0 0 0 2px var(--watch-ground); }
`;

const narrowRules = `
@media (max-width: 1279px) {
  .rr-home-stage { background: var(--watch-ground); }
  .rr-home-watch { display: flex; justify-content: center; width: auto; height: auto; margin: 0; padding: 28px 0; }
  .rr-home-watch > i { display: none; }
  .rr-home-watch :is(.rr-home-case, .rr-home-glass) { width: auto; height: auto; padding: 0; border-radius: 0; background: none; box-shadow: none; }
  .rr-home-states { grid-template-columns: minmax(0, 1fr); gap: 0; }
  .rr-home-state { grid-template-columns: 300px minmax(0, 1fr); align-items: center; gap: 24px; padding: 20px 0; }
}

@media (max-width: 899px) {
  .rr-home-run { gap: 24px; }
}

@media (max-width: 767px) {
  .rr-home-state { grid-template-columns: minmax(0, 1fr); gap: 12px; }
}

@media (max-width: 560px) {
  .rr-home-watch { zoom: 0.85; }
  .rr-home-run { gap: 32px; padding: 56px 20px; }
  .rr-home-state:last-child { padding-bottom: 0; }
  .rr-home-state-value { zoom: 0.66; }
}

@media (max-width: 349px) {
  .rr-home-watch { zoom: 0.78; }
  .rr-home-state-status { padding: 14px 0; }
}
`;

/** The stylesheet of the watch drawings. */
export const watchStyle = `${deviceRules}${screenRules}${runRules}${narrowRules}`;
