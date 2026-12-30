// Writes every Leveret logo file from one set of numbers. Run `node build.cjs` in this folder.
// The mark is three filled tracks: an inner arch, and two outer tracks that leave the bend as hare ears.
// Each cut has its own grid: the master on 64, the small cut on 24 (for 20 to 39 px), the micro cut on 16.
const fs = require('fs');
const path = require('path');

const rad = (a) => (a * Math.PI) / 180;
const f = (n) => (Math.round(n * 100) / 100).toString();
const P = (cx, cy, r, a) => [cx + r * Math.cos(rad(a)), cy - r * Math.sin(rad(a))];
const pt = (p) => `${f(p[0])} ${f(p[1])}`;

// The inner arch: a half ring that stands on the baseline.
const arch = ({ cx, base, ri, ro }) => ({
  d: `M${f(cx + ro)} ${f(base)}A${f(ro)} ${f(ro)} 0 0 0 ${f(cx - ro)} ${f(base)}L${f(cx - ri)} ${f(base)}A${f(ri)} ${f(ri)} 0 0 1 ${f(cx + ri)} ${f(base)}Z`,
  pts: [[cx + ro, base], [cx - ro, base], [cx, base - ro]],
});

// An ear track: a ring segment from the baseline to angle a1, then a straight tangent ear with a round tip.
// clamp keeps the round tip inside the box (x >= clamp and y >= clamp).
const lane = ({ cx, base, ri, ro, a1, ear: want, clamp }) => {
  const w = ro - ri;
  const r = (ro + ri) / 2;
  const dir = [-Math.sin(rad(a1)), -Math.cos(rad(a1))];
  const n = [Math.cos(rad(a1)), -Math.sin(rad(a1))];
  const b = P(cx, base, r, a1);
  const ear = clamp === undefined ? want : Math.min(want, (b[0] - w / 2 - clamp) / -dir[0], (b[1] - w / 2 - clamp) / -dir[1]);
  const T = [b[0] + ear * dir[0], b[1] + ear * dir[1]];
  const To = [T[0] + (n[0] * w) / 2, T[1] + (n[1] * w) / 2];
  const Ti = [T[0] - (n[0] * w) / 2, T[1] - (n[1] * w) / 2];
  const eo = P(cx, base, ro, a1);
  const ei = P(cx, base, ri, a1);
  const d = `M${f(cx + ro)} ${f(base)}A${f(ro)} ${f(ro)} 0 0 0 ${pt(eo)}L${pt(To)}A${f(w / 2)} ${f(w / 2)} 0 0 0 ${pt(Ti)}L${pt(ei)}A${f(ri)} ${f(ri)} 0 0 1 ${f(cx + ri)} ${f(base)}Z`;
  return { d, pts: [[cx + ro, base], [cx + ri, base], [T[0] - w / 2, T[1] - w / 2], [T[0] + w / 2, T[1] + w / 2], eo, ei] };
};

// hole: inner radius of the arch. aw: arch width. g1, g2: gaps. w1, w2: track widths.
// a1, a2: the angles where the ears leave the bend. e1, e2: ear lengths. at: arch centre and baseline.
const three = (s) => (cx, base) => {
  const r0o = s.hole + s.aw;
  const r1i = r0o + s.g1;
  const r1o = r1i + s.w1;
  const r2i = r1o + s.g2;
  const r2o = r2i + s.w2;
  return [
    { shape: arch({ cx, base, ri: s.hole, ro: r0o }), c: 0 },
    { shape: lane({ cx, base, ri: r1i, ro: r1o, a1: s.a1, ear: s.e1, clamp: s.clamp }), c: 1 },
    { shape: lane({ cx, base, ri: r2i, ro: r2o, a1: s.a2, ear: s.e2, clamp: s.clamp }), c: 2 },
  ];
};

const bbox = (parts) => {
  const xs = parts.flatMap((p) => p.shape.pts.map((q) => q[0]));
  const ys = parts.flatMap((p) => p.shape.pts.map((q) => q[1]));
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};

const mark = (size, s) => {
  const make = three(s);
  const b = bbox(make(0, 0));
  const cx = s.at ? s.at[0] : (size - (b.x1 - b.x0)) / 2 - b.x0;
  const base = s.at ? s.at[1] : (size - (b.y1 - b.y0)) / 2 - b.y0;
  const parts = make(cx, base);
  return { size, parts, bbox: bbox(parts) };
};

// The master is scaled so that its longest side fills the 64 box, less `pad` on each side.
const fitMaster = (s, pad = 2) => {
  const b = bbox(three(s)(0, 0));
  const k = (64 - 2 * pad) / Math.max(b.x1 - b.x0, b.y1 - b.y0);
  return Object.fromEntries(Object.entries(s).map(([key, v]) => [key, ['a1', 'a2'].includes(key) ? v : v * k]));
};

const MASTER = mark(64, fitMaster({ hole: 9.2, aw: 10.8, g1: 3.2, w1: 6.8, g2: 3.2, w2: 6.8, a1: 66, a2: 40, e1: 32.5, e2: 35.5 }));
const SMALL = mark(24, { hole: 3, aw: 4, g1: 1.5, w1: 3.5, g2: 1.5, w2: 3.5, a1: 66, a2: 40, e1: 30, e2: 30, at: [7, 24], clamp: 0 });
const MICRO = mark(16, { hole: 1, aw: 3, g1: 1.5, w1: 2, g2: 1.5, w2: 2, a1: 66, a2: 40, e1: 30, e2: 30, at: [5, 16], clamp: 0 });

// Palettes from the inner arch to the outer track.
const LIGHT = ['#37422A', '#56633F', '#6E7A4C'];
const DARK = ['#FCF7EE', '#DCE8B8', '#B6D47A'];
const ONE = ['currentColor', 'currentColor', 'currentColor'];
const OLIVE = '#37422A';

const paths = (m, pal) => m.parts.map((p) => `<path d="${p.shape.d}" fill="${pal[p.c]}"/>`).join('\n  ');
const svg = (size, body, { attrs = '', extra = '' } = {}) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" fill="none"${attrs}>\n  <title>Leveret</title>${extra}\n  ${body}\n</svg>\n`;

// The ground of the light Leveret Heath map, which `pnpm tokens:write` writes from the design tokens.
const MAP_STYLE = path.join(__dirname, '../../apps/ios/Leveret/Resources/leveret-map-style-light.json');
const HEATH = JSON.parse(fs.readFileSync(MAP_STYLE, 'utf8')).layers.find((l) => l.id === 'background').paint['background-color'];

// The app icon: the master on a square ground, scaled so that its longest side is `fill` of the tile.
// iOS and watchOS apply their own mask, so the tile stays square. Without a ground, iOS draws its own.
const appIcon = (m, pal, ground, fill) => {
  const S = 1024;
  const b = m.bbox;
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  const k = (S * fill) / Math.max(bw, bh);
  const tx = (S - bw * k) / 2 - b.x0 * k;
  const ty = (S - bh * k) / 2 - b.y0 * k;
  const body = paths(m, pal).replaceAll('\n  ', '\n    ');
  const tile = ground ? `<rect width="${S}" height="${S}" fill="${ground}"/>\n  ` : '';
  return svg(S, `${tile}<g transform="translate(${f(tx)} ${f(ty)}) scale(${f(k * 1000) / 1000})">\n    ${body}\n  </g>`);
};

const FAVICON_STYLE = `\n  <style>svg{--a:${LIGHT[0]};--b:${LIGHT[1]};--c:${LIGHT[2]}}@media(prefers-color-scheme:dark){svg{--a:${DARK[0]};--b:${DARK[1]};--c:${DARK[2]}}}</style>`;

const out = (name, text) => fs.writeFileSync(path.join(__dirname, name), text);
out('leveret-mark.svg', svg(64, paths(MASTER, LIGHT)));
out('leveret-mark-on-dark.svg', svg(64, paths(MASTER, DARK)));
out('leveret-mark-mono.svg', svg(64, paths(MASTER, ONE), { attrs: ` color="${OLIVE}"` }));
out('leveret-mark-small.svg', svg(24, paths(SMALL, LIGHT)));
out('leveret-mark-16.svg', svg(16, paths(MICRO, LIGHT)));
out('favicon.svg', svg(16, paths(MICRO, ['var(--a)', 'var(--b)', 'var(--c)']), { extra: FAVICON_STYLE }));
// iOS tints the light parts of the tinted icon, so its palette is grey.
const GREY = ['#FFFFFF', '#D6D6D6', '#ADADAD'];
out('app-icon.svg', appIcon(MASTER, LIGHT, HEATH, 0.66));
out('app-icon-dark.svg', appIcon(MASTER, DARK, null, 0.66));
out('app-icon-tinted.svg', appIcon(MASTER, GREY, null, 0.66));
// The watch masks the icon to a circle, so the mark is smaller.
out('app-icon-watch.svg', appIcon(MASTER, LIGHT, HEATH, 0.56));
