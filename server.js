// FIVEC FFA multiplayer server — siap deploy Render (free tier).
// Protokol sama dengan starter: client kirim {type:'join',id} lalu
// {type:'move',x,y,z,ry,arena}; server broadcast {type:'state',players:[...]}.
// Hemat bandwidth: broadcast dibatasi 10x/detik, hanya saat ada perubahan,
// koordinat dibulatkan, dan tiap client hanya menerima pemain di arena yang sama.
const WebSocket = require('ws');
const http = require('http');

const MAX_PLAYERS = 100;
const TICK_MS = 100; // 10 broadcast/detik maksimum
const players = new Map(); // id -> {id,x,y,z,ry,arena}
let dirty = false;

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: 'FIVEC FFA', players: players.size }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('FIVEC FFA multiplayer server is running');
});

const wss = new WebSocket.Server({ server, maxPayload: 4096 });

function clamp(v) { return Math.max(-1000, Math.min(1000, v)); }
function round2(v) { return Math.round(v * 100) / 100; }

function broadcast() {
  if (!dirty) return;
  dirty = false;
  const all = [...players.values()];
  for (const client of wss.clients) {
    if (client.readyState !== WebSocket.OPEN || !client.playerId) continue;
    const me = players.get(client.playerId);
    const arena = me ? me.arena : 0;
    const visible = all.filter(p => p.arena === arena);
    client.send(JSON.stringify({ type: 'state', players: visible }));
  }
}
setInterval(broadcast, TICK_MS);

wss.on('connection', ws => {
  ws.playerId = null;
  ws.isAlive = true;
  ws.msgCount = 0;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    // Rate limit kasar: maks ~60 pesan/detik per client.
    if (++ws.msgCount > 60) return;
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === 'join') {
      if (players.size >= MAX_PLAYERS) { ws.close(1013, 'Server full'); return; }
      const id = String(msg.id || Math.random().toString(36).slice(2)).slice(0, 32);
      ws.playerId = id;
      players.set(id, { id, x: 0, y: 0, z: 0, ry: 0, arena: 0 });
      dirty = true;
      return;
    }
    if (msg.type === 'move' && ws.playerId && players.has(ws.playerId)) {
      const p = players.get(ws.playerId);
      for (const k of ['x', 'y', 'z', 'ry']) {
        if (Number.isFinite(Number(msg[k]))) p[k] = round2(clamp(Number(msg[k])));
      }
      if (Number.isInteger(msg.arena)) p.arena = Math.max(0, Math.min(5, msg.arena));
      dirty = true;
    }
  });
  ws.on('close', () => {
    if (ws.playerId && players.delete(ws.playerId)) dirty = true;
  });
  ws.on('error', () => {});
});

// Putus client mati + jaga koneksi tetap hidup.
setInterval(() => {
  for (const client of wss.clients) {
    client.msgCount = 0;
    if (!client.isAlive) { client.terminate(); continue; }
    client.isAlive = false;
    client.ping();
  }
}, 1000);

const port = Number(process.env.PORT || 8080);
server.listen(port, '0.0.0.0', () => console.log(`FIVEC FFA server listening on ${port}`));
