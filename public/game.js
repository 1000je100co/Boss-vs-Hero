// 게임 규칙: 온라인 서버와 로컬 대전이 함께 사용
(function (root) {
const W = 800, H = 500, DT = 1 / 30;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const KEYS = { hero: ['atk', 'skill'], boss: ['atk', 'skill', 'dash', 'meteor'] };
const CD = { hero: { atk: 0.45, skill: 1.2 }, boss: { atk: 1.6, skill: 5, dash: 6, meteor: 9 } };

const unit = (x, y, r, hp, fx, role) => ({ x, y, r, hp, max: hp, fx, fy: 0, roll: 0, swing: 0, wind: 0, rush: 0, cd: Object.fromEntries(KEYS[role].map(k => [k, 0])) });
const fresh = () => ({ hero: unit(150, 250, 16, 120, 1, 'hero'), boss: unit(650, 250, 42, 650, -1, 'boss'), zones: [], winner: null });
const zone = (g, x, y, r, t, dmg, more) => g.zones.push({ x, y, r, t, max: t, dmg, ...more });

function cast(g, role, key) {
  const h = g.hero, b = g.boss, p = g[role];
  if (p.cd[key] > 0 || p.roll > 0 || p.wind > 0 || p.rush > 0) return false;
  p.cd[key] = CD[role][key];
  if (role === 'hero') {
    if (key === 'skill') { h.roll = 0.3; return true; }
    h.swing = 0.18;
    const dx = b.x - h.x, dy = b.y - h.y, d = Math.hypot(dx, dy) || 1;
    if (d < b.r + 55) { h.fx = dx / d; h.fy = dy / d; b.hp -= 14; }
  } else if (key === 'atk') zone(g, h.x, h.y, 80, 0.8, 18);
  else if (key === 'skill') zone(g, b.x, b.y, 170, 1.0, 30, { follow: true });
  else if (key === 'dash') {
    const dx = h.x - b.x, dy = h.y - b.y, d = Math.hypot(dx, dy) || 1;
    b.fx = dx / d; b.fy = dy / d; b.wind = 0.6; b.hit = false;
  } else for (let i = 0; i < 6; i++) // 유성: 첫 발은 영웅 위치, 나머지는 주변에 차례로
    zone(g, clamp(h.x + (i ? Math.random() * 300 - 150 : 0), 0, W), clamp(h.y + (i ? Math.random() * 300 - 150 : 0), 0, H), 48, 0.9 + i * 0.18, 10, { meteor: true });
  return true;
}

// 구르는 중이거나 방금 맞았으면 피해 없음
function hurt(h, dmg) {
  if (h.roll > 0 || h.inv > 0) return;
  h.hp -= dmg; h.inv = 0.5;
}

function step(room) {
  const g = room.g;
  if (!g || g.winner) return;
  const h = g.hero, b = g.boss;
  for (const role of ['hero', 'boss']) {
    const p = g[role], i = room.input[role], q = room.queue[role];
    for (const k in p.cd) p.cd[k] = Math.max(0, p.cd[k] - DT);
    p.swing = Math.max(0, p.swing - DT);
    p.inv = Math.max(0, (p.inv || 0) - DT);
    let { x, y } = i, speed = role === 'hero' ? 210 : 105;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    if (len > 0.2 && p.roll <= 0 && p.wind <= 0 && p.rush <= 0 && p.swing <= 0) { p.fx = i.x / len; p.fy = i.y / len; }
    // 누른 순간은 0.2초 동안 기억해서 쿨타임 직전 입력도 나가게 함
    for (const k of KEYS[role]) {
      if (q[k] > 0 || i.held[k]) { if (cast(g, role, k)) q[k] = 0; }
      q[k] = Math.max(0, (q[k] || 0) - DT);
    }
    if (p.roll > 0) { p.roll -= DT; x = p.fx; y = p.fy; speed = 520; }
    else if (p.wind > 0) { p.wind -= DT; speed = 0; if (p.wind <= 0) p.rush = 0.4; }
    else if (p.rush > 0) {
      p.rush -= DT; x = p.fx; y = p.fy; speed = 650;
      if (!p.hit && Math.hypot(h.x - p.x, h.y - p.y) < p.r + h.r + 1) { hurt(h, 22); p.hit = true; }
    }
    p.x = clamp(p.x + x * speed * DT, p.r, W - p.r);
    p.y = clamp(p.y + y * speed * DT, p.r, H - p.r);
  }
  // 몸 충돌: 영웅을 드래곤 밖으로 밀어냄 (구르기 중에는 통과)
  const dx = h.x - b.x, dy = h.y - b.y, d = Math.hypot(dx, dy) || 1, gap = h.r + b.r;
  if (h.roll <= 0 && d < gap) {
    h.x = clamp(b.x + dx / d * gap, h.r, W - h.r); h.y = clamp(b.y + dy / d * gap, h.r, H - h.r);
    // 벽에 끼면 드래곤을 밀어냄
    const ex = b.x - h.x, ey = b.y - h.y, e = Math.hypot(ex, ey) || 1;
    if (e < gap - 1) { b.x = clamp(h.x + ex / e * gap, b.r, W - b.r); b.y = clamp(h.y + ey / e * gap, b.r, H - b.r); }
  }
  for (const z of g.zones) {
    if (z.follow && z.t > 0) { z.x = b.x; z.y = b.y; }
    const before = z.t; z.t -= DT;
    if (before > 0 && z.t <= 0 && Math.hypot(h.x - z.x, h.y - z.y) < z.r + h.r * 0.5) hurt(h, z.dmg);
  }
  g.zones = g.zones.filter(z => z.t > -0.2);
  if (b.hp <= 0) { b.hp = 0; g.winner = 'hero'; }
  else if (h.hp <= 0) { h.hp = 0; g.winner = 'boss'; }
}

const idle = () => ({ x: 0, y: 0, held: {} });
function start(room) {
  room.g = fresh(); room.input = { hero: idle(), boss: idle() };
  room.queue = { hero: {}, boss: {} }; room.again = new Set();
}

const api = { KEYS, DT, step, start, idle };
if (typeof module === 'object' && module.exports) module.exports = api; else root.Game = api;
})(this);
