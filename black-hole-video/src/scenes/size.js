import {C, text, clamp, easeOut, easeBack, rng, line, card, glowDot} from '../gfx.js';

const TOTAL = 51090942171709440000n; // 21!

export function render(ctx, s) {
  const {t} = s;
  // L0 question
  const qA = s.win(0, 1);
  text(ctx, '?', 960, 470, {size: 420, font: 'Display Light', color: C.gold, glow: 50, alpha: qA * (0.85 + 0.15 * Math.sin(t * 2))});
  text(ctx, 'perfect play from both sides: who wins?', 960, 800, {size: 46, alpha: qA * s.e(0, 0.6, 1)});

  // L1-L2 game tree fan
  const tA = s.win(1, 3, 0.5, 0.6);
  if (tA > 0) tree(ctx, s, tA);

  // L2 multiplication counter
  const mA = s.win(2, 3, 0.5, 0.6);
  if (mA > 0) {
    const steps = clamp((t - s.at(2) - 0.5) / 7) * 20;
    const k = Math.floor(steps);
    let prod = 1n;
    for (let i = 0; i < Math.max(1, k); i++) prod *= BigInt(21 - i);
    const terms = [];
    for (let i = 0; i < Math.min(k + 1, 20); i++) terms.push(String(21 - i));
    const expr = terms.length > 7 ? `${terms.slice(0, 6).join(' × ')} × … × ${terms.at(-1)}` : terms.join(' × ');
    text(ctx, expr, 960, 760, {size: 44, font: 'Mono', color: C.dim, alpha: mA});
    const str = prod.toLocaleString('en-US');
    text(ctx, str, 960, 860, {size: k >= 19 ? 76 : 64, font: 'Display Bold', color: k >= 19 ? C.gold : C.ink, glow: k >= 19 ? 30 : 0, alpha: mA});
    text(ctx, '≈ 51 quintillion possible games', 960, 950, {size: 40, color: C.gold, alpha: mA * s.e(2, 0.6, 8)});
  }
  // L3 years
  const yA = s.win(3, 4);
  if (yA > 0) {
    const years = 1620 * easeOut(clamp((t - s.at(3) - 1.8) / 3.5));
    clock(ctx, 960, 420, 190, t * 6, yA);
    text(ctx, '1,000,000,000 games per second', 960, 700, {size: 42, color: C.dim, alpha: yA});
    text(ctx, `${Math.round(years).toLocaleString('en-US')} years`, 960, 820, {size: 110, font: 'Display Heavy', color: C.ink, glow: 20, alpha: yA});
  }
  // L4 three tricks
  const cA = s.win(4, null);
  if (cA > 0) {
    [['THE METHOD', 'Minimax'], ['SHORTCUT', 'Transposition tables'], ['SHORTCUT', 'Symmetry']].forEach(([tag, name], i) => {
      const a = s.e(4, 0.5, 2.2 + i * 0.35) * cA;
      const x = 330 + i * 630, y = 380;
      const lift = (1 - easeBack(s.p(4, 0.6, 2.2 + i * 0.35))) * 60;
      card(ctx, x - 260, y + lift, 520, 320, {alpha: a, glow: 'rgba(255,209,102,0.25)'});
      text(ctx, tag, x, y + lift + 90, {size: 30, spacing: 6, color: C.gold, alpha: a});
      text(ctx, name, x, y + lift + 190, {size: 50, font: 'Display Bold', alpha: a});
    });
  }
}

function tree(ctx, s, a) {
  const g = clamp((s.t - s.at(1) - 0.3) / 4.5);
  const root = [960, 150];
  const r = rng(5);
  const L1 = 21;
  for (let i = 0; i < L1; i++) {
    const x1 = 960 + (i - 10) * 86, y1 = 330;
    const p1 = clamp(g * 3 - i / L1);
    if (p1 <= 0) continue;
    line(ctx, root[0], root[1], root[0] + (x1 - root[0]) * p1, root[1] + (y1 - root[1]) * p1, 'rgba(140,160,255,0.6)', 2, a);
    glowDot(ctx, x1, y1, 10, C.p1Hi, a * p1);
    for (let j = 0; j < 20; j++) {
      const x2 = x1 + (j - 9.5) * 4.2, y2 = 520;
      const p2 = clamp(g * 3 - 1 - (i + j / 20) / L1);
      if (p2 <= 0) continue;
      line(ctx, x1, y1, x1 + (x2 - x1) * p2, y1 + (y2 - y1) * p2, 'rgba(255,150,90,0.35)', 1, a);
      const p3 = clamp(g * 3 - 2 - (i + j / 20) / L1);
      if (p3 > 0 && r() < 0.8) {
        for (let k = 0; k < 4; k++) {
          const x3 = x2 + (k - 1.5) * 1.1 + (r() - 0.5) * 2, y3 = 620 + r() * 30;
          line(ctx, x2, y2, x2 + (x3 - x2) * p3, y2 + (y3 - y2) * p3, 'rgba(140,160,255,0.18)', 1, a);
        }
      }
    }
  }
  glowDot(ctx, root[0], root[1], 26, C.gold, a);
  text(ctx, 'start', root[0], root[1] - 40, {size: 26, color: C.dim, alpha: a});
  text(ctx, '21 first moves', 1860, 330, {size: 28, color: C.dim, align: 'right', alpha: a * clamp(g * 3)});
  text(ctx, '× 20 replies', 1860, 520, {size: 28, color: C.dim, align: 'right', alpha: a * clamp(g * 3 - 1)});
  text(ctx, '× 19 …', 1860, 635, {size: 28, color: C.dim, align: 'right', alpha: a * clamp(g * 3 - 2)});
}

function clock(ctx, x, y, r, ang, a) {
  ctx.save();
  ctx.globalAlpha *= a;
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(160,175,255,0.6)'; ctx.lineWidth = 6; ctx.stroke();
  for (let i = 0; i < 12; i++) {
    const q = (i / 12) * Math.PI * 2;
    ctx.beginPath(); ctx.moveTo(x + Math.cos(q) * r * 0.82, y + Math.sin(q) * r * 0.82);
    ctx.lineTo(x + Math.cos(q) * r * 0.93, y + Math.sin(q) * r * 0.93); ctx.stroke();
  }
  ctx.lineCap = 'round';
  ctx.strokeStyle = C.gold; ctx.lineWidth = 8;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(ang) * r * 0.75, y + Math.sin(ang) * r * 0.75); ctx.stroke();
  ctx.strokeStyle = C.ink; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(ang / 12) * r * 0.5, y + Math.sin(ang / 12) * r * 0.5); ctx.stroke();
  ctx.restore();
}
