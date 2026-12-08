const jwt = require("jsonwebtoken");
const { AccessToken } = require("livekit-server-sdk");
const { User } = require("./models");

const waitingQueue = [];
const rooms = new Map();
const lastPartners = new Map();
const browserSessions = new Map();

let roomCounter = 0;

const canReveal = (entry) =>
  Boolean(
    entry.a.userId && entry.b.userId && entry.a.userId !== entry.b.userId,
  );

// True when two sockets belong to the same logged-in account
// (two tabs, two devices, a ghost socket from an old tab...).
const isSamePerson = (socketA, socketB) =>
  Boolean(
    socketA?.userId &&
    socketB?.userId &&
    String(socketA.userId) === String(socketB.userId),
  );

const partnerOf = (entry, socket) => (entry.a === socket ? entry.b : entry.a);

const getEntry = (socket, room) => {
  const entry = typeof room === "string" ? rooms.get(room) : null;

  return entry && (entry.a === socket || entry.b === socket) ? entry : null;
};

const removeFromQueue = (socket) => {
  const index = waitingQueue.indexOf(socket);

  if (index !== -1) {
    waitingQueue.splice(index, 1);
  }
};

const claimBrowserSession = (socket) => {
  const browserId = socket.browserId;

  // Fallback for clients that haven't sent a browser ID yet.
  if (!browserId) return true;

  const existingSocket = browserSessions.get(browserId);

  if (existingSocket && existingSocket !== socket) {
    if (existingSocket.connected) {
      socket.emit("match:already-active");
      return false;
    }

    browserSessions.delete(browserId);
  }

  browserSessions.set(browserId, socket);
  return true;
};

const releaseBrowserSession = (socket) => {
  const browserId = socket.browserId;

  if (browserId && browserSessions.get(browserId) === socket) {
    browserSessions.delete(browserId);
  }
};

const getActiveRoom = (socket) => {
  for (const [room, entry] of rooms.entries()) {
    if (entry.a === socket || entry.b === socket) {
      return room;
    }
  }

  return null;
};

const loadPublicUser = async (id) => {
  const user = await User.findByPk(id, {
    attributes: ["id", "username", "firstName", "lastName", "avatarUrl"],
  });

  return user
    ? {
        id: user.id,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        avatarUrl: user.avatarUrl,
      }
    : null;
};

const stateFor = async (entry, socket) => {
  if (!canReveal(entry)) {
    return { available: false };
  }

  if (entry.status === "pending") {
    return {
      available: true,
      status:
        entry.requester === socket ? "requested_by_me" : "requested_by_them",
    };
  }

  if (entry.status === "revealed") {
    return {
      available: true,
      status: "revealed",
      partner: await loadPublicUser(partnerOf(entry, socket).userId),
    };
  }

  return {
    available: true,
    status: entry.status,
  };
};

const addRevealListeners = (socket) => {
  socket.on("reveal:state", async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};

    try {
      const entry = getEntry(socket, payload && payload.room);

      reply(entry ? await stateFor(entry, socket) : { available: false });
    } catch (err) {
      reply({ available: false });
    }
  });

  socket.on("reveal:request", (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};
    const room = payload && payload.room;
    const entry = getEntry(socket, room);

    if (!entry || !canReveal(entry)) {
      return reply({
        ok: false,
        error: "Reveal isn't available in this chat.",
      });
    }

    if (entry.status === "revealed") {
      return reply({
        ok: false,
        error: "Names are already revealed.",
      });
    }

    if (entry.status === "declined") {
      return reply({
        ok: false,
        error: "Your partner declined to reveal.",
      });
    }

    if (entry.status === "pending") {
      return reply({
        ok: false,
        error:
          entry.requester === socket
            ? "Request already sent."
            : "Your partner already asked. Respond to their request.",
      });
    }

    entry.status = "pending";
    entry.requester = socket;

    partnerOf(entry, socket).emit("reveal:requested", { room });

    reply({ ok: true });
  });

  socket.on("reveal:respond", async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};

    try {
      const room = payload && payload.room;
      const entry = getEntry(socket, room);

      if (
        !entry ||
        !canReveal(entry) ||
        entry.status !== "pending" ||
        entry.requester === socket
      ) {
        return reply({
          ok: false,
          error: "There's no request to respond to.",
        });
      }

      if (!(payload && payload.accept === true)) {
        entry.status = "declined";

        entry.requester.emit("reveal:declined", { room });

        return reply({ ok: true });
      }

      entry.status = "revealed";

      const [userA, userB] = await Promise.all([
        loadPublicUser(entry.a.userId),
        loadPublicUser(entry.b.userId),
      ]);

      if (!userA || !userB) {
        entry.status = "none";

        return reply({
          ok: false,
          error: "Could not load profiles.",
        });
      }

      entry.a.emit("reveal:accepted", {
        room,
        partner: userB,
      });

      entry.b.emit("reveal:accepted", {
        room,
        partner: userA,
      });

      reply({ ok: true });
    } catch (err) {
      console.error("reveal:respond error:", err);

      reply({
        ok: false,
        error: "Something went wrong.",
      });
    }
  });
};

// --------------------------------
// VIDEO (LiveKit token for a match)
// --------------------------------

const addVideoListeners = (socket) => {
  socket.on("video:token", async (payload, ack) => {
    const reply = typeof ack === "function" ? ack : () => {};

    try {
      const room = payload && payload.room;

      // Only someone who is actually in this match can get a token for it.
      if (!getEntry(socket, room)) {
        return reply({ ok: false, error: "Not in this chat." });
      }

      if (
        !process.env.LIVEKIT_URL ||
        !process.env.LIVEKIT_API_KEY ||
        !process.env.LIVEKIT_API_SECRET
      ) {
        return reply({ ok: false, error: "Video isn't configured." });
      }

      const accessToken = new AccessToken(
        process.env.LIVEKIT_API_KEY,
        process.env.LIVEKIT_API_SECRET,
        {
          identity: socket.id,
          ttl: "15m",
        },
      );

      accessToken.addGrant({
        roomJoin: true,
        room: `match-${room}`,
        canPublish: true,
        canSubscribe: true,
      });

      reply({
        ok: true,
        serverUrl: process.env.LIVEKIT_URL,
        token: await accessToken.toJwt(),
      });
    } catch (err) {
      console.error("video:token error:", err);

      reply({ ok: false, error: "Could not start video." });
    }
  });
};

module.exports = function (io) {
  // Optional JWT authentication for logged-in users.
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth && socket.handshake.auth.token;

      if (token) {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const user = await User.findByPk(decoded.userId, {
          attributes: ["id"],
        });

        if (user) {
          socket.userId = user.id;
        }
      }
    } catch (err) {
      // Invalid or expired token: continue as anonymous.
    }

    // ADD THIS BLOCK HERE
    const browserId = socket.handshake.auth?.browserId;

    if (
      typeof browserId === "string" &&
      browserId.length > 0 &&
      browserId.length <= 128
    ) {
      socket.browserId = browserId;
    }

    next();
  });

  const matchUsers = (socketA, socketB) => {
    if (
      !socketA?.connected ||
      !socketB?.connected ||
      socketA === socketB ||
      isSamePerson(socketA, socketB) ||
      getActiveRoom(socketA) ||
      getActiveRoom(socketB)
    ) {
      return false;
    }

    removeFromQueue(socketA);
    removeFromQueue(socketB);

    const room = `room-${socketA.id}-${socketB.id}-${++roomCounter}`;

    socketA.join(room);
    socketB.join(room);

    rooms.set(room, {
      a: socketA,
      b: socketB,
      status: "none",
      requester: null,
    });

    lastPartners.set(socketA.id, socketB.id);
    lastPartners.set(socketB.id, socketA.id);

    socketA.emit("matched", { room });
    socketB.emit("matched", { room });

    console.log(`Matched ${socketA.id} with ${socketB.id} in ${room}`);

    return true;
  };

  const findMatch = (socket) => {
    if (!socket.connected || getActiveRoom(socket)) {
      return;
    }

    removeFromQueue(socket);

    // Remove stale sockets and sockets already in a room.
    for (let i = waitingQueue.length - 1; i >= 0; i--) {
      const queuedSocket = waitingQueue[i];

      if (!queuedSocket.connected || getActiveRoom(queuedSocket)) {
        waitingQueue.splice(i, 1);
      }
    }

    // Find someone other than the previous partner,
    // and never another socket of the same logged-in user.
    const previousPartnerId = lastPartners.get(socket.id);

    const partnerIndex = waitingQueue.findIndex(
      (candidate) =>
        candidate !== socket &&
        candidate.connected &&
        !getActiveRoom(candidate) &&
        !isSamePerson(candidate, socket) &&
        candidate.id !== previousPartnerId,
    );

    if (partnerIndex !== -1) {
      const partner = waitingQueue.splice(partnerIndex, 1)[0];

      if (matchUsers(partner, socket)) {
        return;
      }

      // matchUsers refused. Put the partner back so they don't get
      // lost from the queue (that would leave them stuck on "Looking").
      if (
        partner.connected &&
        !getActiveRoom(partner) &&
        !waitingQueue.includes(partner)
      ) {
        waitingQueue.unshift(partner);
      }
    }

    // Nobody suitable is waiting. Add this socket to the queue.
    if (!waitingQueue.includes(socket)) {
      waitingQueue.push(socket);
    }

    socket.emit("waiting");

    console.log(
      `Socket ${socket.id} added to matchmaking queue (queue size: ${waitingQueue.length})`,
    );
  };

  const endRoom = (
    socket,
    room,
    {
      reason = "partner-disconnected",
      requeue = true,
      requeueSelf = true,
    } = {},
  ) => {
    const entry = getEntry(socket, room);

    if (!entry) {
      return;
    }

    const partner = partnerOf(entry, socket);

    // Delete first to prevent duplicate endings.
    rooms.delete(room);

    socket.leave(room);
    partner.leave(room);

    const participants = [socket, partner];

    participants.forEach((participant) => {
      if (participant.connected) {
        participant.emit("match-ended", {
          room,
          reason:
            participant === socket
              ? reason
              : reason === "you-next"
                ? "partner-next"
                : reason,
        });
      }
    });

    console.log(`Session ended: ${room}`);

    if (requeue) {
      // Queue the users again. The previous-partner check prevents
      // them from immediately being paired with each other again.
      participants.forEach((participant) => {
        // Someone who left the page must NOT go back into the queue.
        if (participant === socket && !requeueSelf) {
          return;
        }

        if (participant.connected) {
          findMatch(participant);
        }
      });
    }
  };

  io.on("connection", (socket) => {
console.log("MATCH SOCKET CONNECTED:", {
  socketId: socket.id,
  userId: socket.userId || "ANONYMOUS",
});

socket.on("disconnect", (reason) => {
  console.log("MATCH SOCKET DISCONNECTED:", {
    socketId: socket.id,
    userId: socket.userId || "ANONYMOUS",
    reason,
  });
});
    // Give each authenticated user a private Socket.IO room.
    // Friend-request notifications can be sent to this room.
    if (socket.userId) {
      socket.join(`user:${socket.userId}`);
    }

socket.on("find-match", () => {
  if (!claimBrowserSession(socket)) return;

  findMatch(socket);
});

    // Lets the client ask "which room am I in right now?".
    // Used as a safety net if a "matched" event was ever missed.
    socket.on("match:sync", (payload, ack) => {
      const reply = typeof ack === "function" ? ack : () => {};

      reply({ room: getActiveRoom(socket) });
    });

    socket.on("chat message", ({ room, message } = {}) => {
      if (
        typeof message !== "string" ||
        !message.trim() ||
        !getEntry(socket, room)
      ) {
        return;
      }

      io.to(room).emit("chat message", {
        message,
        sender: socket.id,
      });
    });

    socket.on("typing", ({ room } = {}) => {
      if (!getEntry(socket, room)) {
        return;
      }

      socket.to(room).emit("partner-typing", {
        sender: socket.id,
      });
    });

    // Both the old end-session event and the new Next event
    // end the current match and automatically restart searching.
    socket.on("next", ({ room } = {}) => {
      endRoom(socket, room, {
        reason: "you-next",
        requeue: true,
      });
    });

    socket.on("end session", ({ room } = {}) => {
      endRoom(socket, room, {
        reason: "you-next",
        requeue: true,
      });
    });

    // The user left the MatchPage (Leave matchmaking, navigated away...).
    // Remove them from the queue and free their partner, but do NOT
    // search again for the person who left.
socket.on("leave-match", () => {
  removeFromQueue(socket);
  releaseBrowserSession(socket);

  const room = getActiveRoom(socket);

  if (room) {
    endRoom(socket, room, {
      reason: "you-next",
      requeue: true,
      requeueSelf: false,
    });
  }
});

    addRevealListeners(socket);
    addVideoListeners(socket);

    socket.on("disconnect", () => {
      console.log(`User disconnected: ${socket.id}`);

      removeFromQueue(socket);
      releaseBrowserSession(socket);

      const room = getActiveRoom(socket);

      if (room) {
        endRoom(socket, room, {
          reason: "partner-disconnected",
          requeue: true,
        });
      }

      lastPartners.delete(socket.id);
    });
  });
};
