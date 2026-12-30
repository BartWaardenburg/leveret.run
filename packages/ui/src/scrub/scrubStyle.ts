/** The style of the scrub cursor over a chart, a lane or an elevation strip. */
import { palette } from "@leveret/tokens/tokens";

/** The halo of a dot. */
const HALO = `color-mix(in srgb, ${palette.heather} 50%, transparent)`;

export const scrubStyle = `
.rr-scrub-host { position: relative; }
.rr-scrub { position: absolute; inset: 0; pointer-events: none; visibility: hidden; }
.rr-scrub[data-shown="true"] { visibility: visible; }
.rr-scrub-line, .rr-scrub-dot, .rr-scrub-chip { position: absolute; left: var(--rr-scrub-x); }
.rr-scrub-line { top: 0; width: 1.2px; margin-left: -0.6px; background: ${palette.deepHeather}; }
.rr-scrub-dot { width: 7px; height: 7px; box-sizing: border-box; border: 1.5px solid ${palette.surface}; border-radius: 50%; background: ${palette.deepHeather}; box-shadow: 0 0 0 3px ${HALO}; transform: translate(-50%, -50%); }
.rr-scrub-chip { height: 20px; padding: 0 7px; border-radius: 5px; background: ${palette.ink}; color: ${palette.paper}; font: 600 11px/20px var(--font-sans); font-variant-numeric: var(--font-numeric); white-space: nowrap; transform: translate(9px, -50%); }
.rr-scrub[data-side="left"] .rr-scrub-chip { transform: translate(calc(-100% - 9px), -50%); }
`;
