import http from "node:http";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 8080);
const TICK = 1 / 20;
const ROUND_TIME = 120;
const MAX = 10;
const rooms = new Map();

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end("Art of War match server");
});
const wss = new WebSocketServer({ server, path: "/ws" });

function send(ws, data) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}
function broadcast(room, data, except) {
  for (const p of room.players.values())
    if (p.ws !== except) send(p.ws, data);
}
function blocked(room, x, y) {
  if (!room.map) return false;
  if (x < 0 || y < 0 || x >= room.map.w || y >= room.map.h) return true;
  const row = room.map.rows[Math.floor(y)] || "";
  const c = row[Math.floor(x)] || "V";
  return c !== "." && c !== "H";
}
function lineClear(room, x1, y1, x2, y2) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(2, Math.ceil(d * 4));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (blocked(room, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)) return false;
  }
  return true;
}
function pub(p) {
  return {
    id: p.id, name: p.name, avatar: p.avatar, team: p.team,
    x: p.x, y: p.y, z: p.z, angle: p.angle,
    health: p.health, shots: p.shots, alive: p.alive,
  };
}
function spawn(room) {
  const s = room.spawns?.[0] || { x: 10, y: 25 };
  const t = room.spawns?.[1] || { x: 50, y: 25 };
  for (const p of room.players.values()) {
    const point = p.team === 0 ? s : t;
    p.x = point.x; p.y = point.y; p.z = 0;
    p.health = 3; p.alive = true; p.fireAt = 0;
  }
}
function snapshot(room) {
  return {
    type: "snapshot", phase: room.phase, time: Math.ceil(room.time),
    round: room.round, scores: room.scores,
    players: [...room.players.values()].map(pub),
  };
}
function endRound(room, winner) {
  if (room.phase !== "live") return;
  room.phase = "roundend";
  room.time = 4;
  room.scores[winner] += 1;
  broadcast(room, { type: "round", ...snapshot(room) });
}
function tickRoom(room, dt) {
  if (room.players.size < 2) {
    if (room.phase !== "waiting") {
      room.phase = "waiting"; room.time = ROUND_TIME;
    }
    return;
  }
  if (room.phase === "waiting") {
    room.phase = "live"; room.time = ROUND_TIME; spawn(room);
    broadcast(room, { type: "round", ...snapshot(room) });
  } else if (room.phase === "roundend") {
    room.time -= dt;
    if (room.time <= 0) {
      room.round += 1; room.phase = "live"; room.time = ROUND_TIME; spawn(room);
      broadcast(room, { type: "round", ...snapshot(room) });
    }
    return;
  }
  room.time -= dt;
  if (room.time <= 0) {
    const a = [...room.players.values()].filter((p) => p.team === 0 && p.alive).length;
    const b = [...room.players.values()].filter((p) => p.team === 1 && p.alive).length;
    endRound(room, a > b ? 0 : 1);
    return;
  }
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    const mx = Number(p.input?.mx) || 0;
    const my = Number(p.input?.my) || 0;
    let len = Math.hypot(mx, my);
    if (len > 1) { p.input.mx /= len; p.input.my /= len; len = 1; }
    if (len > 0.01 && room.map) {
      const speed = 4.2;
      const nx = p.x + mx * speed * dt;
      const ny = p.y + my * speed * dt;
      if (!blocked(room, nx, p.y)) p.x = nx;
      if (!blocked(room, p.x, ny)) p.y = ny;
      p.moving = true;
    } else p.moving = false;
    if (typeof p.input?.angle === "number") p.angle = p.input.angle;
    if (p.input?.jump && p.z <= 0.01) p.z = 0.7;
    p.z = Math.max(0, p.z - 3.2 * dt);
    if (p.input?.crouch) p.crouch = true; else p.crouch = false;
    if (p.input?.fire && room.time > 0) {
      p.fireAt -= dt;
      if (p.fireAt <= 0) {
        p.fireAt = 1.05;
        p.shots += 1;
        broadcast(room, { type: "shot", id: p.id });
        let best = null, bestDist = 22;
        for (const o of room.players.values()) {
          if (o.team === p.team || !o.alive) continue;
          const d = Math.hypot(o.x - p.x, o.y - p.y);
          if (d > bestDist) continue;
          const ang = Math.atan2(o.y - p.y, o.x - p.x);
          const diff = Math.abs(Math.atan2(Math.sin(ang - p.angle), Math.cos(ang - p.angle)));
          if (diff > 0.28) continue;
          if (!lineClear(room, p.x, p.y, o.x, o.y)) continue;
          best = o; bestDist = d;
        }
        if (best) {
          best.health -= 1;
          if (best.health <= 0) { best.health = 0; best.alive = false; }
          broadcast(room, { type: "damage", id: best.id, health: best.health, from: p.id });
        }
      }
    } else p.fireAt = Math.min(p.fireAt, 0.2);
  }
  const aliveA = [...room.players.values()].filter((p) => p.team === 0 && p.alive).length;
  const aliveB = [...room.players.values()].filter((p) => p.team === 1 && p.alive).length;
  if (aliveA === 0 || aliveB === 0) endRound(room, aliveA > 0 ? 0 : 1);
}

const ticker = setInterval(() => {
  for (const room of rooms.values()) {
    tickRoom(room, TICK);
    if (!room.lastSnap || Date.now() - room.lastSnap > 100) {
      room.lastSnap = Date.now();
      broadcast(room, snapshot(room));
    }
  }
}, 50);

wss.on("connection", (ws, req) => {
  const u = new URL(req.url || "/", "http://localhost");
  const roomId = (u.searchParams.get("room") || "").slice(0, 80);
  const id = (u.searchParams.get("id") || "").slice(0, 80);
  const name = (u.searchParams.get("name") || "Игрок").slice(0, 14);
  const team = Number(u.searchParams.get("team")) === 1 ? 1 : 0;
  if (!roomId || !id) return ws.close(1008, "room and id required");

  let room = rooms.get(roomId);
  if (!room) {
    room = { players: new Map(), hostId: id, phase: "waiting", time: ROUND_TIME, round: 1, scores: [0, 0], map: null, spawns: null, lastSnap: 0 };
    rooms.set(roomId, room);
  }
  if (room.players.size >= MAX) { send(ws, { type: "error", error: "room_full" }); return ws.close(1008, "room full"); }
  const old = room.players.get(id);
  if (old && old.ws !== ws) { try { old.ws.close(1000, "replaced"); } catch {} }
  const point = room.spawns?.[team] || { x: team === 0 ? 10 : 50, y: 25 };
  const p = { ws, id, name, avatar: "", team, x: point.x, y: point.y, z: 0, angle: 0, health: 3, shots: 0, alive: true, input: {}, fireAt: 0, moving: false, crouch: false };
  room.players.set(id, p);
  ws.roomId = roomId; ws.playerId = id; ws.alive = true;
  ws.on("pong", () => { ws.alive = true; });

  send(ws, { type: "welcome", id, hostId: room.hostId, phase: room.phase, round: room.round, scores: room.scores, players: [...room.players.values()].map(pub) });
  broadcast(room, { type: "joined", player: pub(p) }, ws);

  ws.on("message", (raw) => {
    let msg; try { msg = JSON.parse(String(raw)); } catch { return; }
    if (!msg || typeof msg.type !== "string") return;
    if (msg.type === "profile") { p.avatar = typeof msg.avatar === "string" ? msg.avatar : ""; broadcast(room, { type: "profile", player: pub(p) }, ws); return; }
    if (msg.type === "team") { p.team = msg.team === 1 ? 1 : 0; broadcast(room, { type: "profile", player: pub(p) }, ws); return; }
    if (msg.type === "start") {
      if (id !== room.hostId) return;
      if (room.phase === "live") return;
      if (room.players.size < 2) { send(ws, { type: "error", error: "need_players" }); return; }
      room.map = msg.map && Array.isArray(msg.map.rows) ? { w: Number(msg.map.w) || 60, h: Number(msg.map.h) || 44, rows: msg.map.rows.map(String) } : null;
      room.spawns = msg.spawns || null;
      room.phase = "live"; room.time = ROUND_TIME; room.round = 1; room.scores = [0, 0];
      spawn(room);
      broadcast(room, { type: "round", mapId: msg.mapId, modeId: msg.modeId, ...snapshot(room) });
      return;
    }
    if (msg.type === "input") {
      p.input = { mx: Number(msg.mx) || 0, my: Number(msg.my) || 0, angle: Number(msg.angle) || 0, jump: !!msg.jump, crouch: !!msg.crouch, fire: !!msg.fire };
      return;
    }
    if (msg.type === "leave") ws.close(1000, "leave");
  });

  ws.on("close", () => {
    const r = rooms.get(roomId);
    if (!r) return;
    const current = r.players.get(id);
    if (!current || current.ws !== ws) return;
    r.players.delete(id);
    broadcast(r, { type: "left", id });
    if (r.players.size === 0) { clearInterval(r.timer); rooms.delete(roomId); }
    else if (r.hostId === id) r.hostId = r.players.keys().next().value;
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.alive === false) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch {}
  }
}, 30000);

server.listen(PORT, () => console.log("match server on " + PORT));
