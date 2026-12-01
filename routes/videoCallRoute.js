const express = require("express");
const router = express.Router();

const authenticateToken = require("../middlewares/auth");
const { AccessToken } = require("livekit-server-sdk");
const { randomUUID } = require("crypto");
const { Op } = require("sequelize");

const { VideoCall, Block } = require("../models");
const dm = require("../services/dmService");

router.use(authenticateToken);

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

    // Verify the caller is actually a participant.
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

    // Block check in both directions.
    if (await isBlocked(callerId, recipientId)) {
      return res.status(403).json({
        message: "You cannot call this user.",
      });
    }

    // Prevent multiple simultaneous calls for this DM.
    const existingCall = await VideoCall.findOne({
      where: {
        conversationId,
        status: {
          [Op.in]: ["ringing", "accepted"],
        },
      },
    });

    if (existingCall) {
      return res.status(409).json({
        message: "There is already an active call for this conversation.",
        call: callPayload(existingCall),
      });
    }

    // Room names are generated server-side, never client-supplied.
    const roomName = `sb-call-${randomUUID()}`;

    const call = await VideoCall.create({
      conversationId,
      callerId,
      recipientId,
      roomName,
      status: "ringing",
    });

    // Notify recipient on their authenticated private DM socket room.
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

    if (call.status !== "ringing") {
      return res.status(409).json({
        message: "This call is no longer ringing.",
      });
    }

    if (await isBlocked(call.callerId, call.recipientId)) {
      await call.update({
        status: "declined",
        endedAt: new Date(),
      });

      return res.status(403).json({
        message: "This call is no longer available.",
      });
    }

    await call.update({
      status: "accepted",
      answeredAt: new Date(),
    });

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

    if (call.status !== "ringing") {
      return res.status(409).json({
        message: "This call is no longer ringing.",
      });
    }

    await call.update({
      status: "declined",
      endedAt: new Date(),
    });

    emitToUsers(req, [call.callerId], "video-call:declined", {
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
// CANCEL CALL (CALLER ONLY, WHILE RINGING)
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

    if (call.status !== "ringing") {
      return res.status(409).json({
        message: "Only ringing calls can be cancelled.",
      });
    }

    await call.update({
      status: "cancelled",
      endedAt: new Date(),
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
// END CALL (EITHER PARTICIPANT)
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

    await call.update({
      status: "ended",
      endedAt: new Date(),
    });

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
// Only participants of an accepted call can receive a token.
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
