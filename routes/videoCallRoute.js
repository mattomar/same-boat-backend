const express = require("express");
const router = express.Router();

const authenticateToken = require("../middlewares/auth");
const { AccessToken } = require("livekit-server-sdk");
const { randomUUID } = require("crypto");
const { Op } = require("sequelize");

const { VideoCall, Block } = require("../models");
const dm = require("../services/dmService");
const { emitters: dmEmitters } = require("../socket/dmSocket");

router.use(authenticateToken);

// --------------------------------------------------
// CONSTANTS
// --------------------------------------------------

const CALL_TIMEOUT = 30 * 1000;

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

const getUserId = (req) => Number(req.user.id);

const getCall = async (callId) => {
  const id = Number(callId);

  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return VideoCall.findByPk(id);
};

const isParticipant = (call, userId) =>
  call &&
  (Number(call.callerId) === Number(userId) ||
    Number(call.recipientId) === Number(userId));

const getDmNamespace = (req) => {
  const io = req.app.get("io");
  return io ? io.of("/dm") : null;
};

const userRoom = (userId) => `dm:user:${userId}`;

const emitToUsers = (req, userIds, event, payload) => {
  const nsp = getDmNamespace(req);
  if (!nsp) return;

  for (const userId of userIds) {
    nsp.to(userRoom(userId)).emit(event, payload);
  }
};

const isBlocked = async (userA, userB) => {
  const block = await Block.findOne({
    where: {
      [Op.or]: [
        { blockerId: userA, blockedUserId: userB },
        { blockerId: userB, blockedUserId: userA },
      ],
    },
  });

  return Boolean(block);
};

const getOtherUserId = (conversation, userId) => {
  if (Number(conversation.user1Id) === Number(userId)) {
    return Number(conversation.user2Id);
  }

  if (Number(conversation.user2Id) === Number(userId)) {
    return Number(conversation.user1Id);
  }

  return null;
};

const callPayload = (call) => ({
  id: call.id,
  conversationId: call.conversationId,
  callerId: call.callerId,
  recipientId: call.recipientId,
  status: call.status,
  startedAt: call.startedAt,
  answeredAt: call.answeredAt,
  endedAt: call.endedAt,
});

const createCallHistoryMessage = async ({
  call,
  type,
  callDurationSeconds = null,
}) => {
  try {
    const result = await dm.createCallMessage({
      conversationId: call.conversationId,
      callerId: call.callerId,
      callId: call.id,
      type,
      callDurationSeconds,
    });

    dmEmitters.messageCreated(result.conversation, result.message);
  } catch (error) {
    console.error("Create call history message error:", error);
  }
};

// --------------------------------------------------
// EXPIRE CALL
// --------------------------------------------------

const expireCallIfNeeded = async (req, call) => {
  if (!call || call.status !== "ringing") return call;

  const elapsed = Date.now() - new Date(call.startedAt).getTime();

  if (elapsed < CALL_TIMEOUT) return call;

  // Conditional update prevents overwriting an accepted,
  // declined, or cancelled call.
  const [updated] = await VideoCall.update(
    {
      status: "missed",
      endedAt: new Date(),
    },
    {
      where: {
        id: call.id,
        status: "ringing",
      },
    },
  );

if (updated) {
  await call.reload();

  await createCallHistoryMessage({
    call,
    type: "missed_call",
  });

  emitToUsers(req, [call.callerId, call.recipientId], "video-call:missed", {
    call: callPayload(call),
  });
} else {
  await call.reload();
}

  return call;
};

// --------------------------------------------------
// SCHEDULE AUTOMATIC 30-SECOND TIMEOUT
// --------------------------------------------------

const scheduleCallTimeout = (app, callId) => {
  setTimeout(async () => {
    try {
      const call = await VideoCall.findByPk(callId);

      if (!call || call.status !== "ringing") return;

      const elapsed = Date.now() - new Date(call.startedAt).getTime();
      const remaining = CALL_TIMEOUT - elapsed;

      if (remaining > 0) {
        scheduleCallTimeout(app, callId);
        return;
      }

      const [updated] = await VideoCall.update(
        {
          status: "missed",
          endedAt: new Date(),
        },
        {
          where: {
            id: callId,
            status: "ringing",
          },
        },
      );

      if (!updated) return;

await call.reload();

await createCallHistoryMessage({
  call,
  type: "missed_call",
});

const io = app.get("io");
      const namespace = io?.of("/dm");

      if (namespace) {
        for (const userId of [call.callerId, call.recipientId]) {
          namespace.to(userRoom(userId)).emit("video-call:missed", {
            call: callPayload(call),
          });
        }
      }
    } catch (error) {
      console.error("Call timeout error:", error);
    }
  }, CALL_TIMEOUT);
};

// --------------------------------------------------
// START CALL
// POST /api/video-calls/start
// --------------------------------------------------

router.post("/start", async (req, res) => {
  try {
    const callerId = getUserId(req);
    const conversationId = Number(req.body.conversationId);

    if (!Number.isInteger(conversationId) || conversationId <= 0) {
      return res.status(400).json({
        message: "A valid conversation ID is required.",
      });
    }

    const conversation = await dm.getParticipantConversation(
      conversationId,
      callerId,
    );

    const recipientId = getOtherUserId(conversation, callerId);

    if (!recipientId || recipientId === callerId) {
      return res.status(400).json({
        message: "Invalid call recipient.",
      });
    }

    if (await isBlocked(callerId, recipientId)) {
      return res.status(403).json({
        message: "You cannot call this user.",
      });
    }

    // Check active calls involving either participant,
    // across ALL conversations.
    const participantIds = [callerId, recipientId];

    const existingCalls = await VideoCall.findAll({
      where: {
        status: {
          [Op.in]: ["ringing", "accepted"],
        },
        [Op.or]: [
          {
            callerId: {
              [Op.in]: participantIds,
            },
          },
          {
            recipientId: {
              [Op.in]: participantIds,
            },
          },
        ],
      },
    });

    // Expire any ringing calls that have exceeded 30 seconds.
    for (const existingCall of existingCalls) {
      await expireCallIfNeeded(req, existingCall);
    }

    // Check again after expiration.
    const activeCall = await VideoCall.findOne({
      where: {
        status: {
          [Op.in]: ["ringing", "accepted"],
        },
        [Op.or]: [
          {
            callerId: {
              [Op.in]: participantIds,
            },
          },
          {
            recipientId: {
              [Op.in]: participantIds,
            },
          },
        ],
      },
    });

    if (activeCall) {
      const callerIsBusy =
        Number(activeCall.callerId) === callerId ||
        Number(activeCall.recipientId) === callerId;

      return res.status(409).json({
        code: "USER_BUSY",
        message: callerIsBusy
          ? "You are already in another call."
          : "This user is currently on another call.",
        call: callPayload(activeCall),
      });
    }

    // No active calls: create a new call.
    const roomName = `sb-call-${randomUUID()}`;

    const call = await VideoCall.create({
      conversationId,
      callerId,
      recipientId,
      roomName,
      status: "ringing",
    });

    // Automatically expire after 30 seconds.
    scheduleCallTimeout(req.app, call.id);

    emitToUsers(req, [recipientId], "video-call:incoming", {
      call: callPayload(call),
    });

    return res.status(201).json({
      message: "Call started.",
      call: callPayload(call),
    });
  } catch (error) {
    if (error.status) {
      return res.status(error.status).json({
        message: error.message,
      });
    }

    console.error("Start video call error:", error);

    return res.status(500).json({
      message: "Could not start video call.",
    });
  }
});


// --------------------------------------------------
// ACCEPT CALL
// POST /api/video-calls/:callId/accept
// --------------------------------------------------

router.post("/:callId/accept", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || Number(call.recipientId) !== userId) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    await expireCallIfNeeded(req, call);

    if (call.status !== "ringing") {
      return res.status(409).json({
        message:
          call.status === "missed"
            ? "This call has expired."
            : "This call is no longer ringing.",
      });
    }

    if (await isBlocked(call.callerId, call.recipientId)) {
      await call.update({
        status: "declined",
        endedAt: new Date(),
      });

      emitToUsers(req, [call.callerId], "video-call:declined", {
        call: callPayload(call),
      });

      return res.status(403).json({
        message: "This call is no longer available.",
      });
    }

    const [updated] = await VideoCall.update(
      {
        status: "accepted",
        answeredAt: new Date(),
      },
      {
        where: {
          id: call.id,
          status: "ringing",
        },
      },
    );

    if (!updated) {
      await call.reload();

      return res.status(409).json({
        message: "This call is no longer available.",
      });
    }

    await call.reload();

    emitToUsers(req, [call.callerId, call.recipientId], "video-call:accepted", {
      call: callPayload(call),
    });

    return res.json({
      message: "Call accepted.",
      call: callPayload(call),
    });
  } catch (error) {
    console.error("Accept video call error:", error);

    return res.status(500).json({
      message: "Could not accept video call.",
    });
  }
});

// --------------------------------------------------
// DECLINE CALL
// POST /api/video-calls/:callId/decline
// --------------------------------------------------


router.post("/:callId/decline", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || Number(call.recipientId) !== userId) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    await expireCallIfNeeded(req, call);

    if (call.status !== "ringing") {
      return res.status(409).json({
        message: "This call is no longer ringing.",
      });
    }

    await call.update({
      status: "declined",
      endedAt: new Date(),
    });

    // Show declined calls in DM history as missed calls
    await createCallHistoryMessage({
      call,
      type: "missed_call",
    });

    emitToUsers(req, [call.callerId, call.recipientId], "video-call:declined", {
      call: callPayload(call),
    });

    return res.json({
      message: "Call declined.",
      call: callPayload(call),
    });
  } catch (error) {
    console.error("Decline video call error:", error);

    return res.status(500).json({
      message: "Could not decline video call.",
    });
  }
});


// --------------------------------------------------
// CANCEL CALL
// POST /api/video-calls/:callId/cancel
// --------------------------------------------------

router.post("/:callId/cancel", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || Number(call.callerId) !== userId) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    await expireCallIfNeeded(req, call);

    if (call.status !== "ringing") {
      return res.status(409).json({
        message: "Only ringing calls can be cancelled.",
      });
    }

await call.update({
  status: "cancelled",
  endedAt: new Date(),
});

// Show cancelled unanswered calls in DM history as missed calls
await createCallHistoryMessage({
  call,
  type: "missed_call",
});

emitToUsers(req, [call.recipientId], "video-call:cancelled", {
  call: callPayload(call),
});

    return res.json({
      message: "Call cancelled.",
      call: callPayload(call),
    });
  } catch (error) {
    console.error("Cancel video call error:", error);

    return res.status(500).json({
      message: "Could not cancel video call.",
    });
  }
});

// --------------------------------------------------
// END CALL
// POST /api/video-calls/:callId/end
// --------------------------------------------------

router.post("/:callId/end", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || !isParticipant(call, userId)) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    if (!["ringing", "accepted"].includes(call.status)) {
      return res.status(409).json({
        message: "This call has already ended.",
      });
    }

const wasAccepted = call.status === "accepted";
const endedAt = new Date();

await call.update({
  status: "ended",
  endedAt,
});

if (wasAccepted && call.answeredAt) {
  const callDurationSeconds = Math.max(
    0,
    Math.floor(
      (endedAt.getTime() - new Date(call.answeredAt).getTime()) / 1000,
    ),
  );

  await createCallHistoryMessage({
    call,
    type: "video_call",
    callDurationSeconds,
  });
}

emitToUsers(req, [call.callerId, call.recipientId], "video-call:ended", {
  call: callPayload(call),
});

    return res.json({
      message: "Call ended.",
      call: callPayload(call),
    });
  } catch (error) {
    console.error("End video call error:", error);

    return res.status(500).json({
      message: "Could not end video call.",
    });
  }
});

// --------------------------------------------------
// LIVEKIT TOKEN
// POST /api/video-calls/:callId/token
// --------------------------------------------------

router.post("/:callId/token", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || !isParticipant(call, userId)) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    if (call.status !== "accepted") {
      return res.status(403).json({
        message: "You can only join an accepted call.",
      });
    }

    if (await isBlocked(call.callerId, call.recipientId)) {
      return res.status(403).json({
        message: "This call is no longer available.",
      });
    }

    if (
      !process.env.LIVEKIT_URL ||
      !process.env.LIVEKIT_API_KEY ||
      !process.env.LIVEKIT_API_SECRET
    ) {
      return res.status(500).json({
        message: "LiveKit is not configured on the server.",
      });
    }

    const accessToken = new AccessToken(
      process.env.LIVEKIT_API_KEY,
      process.env.LIVEKIT_API_SECRET,
      {
        identity: String(userId),
        ttl: "1h",
      },
    );

    accessToken.addGrant({
      roomJoin: true,
      room: call.roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const token = await accessToken.toJwt();

    return res.json({
      serverUrl: process.env.LIVEKIT_URL,
      token,
      roomName: call.roomName,
      identity: String(userId),
      call: callPayload(call),
    });
  } catch (error) {
    console.error("LiveKit token error:", error);

    return res.status(500).json({
      message: "Could not generate video call token.",
    });
  }
});

// --------------------------------------------------
// INCOMING CALLS
// GET /api/video-calls/incoming
// IMPORTANT: Must be above /:callId
// --------------------------------------------------

router.get("/incoming", async (req, res) => {
  try {
    const userId = getUserId(req);

    const calls = await VideoCall.findAll({
      where: {
        recipientId: userId,
        status: "ringing",
      },
      order: [["startedAt", "DESC"]],
    });

    const checkedCalls = await Promise.all(
      calls.map((call) => expireCallIfNeeded(req, call)),
    );

    return res.json({
      calls: checkedCalls
        .filter((call) => call.status === "ringing")
        .map(callPayload),
    });
  } catch (error) {
    console.error("Get incoming calls error:", error);

    return res.status(500).json({
      message: "Could not retrieve incoming calls.",
    });
  }
});

// --------------------------------------------------
// GET CALL DETAILS
// GET /api/video-calls/:callId
// --------------------------------------------------

router.get("/:callId", async (req, res) => {
  try {
    const userId = getUserId(req);
    const call = await getCall(req.params.callId);

    if (!call || !isParticipant(call, userId)) {
      return res.status(404).json({
        message: "Call not found.",
      });
    }

    await expireCallIfNeeded(req, call);

    return res.json({
      call: callPayload(call),
    });
  } catch (error) {
    console.error("Get video call error:", error);

    return res.status(500).json({
      message: "Could not retrieve call.",
    });
  }
});

module.exports = router;
