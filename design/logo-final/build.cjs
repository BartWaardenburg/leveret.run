const fs = require('fs');
const rad = a => a * Math.PI / 180, f = n => (Math.round(n * 100) / 100).toString();
function geo(lanes, pad = .07) {
  const C = [0, 0], P = (r, a) => [r * Math.cos(rad(a)), -r * Math.sin(rad(a))], pts = [], out = [];
  for (const l of lanes) {
    const a = P(l.r, 0), b = P(l.r, l.to); pts.push([a[0] + l.w / 2, 0], [-l.r - l.w / 2, 0], [0, -l.r - l.w / 2]);
    const o = { ...l, a, b };
    if (l.ear) { const d = l.to + 90; o.t = [b[0] + l.ear * Math.cos(rad(d)), b[1] - l.ear * Math.sin(rad(d))]; pts.push([o.t[0] - l.w / 2, o.t[1] - l.w / 2], [o.t[0] + l.w / 2, o.t[1] + l.w / 2]); }
    out.push(o);
  }
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), w = x1 - x0, h = y1 - y0, d = Math.max(w, h) * (1 + 2 * pad);
  return { lanes: out, ox: x0 + w / 2 - d / 2, oy: y0 + h / 2 - d / 2, d };
}
function paths(g, S, cols, tx = 0, ty = 0, k = 1) {
  const s = S / g.d * k, X = p => f((p[0] - g.ox) * s + tx), Y = p => f((p[1] - g.oy) * s + ty);
  return g.lanes.map(l => { const r = f(l.r * s), w = f(l.w * s), c = cols[l.c];
    let p = `<path d="M${X(l.a)} ${Y(l.a)}A${r} ${r} 0 0 0 ${X(l.b)} ${Y(l.b)}" stroke="${c}" stroke-width="${w}"/>`;
    if (l.ear) p += `<path d="M${X(l.b)} ${Y(l.b)}L${X(l.t)} ${Y(l.t)}" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
    return p; }).join('\n  ');
}
const svg = (S, body, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" fill="none">\n  <title>Leveret</title>${extra}\n  ${body}\n</svg>\n`;
// Tuned master: heavy inner lane (back), two light lanes that leave the bend as ears. Equal 1.3 unit gaps.
const MASTER = geo([{ r: 19, w: 8.6, c: 0, to: 180 }, { r: 27, w: 4.8, c: 1, to: 66, ear: 33 }, { r: 33.1, w: 4.8, c: 2, to: 40, ear: 37 }]);
// Small cut for 32 px and below: two lanes, heavier, shorter ear.
const SMALL = geo([{ r: 19, w: 10.5, c: 0, to: 180 }, { r: 30.4, w: 8.6, c: 1, to: 50, ear: 29 }], .04);
const OLIVE = ['#37422A', '#6E7A4C', '#A9B187'], SAND = ['#F7EFE2', '#C2C6A6', '#8E976F'], ONE = ['currentColor', 'currentColor', 'currentColor'];
fs.writeFileSync('leveret-mark.svg', svg(64, paths(MASTER, 64, OLIVE)));
fs.writeFileSync('leveret-mark-on-dark.svg', svg(64, paths(MASTER, 64, SAND)));
fs.writeFileSync('leveret-mark-mono.svg', svg(64, paths(MASTER, 64, ONE)).replace('fill="none"', 'fill="none" color="#37422A"'));
fs.writeFileSync('leveret-mark-small.svg', svg(32, paths(SMALL, 32, OLIVE)));
const TINY = geo([{ r: 18, w: 12.5, c: 0, to: 180 }, { r: 31.2, w: 11, c: 1, to: 50, ear: 24 }], .02);
fs.writeFileSync('leveret-mark-16.svg', svg(16, paths(TINY, 16, OLIVE)));
fs.writeFileSync('favicon.svg', svg(32, paths(TINY, 32, ['var(--a)', 'var(--b)', 'var(--b)']), `\n  <style>svg{--a:#37422A;--b:#6E7A4C}@media(prefers-color-scheme:dark){svg{--a:#F7EFE2;--b:#B9B8A0}}</style>`));
fs.writeFileSync('app-icon.svg', svg(1024, `<rect width="1024" height="1024" fill="#37422A"/>\n  ` + paths(MASTER, 1024, SAND, 1024 * .06, 1024 * .06, .88)));
console.log(fs.readdirSync('.').join(' ')); console.log(fs.readFileSync('leveret-mark.svg', 'utf8'));
