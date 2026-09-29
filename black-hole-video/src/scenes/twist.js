import {C, text, clamp, easeOut, easeBack, lerp, card, rng, line, bar, rrect} from '../gfx.js';

const X = 460, BW = 1000, BY = 560;
export function render(ctx, s) {
  const {t} = s;
  // L0 glitch
  const gA = s.win(0, 1, 0.2, 0.3);
  if (gA > 0) {
    const j = Math.sin(t * 37) * 8;
    text(ctx, 'a mistake', 960 + j, 540, {size: 120, font: 'Display Heavy', color: 'rgba(255,60,90,0.7)', alpha: gA});
    text(ctx, 'a mistake', 960 - j, 540, {size: 120, font: 'Display Heavy', color: 'rgba(60,200,255,0.7)', alpha: gA});
    text(ctx, 'a mistake', 960, 540, {size: 120, font: 'Display Heavy', color: C.ink, alpha: gA});
  }
  // L1-L2 ceiling
  const cA = s.win(1, 3);
  const upA = s.win(6, 7);
  if (cA > 0 || upA > 0) {
    const a = Math.max(cA, upA);
    const v = 73.3 * s.e(1, 1.4, 0.5);
    const H = 600, base = 900, x = 960 - 110;
    if (upA <= 0) {
      rrect(ctx, x, base - H, 220, H, 16); ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = 'rgba(255,255,255,0.05)'; ctx.fill(); ctx.restore();
      const h = (v / 100) * H;
      rrect(ctx, x, base - h, 220, h, 16); ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = C.p1; ctx.shadowColor = C.p1; ctx.shadowBlur = 30; ctx.fill(); ctx.restore();
      text(ctx, `${v.toFixed(1)}%`, 960, base - h - 50, {size: 64, font: 'Display Heavy', alpha: a});
      text(ctx, 'perfect moves found', 960, base + 50, {size: 32, color: C.dim, alpha: a});
    } else {
      // same 600 positions, bug fixed, only thinking time varies
      [['1.5 seconds', 77.5, 6.5], ['5 seconds', 84.0, 9], ['no clock', 96.2, 11]].forEach(([l, pct, d], k) => {
        const bx = 560 + k * 400 - 90;
        const g = easeOut(clamp((t - s.at(6) - d) / 1.2));
        rrect(ctx, bx, base - H, 180, H, 16); ctx.save(); ctx.globalAlpha = upA; ctx.fillStyle = 'rgba(255,255,255,0.05)'; ctx.fill(); ctx.restore();
        const h = (pct / 100) * H * g;
        if (h > 0) { rrect(ctx, bx, base - h, 180, h, 16); ctx.save(); ctx.globalAlpha = upA; ctx.fillStyle = C.good; ctx.shadowColor = C.good; ctx.shadowBlur = 24; ctx.fill(); ctx.restore(); }
        text(ctx, `${(pct * g).toFixed(1)}%`, bx + 90, base - h - 45, {size: 52, font: 'Display Heavy', alpha: upA * clamp(g * 4)});
        text(ctx, l, bx + 90, base + 50, {size: 34, color: C.ink, alpha: upA});
      });
    }
    // ceiling line + crack
    const cy = base - 0.733 * H - 10;
    const crack = Math.max(s.e(2, 0.4), upA > 0 ? 1 : 0);
    const shatter = upA > 0 ? easeOut(clamp((t - s.at(6) - 2.5) / 1.2)) : 0;
    if (shatter < 1) {
      const r = rng(2);
      for (let i = 0; i < 12; i++) {
        const x1 = 560 + i * 67, x2 = x1 + 67;
        const dy = crack * (r() - 0.5) * 30 + shatter * (200 + r() * 300);
        const rot = crack * (r() - 0.5) * 0.15;
        ctx.save(); ctx.globalAlpha = a * (1 - shatter);
        ctx.translate((x1 + x2) / 2, cy + dy); ctx.rotate(rot + shatter * (r() - 0.5));
        ctx.fillStyle = C.bad; ctx.fillRect(-33, -5, 66, 10);
        ctx.restore();
      }
      text(ctx, 'THE CEILING', 1400, cy, {size: 36, spacing: 6, color: C.bad, align: 'left', alpha: a * (1 - shatter) * (1 - 0.5 * crack * (upA > 0 ? 1 : 0))});
      ['more training', 'bigger network'].forEach((l, k) => {
        const p = ((t - s.at(1) - 5 - k * 1.3) % 2.6) / 1.3;
        if (t < s.at(1) + 5 || cA <= 0 || s.t > s.at(2)) return;
        const y = lerp(base, cy + 20, Math.sin(Math.PI * clamp(p) / 2));
        text(ctx, `↑ ${l}`, 560 + k * 600 + 80, y, {size: 30, color: C.ink, alpha: cA * clamp(1 - Math.abs(p - 1))});
      });
    }
    if (s.t > s.at(2) && upA <= 0) text(ctx, 'It wasn\'t.', 960, 150, {size: 70, font: 'Display Heavy', alpha: cA * s.e(2, 0.3)});
    if (upA > 0) text(ctx, 'same 600 positions · bug fixed · only the thinking time changes', 960, 150, {size: 40, alpha: upA * s.e(6, 0.5, 4)});
  }
  // L3-L5 bug cards
  const bA = s.win(3, 6);
  if (bA > 0) {
    const bugs = [
      ['PROBLEM 1', 'picked the lucky move', 3],
      ['PROBLEM 2', 'a time limit that didn\'t work', 4],
      ['PROBLEM 3', 'too few test positions', 5],
    ];
    bugs.forEach(([tag, name, li], k) => {
      const a = s.e(li, 0.5) * bA;
      const active = s.t >= s.at(li) && (li === 5 || s.t < s.at(li + 1));
      const x = 120 + k * 580, y = 140;
      card(ctx, x, y, 520, 800, {alpha: a * (active ? 1 : 0.55), stroke: active ? C.bad : undefined});
      text(ctx, tag, x + 40, y + 60, {size: 28, spacing: 6, color: C.bad, align: 'left', alpha: a});
      text(ctx, name, x + 40, y + 115, {size: 38, font: 'Display Bold', align: 'left', alpha: a, maxWidth: 450});
      ctx.save(); ctx.globalAlpha *= a; ctx.translate(x + 260, y + 470);
      [curse, clock, dots][k](ctx, s, li);
      ctx.restore();
    });
  }
  // L7 paired bars
  const pA = s.win(7, 9);
  if (pA > 0) {
    text(ctx, '5 seconds per move, like in the app', 960, 250, {size: 42, alpha: pA});
    [['before', 84.0, C.p1], ['retrained', 89.0, C.good]].forEach(([l, v, col], k) => {
      const g = s.e(7, 1, 1 + k * 1.5);
      const y = 420 + k * 170;
      text(ctx, l, X - 30, y + 30, {size: 36, align: 'right', color: C.dim, alpha: pA});
      bar(ctx, X, y, BW, 60, (v / 100) * g, col, {alpha: pA});
      text(ctx, `${(v * g).toFixed(1)}%`, X + BW + 30, y + 30, {size: 48, font: 'Rounded Bold', align: 'left', alpha: pA});
    });
    text(ctx, 'where they disagreed: new right 52 times, old right 22', 960, 860, {size: 36, color: C.ink, alpha: pA * s.e(8, 0.5, 0.3)});
  }
  // L8 ruler
  const rA = s.win(9, null);
  if (rA > 0) {
    const x0 = 360, w = 1200, y = 520;
    rrect(ctx, x0, y, w, 120, 10); ctx.save(); ctx.globalAlpha = rA; ctx.fillStyle = '#e8c872'; ctx.fill(); ctx.restore();
    for (let i = 0; i <= 30; i++) {
      const x = x0 + 20 + i * ((w - 40) / 30) + (i === 19 ? 22 * s.e(9, 0.6, 1.5) : 0);
      line(ctx, x, y, x, y + (i % 5 ? 30 : 60), i === 19 && s.t > s.at(9) + 1.5 ? C.bad : '#3a2a10', i === 19 ? 5 : 3, rA);
    }
    text(ctx, 'check the ruler first', 960, 780, {size: 64, font: 'Display Bold', color: C.gold, alpha: rA * s.e(9, 0.5, 2.5)});
  }
}

function curse(ctx, s, li) {
  const p = s.e(li, 0.6, 2.5);
  [['restaurant A', '★★★★★', '1 review', 1, C.bad], ['restaurant B', '★★★★½', '300 reviews', 300, C.good]].forEach(([l, stars, n, reviews, col], k) => {
    const y = -220 + k * 200;
    text(ctx, l, -210, y, {size: 32, align: 'left', font: 'Display Bold', color: col});
    text(ctx, stars, -210, y + 48, {size: 36, align: 'left', color: C.gold});
    text(ctx, n, 210, y + 48, {size: 28, align: 'right', color: C.dim});
    ctx.fillStyle = col;
    for (let i = 0; i < Math.round(Math.max(1, reviews / 12) * p); i++) ctx.fillRect(-210 + (i % 25) * 17, y + 90 + Math.floor(i / 25) * 14, 11, 10);
  });
  text(ctx, 'our player picked A ✗', 0, 230, {size: 32, color: C.bad, alpha: s.e(li, 0.4, 9)});
}
function clock(ctx, s, li) {
  const p = clamp((s.t - s.at(li) - 0.8) / 4);
  const ang = -Math.PI / 2 + p * Math.PI * 2 * 2.3;
  ctx.beginPath(); ctx.arc(0, -40, 170, 0, Math.PI * 2); ctx.strokeStyle = 'rgba(200,210,255,0.6)'; ctx.lineWidth = 6; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, -40); ctx.arc(0, -40, 170, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * 0.9); ctx.closePath();
  ctx.fillStyle = 'rgba(94,224,160,0.12)'; ctx.fill();
  line(ctx, 0, -40, Math.cos(ang) * 150, -40 + Math.sin(ang) * 150, p > 0.45 ? C.bad : C.gold, 8);
  text(ctx, `${(p * 4.6).toFixed(1)} s`, 0, 200, {size: 56, font: 'Display Heavy', color: p > 0.45 ? C.bad : C.ink});
  text(ctx, 'limit: 2.0 s', 0, 260, {size: 28, color: C.dim});
}
function dots(ctx, s, li) {
  const p = s.e(li, 1.5, 0.5);
  const r = rng(8);
  for (let i = 0; i < 30; i++) { ctx.fillStyle = C.p1; ctx.fillRect(-210 + (i % 15) * 14, -250 + Math.floor(i / 15) * 14, 10, 10); }
  text(ctx, 'before: 30', 0, -170, {size: 30, color: C.dim});
  for (let i = 0; i < Math.round(600 * p); i++) { ctx.fillStyle = C.good; ctx.fillRect(-210 + (i % 30) * 14, -60 + Math.floor(i / 30) * 14, 10, 10); }
  text(ctx, 'after: 600', 0, 260, {size: 30, color: C.dim, alpha: p});
  void r;
}

export function sfx(s) {
  return [{t: s.at(0), kind: 'whoosh', gain: 0.6}, {t: s.at(2), kind: 'rumble', gain: 0.8},
    {t: s.at(6) + 2.5, kind: 'boom', gain: 0.7}, {t: s.at(7) + 2.5, kind: 'chime'}];
}
