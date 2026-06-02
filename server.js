const crypto = require("node:crypto");
const path = require("node:path");
const express = require("express");
const http = require("node:http");
const { Server } = require("socket.io");

const PORT = Number(process.env.PORT || 3000);
const MESSAGE_TTL_MS = Number(process.env.MESSAGE_TTL_MS || 5 * 60 * 1000);
const MAX_MESSAGE_LENGTH = 700;

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: false
  }
});

const rooms = new Map();

app.use(express.static(path.join(__dirname, "public"), {
  etag: false,
  maxAge: 0
}));

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

function normaliseRoomId(value) {
  const cleaned = String(value || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 32);

  return cleaned || crypto.randomBytes(6).toString("hex");
}

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      id: roomId,
      messages: [],
      users: new Map()
    });
  }

  return rooms.get(roomId);
}

function publicMessage(message) {
  return {
    id: message.id,
    body: message.body,
    senderId: message.senderId,
    sentAt: message.sentAt,
    expiresAt: message.expiresAt
  };
}

function expireMessage(roomId, messageId) {
  const room = rooms.get(roomId);
  if (!room) return;

  const before = room.messages.length;
  room.messages = room.messages.filter((message) => message.id !== messageId);

  if (room.messages.length !== before) {
    io.to(roomId).emit("message-expired", { id: messageId });
  }

  if (room.users.size === 0 && room.messages.length === 0) {
    rooms.delete(roomId);
  }
}

function wipeRoom(roomId, reason) {
  const room = rooms.get(roomId);
  if (!room) return;

  room.messages = [];
  io.to(roomId).emit("room-cleared", { reason });

  if (room.users.size === 0) {
    rooms.delete(roomId);
  }
}

io.on("connection", (socket) => {
  socket.on("join-room", ({ roomId, displayName } = {}) => {
    const id = normaliseRoomId(roomId);
    const room = getRoom(id);
    const name = String(displayName || "ضيف").trim().slice(0, 24) || "ضيف";

    socket.data.roomId = id;
    socket.data.displayName = name;
    socket.join(id);

    room.users.set(socket.id, {
      id: socket.id,
      displayName: name,
      joinedAt: Date.now()
    });

    socket.emit("joined", {
      roomId: id,
      socketId: socket.id,
      messageTtlMs: MESSAGE_TTL_MS,
      messages: room.messages.map(publicMessage)
    });

    io.to(id).emit("presence", {
      count: room.users.size
    });
  });

  socket.on("send-message", ({ body } = {}) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room) return;

    const text = String(body || "").replace(/\s+/g, " ").trim();
    if (!text) return;

    const now = Date.now();
    const message = {
      id: crypto.randomUUID(),
      body: text.slice(0, MAX_MESSAGE_LENGTH),
      senderId: socket.id,
      sentAt: now,
      expiresAt: now + MESSAGE_TTL_MS
    };

    room.messages.push(message);
    io.to(roomId).emit("message", publicMessage(message));

    const timer = setTimeout(() => {
      expireMessage(roomId, message.id);
    }, MESSAGE_TTL_MS + 250);

    if (typeof timer.unref === "function") {
      timer.unref();
    }
  });

  socket.on("clear-room", ({ reason } = {}) => {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    wipeRoom(roomId, reason === "panic" ? "panic" : "manual");
  });

  socket.on("disconnect", () => {
    const roomId = socket.data.roomId;
    if (!roomId) return;

    const room = rooms.get(roomId);
    if (!room) return;

    room.users.delete(socket.id);
    wipeRoom(roomId, "left");

    if (rooms.has(roomId)) {
      io.to(roomId).emit("presence", {
        count: room.users.size
      });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Secret chat listening at http://localhost:${PORT}`);
});
