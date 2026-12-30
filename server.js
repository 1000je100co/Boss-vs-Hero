const http = require('http'), fs = require('fs'), path = require('path');
const { WebSocketServer } = require('ws');
const W = 800, H = 500, DT = 1 / 30, PORT = process.env.PORT || 3000;
// public 폴더에 없으면 옆에 있는 index.html 사용
const file = [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html')].find(fs.existsSync);
if (!file) throw new Error('index.html 파일이 없어');
const html = fs.readFileSync(file);
const server = http.createServer((q, res) => {
  const js = q.url.startsWith('/game.js');
  res.writeHead(200, { 'Content-Type': (js ? 'text/javascript' : 'text/html') + '; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(js ? gameJs : html);
});
const wss = new WebSocketServer({ server, maxPayload: 1024 });
const rooms = new Map();
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const send = (ws, m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));
const gameFile = ['public/game.js', 'game.js'].map(f => path.join(__dirname, f)).find(fs.existsSync);
const { KEYS, step, start, idle } = require(gameFile);
const gameJs = fs.readFileSync(gameFile);

wss.on('connection', ws => {
  ws.alive = true;
  ws.on('pong', () => (ws.alive = true));
  ws.on('error', () => {});
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (!m) return;
    if (m.t === 'ping') return send(ws, { t: 'pong', ts: +m.ts });
    const room = rooms.get(ws.code);
    if (m.t === 'leave' && room) {
      rooms.delete(ws.code);
      for (const p of Object.values(room.players)) { if (p !== ws) send(p, { t: 'left' }); p.code = null; }
      return;
    }
    if (m.t === 'create' && !room) {
      if (!KEYS.hasOwnProperty(m.role)) return;
      let code; do code = String(Math.floor(1000 + Math.random() * 9000)); while (rooms.has(code));
      const r = { players: {}, tokens: {}, emptyAt: {} };
      rooms.set(code, r); seat(r, code, m.role, ws);
    } else if (m.t === 'join' && !room) {
      const r = rooms.get(String(m.code));
      const role = r && ['hero', 'boss'].find(k => !r.tokens[k]);
      if (!role) return send(ws, { t: 'error', msg: '방이 없거나 이미 꽉 찼어. 코드를 확인해 줘.' });
      start(r); seat(r, String(m.code), role, ws);
    } else if (m.t === 'back' && !room) {
      const r = rooms.get(String(m.code));
      const role = r && ['hero', 'boss'].find(k => r.tokens[k] && r.tokens[k] === m.token);
      if (!role) return send(ws, { t: 'left' });
      if (r.players[role]) r.players[role].code = null;
      seat(r, String(m.code), role, ws);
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
    if (!room || room.players[ws.role] !== ws) return;
    delete room.players[ws.role];
    room.emptyAt[ws.role] = Date.now(); // 90초 동안 자리를 비워 둠
    if (room.input) { room.input[ws.role] = idle(); room.queue[ws.role] = {}; }
  });
});

function seat(room, code, role, ws) {
  room.tokens[role] = room.tokens[role] || require('crypto').randomUUID();
  room.players[role] = ws; delete room.emptyAt[role];
  ws.code = code; ws.role = role;
  send(ws, { t: 'joined', code, role, token: room.tokens[role] });
}

setInterval(() => {
  for (const [code, room] of rooms) {
    if (Object.values(room.emptyAt).some(t => Date.now() - t > 90000)) {
      Object.values(room.players).forEach(p => { send(p, { t: 'left' }); p.code = null; });
      rooms.delete(code); continue;
    }
    const paused = Object.keys(room.players).length < 2;
    if (!paused) step(room);
    if (room.g) for (const [role, p] of Object.entries(room.players)) send(p, { t: 'state', g: room.g, paused, waiting: room.again.has(role) });
  }
}, 1000 * DT);
setInterval(() => wss.clients.forEach(ws => {
  if (!ws.alive) return ws.terminate();
  ws.alive = false; ws.ping();
}), 15000);
server.listen(PORT, () => console.log('http://localhost:' + PORT));
