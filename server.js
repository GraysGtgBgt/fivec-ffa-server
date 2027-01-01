// FIVEC FFA multiplayer server v2 — Railway/Render free tier.
// Sinkron: posisi+rotasi, animasi state, senjata, tembakan (tracer),
// damage/health/vest otoritatif server, mati/respawn, chat, nama+ID, arena filter.
// Client -> {type:'join',name} {type:'move',x,y,z,ry,arena,anim,weapon}
//           {type:'shoot',weapon,ox,oy,oz,dx,dy,dz} {type:'chat',text}
//           {type:'use',item:'bandage'|'vest'}
// Server -> welcome/state/shot/hit/death/respawn/chat/stats
const WebSocket = require('ws');
const http = require('http');

const MAX_PLAYERS = 100;
const TICK_MS = 66; // ~15 broadcast/detik, ringan free tier
const WEAPONS = [ // REVOLVER, MP 5, DESERT EAGLE
  { dmg: 39, cool: 1900 },
  { dmg: 18, cool: 110 },
  { dmg: 54, cool: 280 },
];
const ANIMS = new Set(['idle','walk','run','jump','crouch','aim','roll','reload','dead']);
const players = new Map(); // id -> player
let nextId = 100;
let dirty = true;

const server = http.createServer((req, res) => {
  if (req.url === '/health' || req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, game: 'FIVEC FFA', version: 2, players: players.size }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('FIVEC FFA multiplayer server v2 is running');
});
const wss = new WebSocket.Server({ server, maxPayload: 4096 });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = v => Math.round(v * 100) / 100;
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const cleanName = n => String(n || 'Player').replace(/[^\w .\-]/g, '').trim().slice(0, 16) || 'Player';

function pub(p) {
  return { id: p.id, name: p.name, x: p.x, y: p.y, z: p.z, ry: p.ry, arena: p.arena,
           anim: p.anim, weapon: p.weapon, hp: p.hp, vest: p.vest, alive: p.alive };
}
function send(ws, obj) { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }
function broadcastArena(arena, obj, exceptId) {
  const s = JSON.stringify(obj);
  for (const c of wss.clients) {
    if (c.readyState !== WebSocket.OPEN || !c.playerId || c.playerId === exceptId) continue;
    const p = players.get(c.playerId);
    if (p && p.arena === arena) c.send(s);
  }
}
function broadcastAll(obj) {
  const s = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === WebSocket.OPEN && c.playerId) c.send(s);
}
function broadcastState() {
  if (!dirty) return;
  dirty = false;
  const all = [...players.values()];
  for (const c of wss.clients) {
    if (c.readyState !== WebSocket.OPEN || !c.playerId) continue;
    const me = players.get(c.playerId);
    if (!me) continue;
    send(c, { type: 'state', players: all.filter(p => p.arena === me.arena).map(pub) });
  }
}
setInterval(broadcastState, TICK_MS);

function applyDamage(shooter, victim, dmg) {
  const absorbed = Math.min(victim.vest, dmg);
  victim.vest -= absorbed;
  victim.hp -= (dmg - absorbed);
  if (victim.hp <= 0) {
    victim.hp = 0; victim.alive = false; victim.anim = 'dead';
    shooter.kills++;
    broadcastArena(victim.arena, { type: 'death', id: victim.id, name: victim.name,
      by: shooter.id, byName: shooter.name, weapon: shooter.weapon });
    setTimeout(() => {
      if (!players.has(victim.id)) return;
      victim.hp = 100; victim.vest = 0; victim.alive = true; victim.anim = 'idle';
      victim.x = r2((Math.random() - .5) * 10); victim.y = 0; victim.z = 5; victim.ry = Math.PI;
      send(victim.ws, { type: 'respawn', x: victim.x, y: 0, z: victim.z, ry: victim.ry, hp: 100, vest: 0 });
      broadcastArena(victim.arena, { type: 'respawned', id: victim.id }, victim.id);
      dirty = true;
    }, 3000);
  }
  dirty = true;
}

wss.on('connection', ws => {
  ws.playerId = null; ws.isAlive = true; ws.msgCount = 0;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', raw => {
    if (++ws.msgCount > 90) return;
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.type === 'join' && !ws.playerId) {
      if (players.size >= MAX_PLAYERS) { ws.close(1013, 'Server full'); return; }
      const id = nextId++;
      const p = { id, ws, name: cleanName(msg.name), x: 0, y: 0, z: 5, ry: Math.PI,
        arena: 0, anim: 'idle', weapon: 0, hp: 100, vest: 0, alive: true,
        kills: 0, lastShot: 0, lastUse: 0 };
      players.set(id, p); ws.playerId = id;
      send(ws, { type: 'welcome', id, name: p.name, hp: p.hp, vest: p.vest, version: 2 });
      broadcastAll({ type: 'chat', name: 'SERVER', text: `${p.name} [${id}] masuk server.` });
      dirty = true; return;
    }
    const me = ws.playerId ? players.get(ws.playerId) : null;
    if (!me) return;

    if (msg.type === 'move') {
      me.x = r2(clamp(num(msg.x, me.x), -1000, 1000));
      me.y = r2(clamp(num(msg.y, me.y), -10, 100));
      me.z = r2(clamp(num(msg.z, me.z), -1000, 1000));
      me.ry = r2(num(msg.ry, me.ry));
      if (Number.isInteger(msg.arena)) me.arena = clamp(msg.arena, 0, 5);
      if (ANIMS.has(msg.anim) && me.alive) me.anim = msg.anim;
      if (Number.isInteger(msg.weapon)) me.weapon = clamp(msg.weapon, 0, 2);
      dirty = true;
    } else if (msg.type === 'shoot') {
      const w = clamp(Math.trunc(num(msg.weapon, me.weapon)), 0, 2);
      const now = Date.now();
      if (!me.alive || me.arena === 0 || now - me.lastShot < WEAPONS[w].cool) return;
      me.lastShot = now; me.weapon = w;
      let dx = num(msg.dx), dy = num(msg.dy), dz = num(msg.dz);
      const len = Math.hypot(dx, dy, dz); if (!len) return;
      dx /= len; dy /= len; dz /= len;
      const ox = clamp(num(msg.ox, me.x), -1000, 1000);
      const oy = clamp(num(msg.oy, me.y + 1.5), -10, 100);
      const oz = clamp(num(msg.oz, me.z), -1000, 1000);
      // Ray vs sphere badan pemain lain di arena sama (otoritatif server).
      let best = null, bestT = 90;
      for (const p of players.values()) {
        if (p.id === me.id || !p.alive || p.arena !== me.arena) continue;
        const cx = p.x - ox, cy = (p.y + 1.15) - oy, cz = p.z - oz;
        const t = cx * dx + cy * dy + cz * dz;
        if (t < 0.5 || t > bestT) continue;
        const d2 = cx * cx + cy * cy + cz * cz - t * t;
        if (d2 < 0.42) { best = p; bestT = t; } // radius ~0.65m
      }
      const ex = r2(ox + dx * (best ? bestT : 60));
      const ey = r2(oy + dy * (best ? bestT : 60));
      const ez = r2(oz + dz * (best ? bestT : 60));
      broadcastArena(me.arena, { type: 'shot', id: me.id, weapon: w,
        ox: r2(ox), oy: r2(oy), oz: r2(oz), ex, ey, ez }, me.id);
      if (best) {
        applyDamage(me, best, WEAPONS[w].dmg);
        send(ws, { type: 'hit', target: best.id, dmg: WEAPONS[w].dmg, hp: best.hp, vest: best.vest });
        send(best.ws, { type: 'hurt', by: me.id, byName: me.name, dmg: WEAPONS[w].dmg,
                        hp: best.hp, vest: best.vest, alive: best.alive });
      }
    } else if (msg.type === 'use') {
      const now = Date.now();
      if (!me.alive || now - me.lastUse < 800) return;
      me.lastUse = now;
      if (msg.item === 'bandage' && me.hp < 100) me.hp = Math.min(100, me.hp + 25);
      else if (msg.item === 'vest') me.vest = 100;
      else return;
      send(ws, { type: 'stats', hp: me.hp, vest: me.vest });
      dirty = true;
    } else if (msg.type === 'chat') {
      const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      if (text) broadcastAll({ type: 'chat', id: me.id, name: me.name, text });
    }
  });
  ws.on('close', () => {
    const p = ws.playerId ? players.get(ws.playerId) : null;
    if (p && players.delete(ws.playerId)) {
      broadcastAll({ type: 'chat', name: 'SERVER', text: `${p.name} [${p.id}] keluar server.` });
      dirty = true;
    }
  });
  ws.on('error', () => {});
});

setInterval(() => {
  for (const c of wss.clients) {
    c.msgCount = 0;
    if (!c.isAlive) { c.terminate(); continue; }
    c.isAlive = false; c.ping();
  }
}, 1000);

const port = Number(process.env.PORT || 8080);
server.listen(port, '0.0.0.0', () => console.log(`FIVEC FFA server v2 listening on ${port}`));
