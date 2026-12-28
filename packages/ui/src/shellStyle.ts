/**
 * The classes of the frame of a page: the workspace header, and the top bar
 * with its menu that takes the place of the icon rail on a narrow screen. The
 * values come from the "Workspace header" boards of the Paper design.
 * `reedRhythmStyle` in `./styles.ts` appends this sheet.
 */

/** The height of the workspace header on a wide screen, in pixels. */
export const HEADER_HEIGHT = 48;

/** The height of the top bar on a narrow screen, in pixels. */
export const BAR_HEIGHT = 52;

/** The width that the mark takes at the start of the top bar, and the menu button at its end, in pixels. */
const BAR_START = 48;
const BAR_END = 58;

/** The chevron between a section and its page, in the `tick` colour. */
const CHEVRON =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12'%3E%3Cpath d='M4.5 2.5 8 6l-3.5 3.5' fill='none' stroke='%23B9B0A2' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\")";

/** The rules of the frame on each screen. */
export const shellStyle = `
.rr-workspace-header { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; justify-content: space-between; gap: 28px; height: ${HEADER_HEIGHT}px; padding: 0 28px; background: var(--color-surface); border-bottom: 1px solid var(--color-border); color: var(--color-muted); font-size: 13px; line-height: 18px; white-space: nowrap; }
.rr-workspace-header :is(p, ol, dl, dd) { margin: 0; padding: 0; }
.rr-workspace-place { display: flex; flex: 0 1 auto; align-items: center; gap: 12px; min-width: 0; max-width: 60%; }
.rr-workspace-place > nav { min-width: 0; }
.rr-workspace-place ol { display: flex; align-items: center; list-style: none; }
.rr-workspace-section { flex: none; font-weight: 500; }
p.rr-workspace-section { color: var(--color-ink); font-weight: 600; }
.rr-workspace-section a { display: inline-block; padding: 3px 0; color: inherit; text-decoration: underline 1px var(--color-tick); text-underline-offset: 3px; }
.rr-workspace-section a:hover { color: var(--color-ink); text-decoration-color: currentColor; }
.rr-workspace-page { min-width: 0; padding-left: 28px; overflow: hidden; background: ${CHEVRON} no-repeat 8px center; color: var(--color-ink); font-weight: 600; text-overflow: ellipsis; }
.rr-workspace-detail { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
/* The detail gives up its width before the breadcrumb does. */
.rr-workspace-place > nav:has(+ .rr-workspace-detail) { flex: none; }
.rr-workspace-detail + .rr-workspace-note { margin-left: -8px; }
.rr-workspace-note { flex: none; font-variant-numeric: var(--font-numeric); }
/* A readout that does not fit goes to the next line, which the header does not show. */
.rr-workspace-header dl { display: flex; flex: 1 1 0; flex-wrap: wrap; justify-content: flex-end; gap: 18px 28px; min-width: 0; height: 18px; overflow: hidden; font-variant-numeric: var(--font-numeric); }
.rr-workspace-header dl > div { display: flex; gap: 4px; min-width: 0; max-width: 100%; }
/* A readout wider than the space shortens its label, so its value stays whole. */
.rr-workspace-header dt { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.rr-workspace-header dd { flex: none; color: var(--color-ink); font-weight: 600; }
.rr-workspace-header [data-cell="service"] dd { color: var(--color-deep-heather); }
.rr-workspace-sync { display: flex; flex: none; align-items: center; gap: 6px; font-weight: 500; }
.rr-workspace-sync::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--color-deep-heather); }
.rr-workspace-sync[data-state="Saving"]::before { background: var(--color-ochre); }
.rr-rail-menu { display: flex; flex: 1 1 auto; flex-direction: column; align-items: center; width: 100%; }
.rr-rail-toggle, .rr-rail-scrim { display: none; }
`;

/** The rules of the frame on a narrow screen: one bar with the mark, the header and the menu button. */
export const narrowShellStyle = `
  .rr-shell { display: block; }
  .rr-rail { height: ${BAR_HEIGHT}px; flex-direction: row; justify-content: space-between; gap: 0; padding: 0 10px 0 9px; border-right: 0; border-bottom: 1px solid var(--color-hairline); }
  .rr-brand { width: 36px; height: 40px; margin: 0; }
  .rr-brand svg { width: 22px; height: 22px; }
  .rr-rail-toggle { display: grid; place-items: center; width: 40px; height: 40px; padding: 0; border: 0; border-radius: 9px; background: transparent; color: var(--color-ink); }
  .rr-rail-toggle:is(:hover, [aria-expanded="true"]) { background: var(--color-rail-active); }
  .rr-rail-menu { position: absolute; top: calc(100% + 1px); right: 0; left: 0; display: none; align-items: stretch; gap: 4px; width: auto; max-height: calc(100dvh - ${BAR_HEIGHT}px); padding: 8px; overflow-y: auto; background: var(--color-surface); border-bottom: 1px solid var(--color-border); box-shadow: 0 12px 24px -12px #1F1D1A33; }
  .rr-rail-menu[data-open="true"] { display: flex; }
  .rr-rail-menu[data-open="true"] ~ .rr-rail-scrim { position: fixed; inset: ${BAR_HEIGHT}px 0 0; z-index: -1; display: block; }
  .rr-nav ul { gap: 4px; }
  .rr-nav a, .rr-rail-action { display: flex; align-items: center; justify-content: flex-start; gap: 12px; width: 100%; height: 44px; padding: 0 12px; font-size: 15px; font-weight: 500; }
  .rr-rail-foot { display: grid; justify-items: stretch; gap: 4px; margin: 0; padding-top: 4px; border-top: 1px solid var(--color-hairline); }
  .rr-rail-menu .rr-rail-tip { position: static; padding: 0; background: none; color: var(--color-ink); font-size: 15px; line-height: 20px; opacity: 1 !important; transform: none !important; }
  .rr-brand .rr-rail-tip { left: 0; top: 0; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); transform: none !important; }
  .rr-rail-alert { position: static; width: auto; margin-top: 4px; }
  .rr-workspace-header { z-index: 11; gap: 16px; height: ${BAR_HEIGHT}px; margin: -${BAR_HEIGHT}px ${BAR_END}px 0 ${BAR_START}px; padding: 0; background: none; border: 0; pointer-events: none; }
  .rr-workspace-header a { pointer-events: auto; }
  .rr-workspace-section, p.rr-workspace-section { color: var(--color-ink); font-family: var(--font-serif); font-size: 18px; font-weight: 600; line-height: 22px; }
  .rr-workspace-page { position: absolute; width: 1px; height: 1px; padding: 0; clip-path: inset(50%); }
  .rr-workspace-detail, .rr-workspace-note { display: none; }
  .rr-workspace-header dl { gap: 18px 16px; }
`;

/** The rules of the frame on a phone, where the state of the sync takes the place of the readouts. */
export const phoneShellStyle = `
  .rr-workspace-header:has(.rr-workspace-sync) dl { display: none; }
`;
