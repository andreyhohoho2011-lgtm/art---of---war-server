import http from "node:http";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 8080);
const rooms = new Map();
const MAX = 10;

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
  for (const p of room.players.values()) {
    if (p.ws !== except) send(p.ws, data);
  }
}

wss.on("connection", (ws, req) => {
  const u = new URL(req.url || "/", "http://localhost");
  const roomId = (u.searchParams.get("room") || "").slice(0, 80);
  const id = (u.searchParams.get("id") || "").slice(0, 80);
  const name = (u.searchParams.get("name") || "Игрок").slice(0, 14);
  const team = Number(u.searchParams.get("team")) === 1 ? 1 : 0;

  if (!roomId || !id) return ws.close(1008, "room and id required");

  let room = rooms.get(roomId);
  if (!room) {
    room = { players: new Map(), hostId: id };
    rooms.set(roomId, room);
  }
  if (room.players.size >= MAX) {
    send(ws, { type: "error", error: "room_full" });
    return ws.close(1008, "room full");
  }

  const old = room.players.get(id);
  if (old && old.ws !== ws) {
    try { old.ws.close(1000, "replaced"); } catch {}
  }

  const player = {
    ws, id, name, team,
    x: 0, y: 0, z: 0, angle: 0,
    health: 3, shots: 0, alive: true,
  };
  room.players.set(id, player);
  ws.roomId = roomId;
  ws.playerId = id;
  ws.alive = true;
  ws.on("pong", () => { ws.alive = true; });

  send(ws, {
    type: "welcome",
    id,
    hostId: room.hostId,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, team: p.team, x: p.x, y: p.y, z: p.z,
      angle: p.angle, health: p.health, shots: p.shots, alive: p.alive,
    })),
  });

  broadcast(room, {
    type: "joined",
    player: { id, name, team, x: 0, y: 0, z: 0, angle: 0, health: 3, shots: 0, alive: true },
  }, ws);

  ws.on("message", (raw) => {
    let m;
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (!m || typeof m.type !== "string") return;

    if (m.type === "state") {
      player.x = Number(m.x) || 0;
      player.y = Number(m.y) || 0;
      player.z = Number(m.z) || 0;
      player.angle = Number(m.angle) || 0;
      player.health = Number(m.health) || 0;
      player.shots = Number(m.shots) || 0;
      player.alive = m.alive !== false;

      broadcast(room, {
        type: "state",
        player: {
          id, name, team, x: player.x, y: player.y, z: player.z,
          angle: player.angle, health: player.health,
          shots: player.shots, alive: player.alive,
        },
      }, ws);
      return;
    }

    if (m.type === "hit") {
      const target = room.players.get(String(m.to || ""));
      if (target) send(target.ws, { type: "hit", from: id, amount: Number(m.amount) || 1 });
      return;
    }

    if (m.type === "start") {
      if (id !== room.hostId) return;
      broadcast(room, { type: "start", mapId: m.mapId, modeId: m.modeId, seed: m.seed });
    }
  });

  ws.on("close", () => {
    const r = rooms.get(roomId);
    if (!r) return;
    r.players.delete(id);
    broadcast(r, { type: "left", id });
    if (r.players.size === 0) rooms.delete(roomId);
    else if (r.hostId === id) r.hostId = r.players.keys().next().value;
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    try { ws.ping(); } catch {}
  }
}, 30000);

server.listen(PORT, () => console.log("match server on " + PORT));
