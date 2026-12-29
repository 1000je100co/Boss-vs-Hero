const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const W = 800, H = 500, DT = 1 / 30, PORT = process.env.PORT || 3000;
// public 폴더에 없으면 옆에 있는 index.html 사용
const file = [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html')].find(fs.existsSync);
if (!file) throw new Error('index.html 파일이 없어');
const html = fs.readFileSync(file);
const server = http.createServer((q, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); res.end(html); });
const wss = new WebSocketServer({ server, maxPayload: 1024 });
const rooms = new Map();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const KEYS = { hero: ['atk', 'skill'], boss: ['atk', 'skill', 'dash', 'meteor'] };
const CD = { hero: { atk: 0.45, skill: 1.6 }, boss: { atk: 1.1, skill: 5, dash: 6, meteor: 9 } };

const unit = (x, y, r, hp, fx, role) => ({ x, y, r, hp, max: hp, fx, fy: 0, roll: 0, swing: 0, wind: 0, rush: 0, cd: Object.fromEntries(KEYS[role].map(k => [k, 0])) });
const fresh = () => ({ hero: unit(150, 250, 16, 100, 1, 'hero'), boss: unit(650, 250, 42, 500, -1, 'boss'), zones: [], winner: null });
const zone = (g, x, y, r, t, dmg, more) => g.zones.push({ x, y, r, t, max: t, dmg, ...more });

function cast(g, role, key) {
  const h = g.hero, b = g.boss, p = g[role];
  if (p.cd[key] > 0 || p.roll > 0 || p.wind > 0 || p.rush > 0) return false;
  p.cd[key] = CD[role][key];
  if (role === 'hero') {
    if (key === 'skill') { h.roll = 0.22; return true; }
    h.swing = 0.18;
    const dx = b.x - h.x, dy = b.y - h.y, d = Math.hypot(dx, dy) || 1;
    if (d < b.r + 55) { h.fx = dx / d; h.fy = dy / d; b.hp -= 14; }
  } else if (key === 'atk') zone(g, h.x, h.y, 70, 0.8, 18);
  else if (key === 'skill') zone(g, b.x, b.y, 170, 1.0, 30, { follow: true });
  else if (key === 'dash') {
    const dx = h.x - b.x, dy = h.y - b.y, d = Math.hypot(dx, dy) || 1;
    b.fx = dx / d; b.fy = dy / d; b.wind = 0.6; b.hit = false;
  } else for (let i = 0; i < 6; i++) // 유성: 첫 발은 영웅 위치, 나머지는 주변에 차례로
    zone(g, clamp(h.x + (i ? Math.random() * 300 - 150 : 0), 0, W), clamp(h.y + (i ? Math.random() * 300 - 150 : 0), 0, H), 48, 0.9 + i * 0.18, 14, { meteor: true });
  return true;
}

function step(room) {
  const g = room.g;
  if (!g || g.winner) return;
  const h = g.hero, b = g.boss;
  for (const role of ['hero', 'boss']) {
    const p = g[role], i = room.input[role], q = room.queue[role];
    for (const k in p.cd) p.cd[k] = Math.max(0, p.cd[k] - DT);
    p.swing = Math.max(0, p.swing - DT);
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
      if (!p.hit && h.roll <= 0 && Math.hypot(h.x - p.x, h.y - p.y) < p.r + h.r) { h.hp -= 22; p.hit = true; }
    }
    p.x = clamp(p.x + x * speed * DT, p.r, W - p.r);
    p.y = clamp(p.y + y * speed * DT, p.r, H - p.r);
  }
  for (const z of g.zones) {
    if (z.follow && z.t > 0) { z.x = b.x; z.y = b.y; }
    const before = z.t; z.t -= DT;
    if (before > 0 && z.t <= 0 && h.roll <= 0 && Math.hypot(h.x - z.x, h.y - z.y) < z.r + h.r * 0.5) h.hp -= z.dmg;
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

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    const room = rooms.get(ws.code);
    if (m.t === 'create' && !room) {
      if (!KEYS.hasOwnProperty(m.role)) return;
      let code; do code = String(Math.floor(1000 + Math.random() * 9000)); while (rooms.has(code));
      rooms.set(code, { players: { [m.role]: ws } });
      ws.code = code; ws.role = m.role;
      send(ws, { t: 'joined', code, role: m.role });
    } else if (m.t === 'join' && !room) {
      const r = rooms.get(String(m.code));
      const role = r && ['hero', 'boss'].find(k => !r.players[k]);
      if (!role) return send(ws, { t: 'error', msg: '방이 없거나 이미 꽉 찼어. 코드를 확인해 줘.' });
      r.players[role] = ws; ws.code = String(m.code); ws.role = role;
      start(r);
      send(ws, { t: 'joined', code: ws.code, role });
    } else if (!room || !room.g) return;
    else if (m.t === 'move') Object.assign(room.input[ws.role], { x: clamp(+m.x || 0, -1, 1), y: clamp(+m.y || 0, -1, 1) });
    else if (m.t === 'btn' && KEYS[ws.role].includes(m.k)) {
      room.input[ws.role].held[m.k] = !!m.down;
      if (m.down) room.queue[ws.role][m.k] = 0.2;
    } else if (m.t === 'again' && room.g.winner) {
      room.again.add(ws.role);
      if (room.again.size === 2) start(room);
    }
  });
  ws.on('close', () => {
    const room = rooms.get(ws.code);
    if (!room) return;
    for (const p of Object.values(room.players)) if (p !== ws) { send(p, { t: 'left' }); p.code = null; }
    rooms.delete(ws.code);
  });
});

setInterval(() => {
  for (const room of rooms.values()) {
    step(room);
    if (room.g) for (const [role, p] of Object.entries(room.players)) send(p, { t: 'state', g: room.g, waiting: room.again.has(role) });
  }
}, 1000 * DT);
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 15000);
server.listen(PORT, () => console.log('http://localhost:' + PORT));
