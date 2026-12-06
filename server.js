
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);

app.use(cors());
app.use(express.json({ limit: "2mb" }));
app.use(express.static(__dirname));

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_URL || "*",
    methods: ["GET", "POST"]
  }
});

// داده‌های موقت سرور
const users = new Map();
const chats = new Map();
const messages = new Map();
const onlineUsers = new Map();

function makeId() {
  return crypto.randomUUID();
}

function cleanText(value, max = 5000) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

// صفحه اصلی
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index2.html"));
});

// بررسی وضعیت سرور
app.get("/api/status", (req, res) => {
  res.json({
    online: true,
    name: "SYLØRA",
    users: users.size,
    chats: chats.size
  });
});

// ثبت‌نام ساده با نام کاربری
// توجه: این روش برای حساب واقعی و امن کافی نیست.
app.post("/api/login", (req, res) => {
  const username = cleanText(req.body.username, 30);

  if (!username) {
    return res.status(400).json({
      error: "نام کاربری الزامی است"
    });
  }

  let user = [...users.values()].find(
    item => item.username.toLowerCase() === username.toLowerCase()
  );

  if (!user) {
    user = {
      id: makeId(),
      username,
      createdAt: Date.now()
    };

    users.set(user.id, user);
  }

  res.json({
    success: true,
    user
  });
});

// ساخت گفتگو
app.post("/api/chats", (req, res) => {
  const title = cleanText(req.body.title, 80);
  const type = cleanText(req.body.type, 20);
  const members = Array.isArray(req.body.members)
    ? req.body.members.filter(id => users.has(id))
    : [];

  if (!title || !["private", "group", "channel"].includes(type)) {
    return res.status(400).json({
      error: "اطلاعات گفتگو نامعتبر است"
    });
  }

  const id = makeId();

  const chat = {
    id,
    title,
    type,
    members,
    createdAt: Date.now()
  };

  chats.set(id, chat);
  messages.set(id, []);

  res.json({
    success: true,
    chat
  });
});

// دریافت گفتگوها
app.get("/api/chats", (req, res) => {
  res.json([...chats.values()]);
});

// دریافت پیام‌های گفتگو
app.get("/api/chats/:id/messages", (req, res) => {
  const chatId = req.params.id;

  if (!chats.has(chatId)) {
    return res.status(404).json({
      error: "گفتگو پیدا نشد"
    });
  }

  res.json(messages.get(chatId) || []);
});

// اتصال Socket.IO
io.on("connection", socket => {
  console.log("Connected:", socket.id);

  socket.on("user:online", userId => {
    if (!users.has(userId)) return;

    socket.data.userId = userId;
    socket.join("user:" + userId);

    if (!onlineUsers.has(userId)) {
      onlineUsers.set(userId, new Set());
    }

    onlineUsers.get(userId).add(socket.id);

    io.emit("user:status", {
      userId,
      online: true
    });
  });

  // ورود به گفتگو
  socket.on("chat:join", chatId => {
    const userId = socket.data.userId;
    const chat = chats.get(chatId);

    if (!userId || !chat) return;
    if (!chat.members.includes(userId)) return;

    socket.join("chat:" + chatId);

    socket.emit("chat:messages", {
      chatId,
      messages: messages.get(chatId) || []
    });
  });

  // ارسال پیام
  socket.on("message:send", data => {
    const userId = socket.data.userId;

    if (!userId || !data) return;

    const chat = chats.get(data.chatId);
    if (!chat || !chat.members.includes(userId)) return;

    const text = cleanText(data.text);

    if (!text) return;

    const message = {
      id: makeId(),
      chatId: data.chatId,
      senderId: userId,
      text,
      createdAt: Date.now(),
      reactions: []
    };

    const chatMessages = messages.get(data.chatId) || [];

    chatMessages.push(message);
    messages.set(data.chatId, chatMessages);

    io.to("chat:" + data.chatId).emit(
      "message:new",
      message
    );
  });

  // واکنش به پیام
  socket.on("message:reaction", data => {
    const userId = socket.data.userId;

    if (!userId || !data) return;

    const chat = chats.get(data.chatId);
    if (!chat || !chat.members.includes(userId)) return;

    const chatMessages = messages.get(data.chatId) || [];

    const message = chatMessages.find(
      item => item.id === data.messageId
    );

    if (!message) return;

    message.reactions.push({
      userId,
      emoji: cleanText(data.emoji, 10)
    });

    io.to("chat:" + data.chatId).emit(
      "message:reaction",
      {
        chatId: data.chatId,
        messageId: data.messageId,
        reactions: message.reactions
      }
    );
  });

  // سیگنالینگ تماس WebRTC
  socket.on("call:signal", data => {
    const userId = socket.data.userId;

    if (!userId || !data) return;

    const chat = chats.get(data.chatId);

    if (!chat || !chat.members.includes(userId)) return;
    if (!chat.members.includes(data.targetUserId)) return;

    io.to("user:" + data.targetUserId).emit(
      "call:signal",
      {
        chatId: data.chatId,
        fromUserId: userId,
        signal: data.signal
      }
    );
  });

  // قطع اتصال
  socket.on("disconnect", () => {
    const userId = socket.data.userId;

    if (!userId || !onlineUsers.has(userId)) return;

    const sockets = onlineUsers.get(userId);
    sockets.delete(socket.id);

    if (sockets.size === 0) {
      onlineUsers.delete(userId);

      io.emit("user:status", {
        userId,
        online: false
      });
    }

    console.log("Disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 10000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("SYLØRA Server running on port " + PORT);
});
