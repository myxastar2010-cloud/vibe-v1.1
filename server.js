/**
 * WatchTogether (Vibe) — сервер совместного просмотра.
 * Express отдаёт статику из /public, Socket.IO держит реальное время:
 * комнаты, участники, роли, чат, синхронизация видео, WebRTC-сигналинг
 * (голос и камера).
 */
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { customAlphabet } = require('nanoid');

const app = express();
const server = http.createServer(app);
// До ~300 КБ на сообщение — хватает для миниатюры фото-аватара.
const io = new Server(server, { cors: { origin: '*' }, maxHttpBufferSize: 4e5 });

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, 'public')));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const genCode = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);

/** @type {Map<string, Room>} */
const rooms = new Map();

function makeRoom(code) {
  return {
    code,
    hostId: null,
    admins: new Set(),
    order: [],
    participants: new Map(),
    messages: [],
    video: { url: '', kind: 'none', playing: false, time: 0, rate: 1, updatedAt: Date.now() },
    seq: 0,
  };
}

function publicParticipant(p) {
  return { id: p.id, name: p.name, avatar: p.avatar, mic: p.mic, cam: p.cam };
}

function roomState(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    admins: [...room.admins],
    participants: room.order.map((id) => room.participants.get(id)).filter(Boolean).map(publicParticipant),
    messages: room.messages,
    video: room.video,
  };
}

function broadcastParticipants(room) {
  io.to(room.code).emit('participants:update', {
    hostId: room.hostId,
    admins: [...room.admins],
    participants: room.order.map((id) => room.participants.get(id)).filter(Boolean).map(publicParticipant),
  });
}

const isAdmin = (room, id) => room && room.admins.has(id);
const sanitizeName = (n) => (String(n || 'Гость').trim().slice(0, 24) || 'Гость');
const sanitizeAvatar = (a) => String(a ?? '0').slice(0, 300000); // индекс градиента ИЛИ data:URL фото

io.on('connection', (socket) => {
  socket.data.roomCode = null;
  const currentRoom = () => (socket.data.roomCode ? rooms.get(socket.data.roomCode) : null);

  function leaveRoom() {
    const room = currentRoom();
    if (!room) return;
    const wasHost = room.hostId === socket.id;
    room.participants.delete(socket.id);
    room.admins.delete(socket.id);
    room.order = room.order.filter((id) => id !== socket.id);
    socket.leave(room.code);
    socket.data.roomCode = null;
    socket.to(room.code).emit('rtc:peer-left', { id: socket.id });

    if (room.participants.size === 0) { rooms.delete(room.code); return; }
    if (wasHost) {
      const nextId = room.order[0];
      if (nextId) { room.hostId = nextId; room.admins.add(nextId); }
    }
    broadcastParticipants(room);
  }

  socket.on('room:create', ({ name, avatar } = {}, ack) => {
    leaveRoom();
    let code = genCode();
    while (rooms.has(code)) code = genCode();
    const room = makeRoom(code);
    rooms.set(code, room);
    const p = { id: socket.id, name: sanitizeName(name), avatar: sanitizeAvatar(avatar), mic: false, cam: false };
    room.participants.set(socket.id, p);
    room.order.push(socket.id);
    room.hostId = socket.id;
    room.admins.add(socket.id);
    socket.join(code);
    socket.data.roomCode = code;
    if (typeof ack === 'function') ack({ ok: true, self: publicParticipant(p), state: roomState(room) });
    broadcastParticipants(room);
  });

  socket.on('room:join', ({ code, name, avatar } = {}, ack) => {
    const key = String(code || '').trim().toUpperCase();
    const room = rooms.get(key);
    if (!room) { if (typeof ack === 'function') ack({ ok: false, error: 'Комната не найдена' }); return; }
    leaveRoom();
    const p = { id: socket.id, name: sanitizeName(name), avatar: sanitizeAvatar(avatar), mic: false, cam: false };
    room.participants.set(socket.id, p);
    room.order.push(socket.id);
    socket.join(room.code);
    socket.data.roomCode = room.code;
    const peers = room.order.filter((id) => id !== socket.id);
    if (typeof ack === 'function') ack({ ok: true, self: publicParticipant(p), state: roomState(room), peers });
    broadcastParticipants(room);
  });

  // ---------- ЧАТ ----------
  socket.on('chat:send', ({ text } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const clean = String(text || '').slice(0, 2000).trim();
    if (!clean) return;
    const author = room.participants.get(socket.id);
    const msg = {
      id: `${room.code}-${++room.seq}`,
      authorId: socket.id,
      authorName: author?.name || 'Гость',
      avatar: author?.avatar || '0',
      text: clean,
      ts: Date.now(),
      edited: false,
      reactions: [], // [{ userId, name, emoji }] — максимум одна на участника
    };
    room.messages.push(msg);
    if (room.messages.length > 300) room.messages.shift();
    io.to(room.code).emit('chat:new', msg);
  });

  socket.on('chat:edit', ({ id, text } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const msg = room.messages.find((m) => m.id === id);
    if (!msg || msg.authorId !== socket.id) return;
    const clean = String(text || '').slice(0, 2000).trim();
    if (!clean) return;
    msg.text = clean; msg.edited = true;
    io.to(room.code).emit('chat:edited', { id, text: clean });
  });

  socket.on('chat:delete', ({ id } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const idx = room.messages.findIndex((m) => m.id === id);
    if (idx === -1) return;
    const msg = room.messages[idx];
    if (msg.authorId !== socket.id && !isAdmin(room, socket.id)) return;
    room.messages.splice(idx, 1);
    io.to(room.code).emit('chat:deleted', { id });
  });

  // Одна реакция на участника: повтор той же — снимает, другая — заменяет.
  socket.on('chat:react', ({ id, emoji } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const msg = room.messages.find((m) => m.id === id);
    if (!msg) return;
    const e = String(emoji || '').slice(0, 8);
    if (!e) return;
    const me = room.participants.get(socket.id);
    const name = me?.name || 'Гость';
    const existing = msg.reactions.find((r) => r.userId === socket.id);
    if (existing && existing.emoji === e) {
      msg.reactions = msg.reactions.filter((r) => r.userId !== socket.id);
    } else if (existing) {
      existing.emoji = e; existing.name = name;
    } else {
      msg.reactions.push({ userId: socket.id, name, emoji: e });
    }
    io.to(room.code).emit('chat:reaction', { id, reactions: msg.reactions });
  });

  // ---------- РОЛИ ----------
  socket.on('admin:promote', ({ targetId } = {}) => {
    const room = currentRoom();
    if (!room || !isAdmin(room, socket.id)) return;
    if (!room.participants.has(targetId)) return;
    room.admins.add(targetId);
    broadcastParticipants(room);
  });
  socket.on('admin:demote', ({ targetId } = {}) => {
    const room = currentRoom();
    if (!room || socket.id !== room.hostId) return;
    if (targetId === room.hostId) return;
    room.admins.delete(targetId);
    broadcastParticipants(room);
  });
  socket.on('admin:kick', ({ targetId } = {}) => {
    const room = currentRoom();
    if (!room || !isAdmin(room, socket.id)) return;
    if (targetId === room.hostId) return;
    const target = io.sockets.sockets.get(targetId);
    if (target) { target.emit('kicked', { reason: 'Вас исключили из комнаты' }); }
    room.participants.delete(targetId);
    room.admins.delete(targetId);
    room.order = room.order.filter((id) => id !== targetId);
    if (target) { target.leave(room.code); target.data.roomCode = null; }
    socket.to(room.code).emit('rtc:peer-left', { id: targetId });
    broadcastParticipants(room);
  });
  socket.on('admin:setCode', ({ code } = {}, ack) => {
    const room = currentRoom();
    if (!room || socket.id !== room.hostId) return;
    const next = String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
    if (!next || rooms.has(next)) { if (typeof ack === 'function') ack({ ok: false, error: 'Код занят или некорректен' }); return; }
    rooms.delete(room.code);
    const old = room.code;
    room.code = next; rooms.set(next, room);
    for (const id of room.order) {
      const s = io.sockets.sockets.get(id);
      if (s) { s.leave(old); s.join(next); s.data.roomCode = next; }
    }
    io.to(next).emit('room:code-changed', { code: next });
    if (typeof ack === 'function') ack({ ok: true, code: next });
  });

  // ---------- ВИДЕО ----------
  socket.on('video:set', ({ url, kind } = {}) => {
    const room = currentRoom();
    if (!room || !isAdmin(room, socket.id)) return;
    room.video = { url: String(url || '').slice(0, 2000), kind: kind || 'iframe', playing: false, time: 0, rate: 1, updatedAt: Date.now() };
    io.to(room.code).emit('video:set', room.video);
  });
  socket.on('video:state', ({ playing, time, rate } = {}) => {
    const room = currentRoom();
    if (!room || !isAdmin(room, socket.id)) return;
    room.video.playing = !!playing;
    room.video.time = Number(time) || 0;
    room.video.rate = Number(rate) || 1;
    room.video.updatedAt = Date.now();
    socket.to(room.code).emit('video:state', room.video);
  });

  // ---------- МЕДИА / ПРОФИЛЬ ----------
  socket.on('media:state', ({ mic, cam } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const p = room.participants.get(socket.id);
    if (!p) return;
    if (typeof mic === 'boolean') p.mic = mic;
    if (typeof cam === 'boolean') p.cam = cam;
    broadcastParticipants(room);
  });
  socket.on('speaking', ({ speaking } = {}) => {
    const room = currentRoom();
    if (!room) return;
    socket.to(room.code).emit('speaking', { id: socket.id, speaking: !!speaking });
  });
  socket.on('profile:update', ({ name, avatar } = {}) => {
    const room = currentRoom();
    if (!room) return;
    const p = room.participants.get(socket.id);
    if (!p) return;
    if (name !== undefined) p.name = sanitizeName(name);
    if (avatar !== undefined) p.avatar = sanitizeAvatar(avatar);
    broadcastParticipants(room);
  });

  // ---------- WebRTC ----------
  socket.on('rtc:signal', ({ targetId, data } = {}) => {
    if (!targetId || !data) return;
    io.to(targetId).emit('rtc:signal', { fromId: socket.id, data });
  });

  socket.on('disconnect', () => leaveRoom());
  socket.on('room:leave', () => leaveRoom());
});

server.listen(PORT, () => console.log(`Vibe запущен на http://localhost:${PORT}`));
