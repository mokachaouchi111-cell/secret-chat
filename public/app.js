(function () {
  const SAFE_EXIT_URL = "https://www.google.com";
  const DEFAULT_TTL_MS = 5 * 60 * 1000;

  const socket = io({
    transports: ["websocket", "polling"]
  });

  const els = {
    roomCode: document.getElementById("roomCode"),
    copyLink: document.getElementById("copyLink"),
    panicButton: document.getElementById("panicButton"),
    connectionDot: document.getElementById("connectionDot"),
    connectionState: document.getElementById("connectionState"),
    presence: document.getElementById("presence"),
    messages: document.getElementById("messages"),
    form: document.getElementById("messageForm"),
    input: document.getElementById("messageInput"),
    shield: document.getElementById("privacyShield")
  };

  let socketId = "";
  let ttlMs = DEFAULT_TTL_MS;
  let roomId = getRoomId();
  let messages = new Map();
  let tickTimer = null;

  els.roomCode.textContent = roomId;
  setConnection("connecting");

  socket.on("connect", () => {
    setConnection("online");
    socket.emit("join-room", {
      roomId,
      displayName: "ضيف"
    });
  });

  socket.on("disconnect", () => {
    setConnection("offline");
  });

  socket.on("joined", (payload) => {
    socketId = payload.socketId;
    roomId = payload.roomId;
    ttlMs = payload.messageTtlMs || DEFAULT_TTL_MS;
    els.roomCode.textContent = roomId;
    messages = new Map((payload.messages || []).map((message) => [message.id, message]));
    renderMessages();
    startTicker();
  });

  socket.on("presence", ({ count }) => {
    els.presence.textContent = `${count} متصل`;
  });

  socket.on("message", (message) => {
    messages.set(message.id, message);
    renderMessages();
  });

  socket.on("message-expired", ({ id }) => {
    messages.delete(id);
    renderMessages();
  });

  socket.on("room-cleared", ({ reason }) => {
    messages.clear();
    renderMessages(reason === "panic" ? "تم إغلاق الغرفة" : "تم مسح المحادثة");
  });

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    sendMessage();
  });

  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });

  els.input.addEventListener("input", resizeInput);

  els.copyLink.addEventListener("click", async () => {
    const url = new URL(window.location.href);
    url.searchParams.set("room", roomId);

    try {
      await navigator.clipboard.writeText(url.toString());
      flashStatus("تم نسخ الرابط");
    } catch {
      flashStatus(url.toString());
    }
  });

  els.panicButton.addEventListener("click", panicExit);

  window.addEventListener("beforeunload", () => {
    socket.emit("clear-room", { reason: "left" });
    socket.disconnect();
  });

  window.addEventListener("pagehide", () => {
    socket.emit("clear-room", { reason: "left" });
  });

  document.addEventListener("visibilitychange", () => {
    setPrivacyShield(document.hidden);
  });

  window.addEventListener("blur", () => setPrivacyShield(true));
  window.addEventListener("focus", () => setPrivacyShield(false));

  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
  });

  document.addEventListener("copy", (event) => {
    if (!event.target.closest("textarea")) {
      event.preventDefault();
    }
  });

  document.addEventListener("keyup", async (event) => {
    if (event.key === "PrintScreen") {
      setPrivacyShield(true);
      try {
        await navigator.clipboard.writeText("");
      } catch {
        // Some browsers block clipboard writes outside trusted user gestures.
      }
      setTimeout(() => setPrivacyShield(false), 1200);
    }
  });

  function getRoomId() {
    const url = new URL(window.location.href);
    const existing = url.searchParams.get("room");
    if (existing) return cleanRoom(existing);

    const generated = crypto.getRandomValues(new Uint8Array(6))
      .reduce((result, value) => result + value.toString(16).padStart(2, "0"), "");

    url.searchParams.set("room", generated);
    history.replaceState(null, "", url);
    return generated;
  }

  function cleanRoom(value) {
    return String(value || "")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 32) || "room";
  }

  function sendMessage() {
    const body = els.input.value.trim();
    if (!body) return;

    socket.emit("send-message", { body });
    els.input.value = "";
    resizeInput();
    els.input.focus();
  }

  function renderMessages(emptyText) {
    els.messages.replaceChildren();

    const ordered = Array.from(messages.values()).sort((a, b) => a.sentAt - b.sentAt);

    if (ordered.length === 0) {
      const item = document.createElement("li");
      item.className = "empty";
      item.textContent = emptyText || "لا توجد رسائل";
      els.messages.appendChild(item);
      return;
    }

    for (const message of ordered) {
      const item = document.createElement("li");
      item.className = `message ${message.senderId === socketId ? "mine" : "theirs"}`;
      item.dataset.id = message.id;

      const body = document.createElement("span");
      body.className = "body";
      body.textContent = message.body;

      const ttl = document.createElement("span");
      ttl.className = "ttl";
      ttl.dataset.expiresAt = message.expiresAt;
      ttl.textContent = remainingLabel(message.expiresAt);

      item.append(body, ttl);
      els.messages.appendChild(item);
    }

    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function startTicker() {
    if (tickTimer) clearInterval(tickTimer);

    tickTimer = setInterval(() => {
      const now = Date.now();
      let removed = false;

      for (const [id, message] of messages) {
        if (message.expiresAt <= now) {
          messages.delete(id);
          removed = true;
        }
      }

      if (removed) {
        renderMessages();
      } else {
        updateTimers();
      }
    }, 1000);
  }

  function updateTimers() {
    for (const ttl of els.messages.querySelectorAll(".ttl")) {
      ttl.textContent = remainingLabel(Number(ttl.dataset.expiresAt));
    }
  }

  function remainingLabel(expiresAt) {
    const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const minutes = Math.floor(seconds / 60);
    const rest = String(seconds % 60).padStart(2, "0");
    return `${minutes}:${rest}`;
  }

  function resizeInput() {
    els.input.style.height = "auto";
    els.input.style.height = `${Math.min(140, els.input.scrollHeight)}px`;
  }

  function setConnection(state) {
    const labels = {
      connecting: "جار الاتصال",
      online: "متصل",
      offline: "انقطع الاتصال"
    };

    els.connectionState.textContent = labels[state] || labels.connecting;
    els.connectionDot.classList.toggle("online", state === "online");
    els.connectionDot.classList.toggle("offline", state === "offline");
  }

  function setPrivacyShield(active) {
    document.body.classList.toggle("shielded", active);
    els.shield.classList.toggle("active", active);
  }

  function panicExit() {
    messages.clear();
    renderMessages("تم الإغلاق");
    setPrivacyShield(true);
    socket.emit("clear-room", { reason: "panic" });
    socket.disconnect();
    window.location.replace(SAFE_EXIT_URL);
  }

  function flashStatus(text) {
    const previous = els.connectionState.textContent;
    els.connectionState.textContent = text;
    setTimeout(() => {
      els.connectionState.textContent = socket.connected ? previous : "انقطع الاتصال";
    }, 1400);
  }
}());
