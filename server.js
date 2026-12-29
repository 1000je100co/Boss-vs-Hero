const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const W = 800, H = 500, DT = 1 / 30;
const page = path.join(__dirname, 'public', 'index.html');
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  fs.createReadStream(page).pipe(res);
});
const wss = new WebSocketServer({ server, maxPayload: 1024 });
const rooms = new Map();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

function fresh() {
  return {
    hero: { x: 150, y: 250, r: 16, hp: 100, max: 100, fx: 1, fy: 0, a: 0, s: 0, roll: 0, swing: 0 },
    boss: { x: 650, y: 250, r: 42, hp: 500, max: 500, fx: -1, fy: 0, a: 0, s: 0 },
    zones: [], winner: null
  };
}

function step(room) {
  const g = room.g;
  if (!g || g.winner) return;
  const { hero: h, boss: b } = g;
  for (const role of ['hero', 'boss']) {
    const p = g[role], i = room.input[role];
    let { x, y } = i;
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    if (len > 0.2 && !(role === 'hero' && p.roll > 0)) { p.fx = x / Math.min(len, 1); p.fy = y / Math.min(len, 1); }
    let speed = role === 'hero' ? 210 : 105;
    if (role === 'hero' && p.roll > 0) { p.roll -= DT; x = p.fx; y = p.fy; speed = 520; }
    p.x = clamp(p.x + x * speed * DT, p.r, W - p.r);
    p.y = clamp(p.y + y * speed * DT, p.r, H - p.r);
    p.a = Math.max(0, p.a - DT); p.s = Math.max(0, p.s - DT);
  }
  h.swing = Math.max(0, h.swing - DT);
  const inp = room.input;
  if (inp.hero.atk && h.a === 0 && h.roll <= 0) {
    h.a = 0.45; h.swing = 0.15;
    const dx = b.x - h.x, dy = b.y - h.y, d = Math.hypot(dx, dy) || 1;
    // 사거리 안이면 보스 쪽으로 자동 조준
    if (d < b.r + 55) { h.fx = dx / d; h.fy = dy / d; b.hp -= 14; }
  }
  if (inp.hero.skill && h.s === 0) { h.s = 1.6; h.roll = 0.22; }
  // 보스: 영웅 위치에 내려찍기 / 자기 주변 충격파
  if (inp.boss.atk && b.a === 0) { b.a = 1.1; g.zones.push({ x: h.x, y: h.y, r: 70, t: 0.8, dmg: 18 }); }
  if (inp.boss.skill && b.s === 0) { b.s = 5; g.zones.push({ x: b.x, y: b.y, r: 170, t: 1.0, dmg: 30, follow: true }); }
  for (const z of g.zones) {
    if (z.follow && z.t > 0) { z.x = b.x; z.y = b.y; }
    const before = z.t; z.t -= DT;
    if (before > 0 && z.t <= 0 && h.roll <= 0 && Math.hypot(h.x - z.x, h.y - z.y) < z.r + h.r * 0.5) h.hp -= z.dmg;
  }
  g.zones = g.zones.filter(z => z.t > -0.2);
  if (b.hp <= 0) { b.hp = 0; g.winner = 'hero'; }
  else if (h.hp <= 0) { h.hp = 0; g.winner = 'boss'; }
}

const idle = () => ({ x: 0, y: 0, atk: false, skill: false });
function start(room) {
  room.g = fresh(); room.input = { hero: idle(), boss: idle() }; room.again = new Set();
}

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    const room = rooms.get(ws.code);
    if (m.t === 'create' && !room) {
      if (!['hero', 'boss'].includes(m.role)) return;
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
    } else if (m.t === 'input' && room && room.input) {
      room.input[ws.role] = { x: clamp(+m.x || 0, -1, 1), y: clamp(+m.y || 0, -1, 1), atk: !!m.atk, skill: !!m.skill };
    } else if (m.t === 'again' && room && room.g && room.g.winner) {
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
    if (room.g) for (const p of Object.values(room.players)) send(p, { t: 'state', g: room.g });
  }
}, 1000 * DT);
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 15000);
server.listen(process.env.PORT || 3000, () => console.log('http://localhost:' + (process.env.PORT || 3000)));
