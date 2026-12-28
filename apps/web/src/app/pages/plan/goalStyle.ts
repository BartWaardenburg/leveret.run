/** The styles of the race page and of the row of the goal race, from the race boards of the Paper design. */
export const goalStyle = `
.rr-plan-head { align-items: center; }
.rr-plan-head .rr-plan-status { margin-left: auto; }
.rr-plan-nav { flex: none; flex-wrap: nowrap; }
.rr-plan-nav .rr-tab { display: inline-flex; flex: none; align-items: center; min-height: 30px; padding: 0 16px; font-size: 13px; line-height: 16px; text-decoration: none; }
.rr-plan-nav .rr-tab[aria-current="page"] { background: var(--color-surface); color: var(--color-ink); font-weight: 600; box-shadow: var(--shadow-thumb); }
.rr-plan-goal { container-type: inline-size; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; padding: 16px 20px; }
.rr-plan-goal-columns { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.rr-plan-goal-main { display: flex; flex-direction: column; min-width: 0; }
.rr-plan-goal-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "tags edit" "name name"; align-items: center; gap: 0 12px; }
.rr-plan-goal-head[data-goal="none"] { grid-template-areas: "name edit"; }
.rr-plan-goal-head > .rr-plan-goal-tags { grid-area: tags; flex-wrap: wrap; }
.rr-plan-goal-head > .rr-plan-goal-name { grid-area: name; }
.rr-plan-goal-head[data-goal="none"] > .rr-plan-goal-name { margin-top: 0; }
.rr-plan-goal-head > .rr-button { grid-area: edit; }
.rr-plan-goal-name h2 { min-width: 0; font-size: 20px; line-height: 1.3; overflow-wrap: anywhere; }
.rr-plan-goal-name span { font-size: 13px; line-height: 1.385; font-variant-numeric: var(--font-numeric); }
.rr-plan-goal .rr-plan-goal-stats { display: flex; gap: 12px 24px; margin: 14px 0 0; }
.rr-plan-goal .rr-plan-goal-stats > div { width: auto; }
.rr-plan-goal .rr-plan-goal-stats .rr-plan-goal-value { font-size: 22px; line-height: 1.182; font-variant-numeric: var(--font-numeric); }
.rr-plan-goal .rr-plan-goal-stats .rr-plan-goal-value[data-tone="in"] { color: var(--color-olive); }
.rr-plan-goal-main > .rr-plan-gap { margin-top: 14px; }
.rr-plan-goal-tables { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18em), 1fr)); gap: 14px 32px; align-content: start; align-items: start; min-width: 0; }
.rr-plan-range { height: auto; min-height: 62px; margin-top: 10px; padding-bottom: 1.4em; }
.rr-plan-range-source { display: flex; align-items: center; gap: 8px; margin-top: auto; padding-top: 8px; }
.rr-plan-range-source .rr-micro { color: var(--color-muted); font-size: 12px; letter-spacing: 0; line-height: 1.333; text-transform: none; }
@container (min-width: 600px) {
  .rr-plan-goal-head { grid-template-areas: "tags tags" "name edit"; }
  .rr-plan-goal-name h2 { font-size: 22px; line-height: 1.182; }
  .rr-plan-goal-name span { font-size: 15px; line-height: 1.733; }
  .rr-plan-goal .rr-plan-goal-stats { column-gap: 32px; }
  .rr-plan-goal .rr-plan-goal-stats .rr-plan-goal-value { font-size: 28px; line-height: 1.143; }
}
@container (min-width: 840px) { .rr-plan-goal-columns { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 40px; } }
.rr-race-row { display: flex; flex-wrap: wrap; align-items: center; gap: 12px 24px; padding: 12px 20px; }
.rr-race-row-name { display: flex; flex: 1 1 auto; flex-wrap: wrap; align-items: center; gap: 4px 10px; min-width: 0; }
.rr-race-row-name h2 { min-width: 0; margin: 0; font-family: var(--font-serif); font-size: 18px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.333; overflow-wrap: anywhere; }
.rr-race-row-date { color: var(--color-muted); font-size: 13px; font-weight: 500; line-height: 1.846; font-variant-numeric: var(--font-numeric); }
.rr-race-row-facts { display: flex; flex-wrap: wrap; gap: 12px 0; margin: 0; }
.rr-race-row-facts > div { display: grid; gap: 4px; padding: 0 20px; border-left: 1px solid var(--color-hairline); }
.rr-race-row-facts > div:last-child { padding-right: 0; }
.rr-race-row-facts dt { color: var(--color-label); font-size: var(--text-micro); font-weight: 500; letter-spacing: var(--tracking-micro); line-height: 1.2; text-transform: uppercase; }
.rr-race-row-facts dd { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.286; font-variant-numeric: var(--font-numeric); }
@media (max-width: 860px) {
  .rr-plan-head .rr-plan-status { order: 1; width: 100%; margin-left: 0; }
  .rr-plan-head .rr-plan-status[data-save="none"] { position: absolute; }
  .rr-plan-goal, .rr-race-row { padding-inline: 16px; }
  .rr-race-row-facts { flex: 1 1 100%; }
  .rr-race-row-facts > div { padding: 0 14px; }
  .rr-race-row-facts > div:first-child { padding-left: 0; border-left: 0; }
}
`;
