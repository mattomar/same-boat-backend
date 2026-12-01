const request = require("supertest");
const bcrypt = require("bcryptjs");
const { app } = require("../server");
const {
  sequelize,
  User,
  Conversation,
  VideoCall,
  Block,
} = require("../models");

let tokenA;
let tokenB;
let tokenC;

let userA;
let userB;
let userC;

let conversationAB;
let conversationAC;

let callId;

const auth = (token) => ({
  Authorization: `Bearer ${token}`,
});

beforeAll(async () => {
  await sequelize.sync({ force: true });

  const hashedPassword = await bcrypt.hash("123456", 10);

  userA = await User.create({
    firstName: "Matt",
    lastName: "Omar",
    username: "matt",
    email: "matt@test.com",
    password: hashedPassword,
  });

  userB = await User.create({
    firstName: "John",
    lastName: "Doe",
    username: "john",
    email: "john@test.com",
    password: hashedPassword,
  });

  userC = await User.create({
    firstName: "Jane",
    lastName: "Doe",
    username: "jane",
    email: "jane@test.com",
    password: hashedPassword,
  });

  const loginA = await request(app).post("/api/auth/login").send({
    email: "matt@test.com",
    password: "123456",
  });

  const loginB = await request(app).post("/api/auth/login").send({
    email: "john@test.com",
    password: "123456",
  });

  const loginC = await request(app).post("/api/auth/login").send({
    email: "jane@test.com",
    password: "123456",
  });

  expect(loginA.statusCode).toBe(200);
  expect(loginB.statusCode).toBe(200);
  expect(loginC.statusCode).toBe(200);

  tokenA = loginA.body.token;
  tokenB = loginB.body.token;
  tokenC = loginC.body.token;

  // Conversation IDs must use the lower user ID first.
  conversationAB = await Conversation.create({
    user1Id: Math.min(userA.id, userB.id),
    user2Id: Math.max(userA.id, userB.id),
  });

  conversationAC = await Conversation.create({
    user1Id: Math.min(userA.id, userC.id),
    user2Id: Math.max(userA.id, userC.id),
  });
});

afterAll(async () => {
  await sequelize.close();
});

describe("Video Calls", () => {
  describe("Authentication", () => {
    test("rejects unauthenticated users starting a call", async () => {
      const res = await request(app).post("/api/video-calls/start").send({
        conversationId: conversationAB.id,
      });

      expect(res.statusCode).toBe(401);
    });

    test("rejects unauthenticated users requesting a token", async () => {
      const res = await request(app).post("/api/video-calls/1/token");

      expect(res.statusCode).toBe(401);
    });
  });

  describe("Starting calls", () => {
    test("allows a conversation participant to start a call", async () => {
      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenA))
        .send({
          conversationId: conversationAB.id,
        });

      expect(res.statusCode).toBe(201);
      expect(res.body).toHaveProperty("call");
      expect(res.body.call).toHaveProperty("id");
      expect(res.body.call.status).toBe("ringing");
      expect(res.body.call.conversationId).toBe(conversationAB.id);
      expect(res.body.call.callerId).toBe(userA.id);
      expect(res.body.call.recipientId).toBe(userB.id);

      callId = res.body.call.id;
    });

    test("rejects a user who is not part of the conversation", async () => {
      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenC))
        .send({
          conversationId: conversationAB.id,
        });

      expect([403, 404]).toContain(res.statusCode);
    });

    test("rejects calls to oneself", async () => {
      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenA))
        .send({
          conversationId: 999999,
          recipientId: userA.id,
        });

      expect([400, 403, 404]).toContain(res.statusCode);
    });

    test("rejects a missing conversation ID", async () => {
      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenA))
        .send({});

      expect(res.statusCode).toBe(400);
    });

    test("does not allow a second active call in the same conversation", async () => {
      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenA))
        .send({
          conversationId: conversationAB.id,
        });

      expect([400, 409]).toContain(res.statusCode);
    });
  });

  describe("Accepting and declining calls", () => {
    test("rejects the caller attempting to accept their own call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/accept`)
        .set(auth(tokenA));

      expect([403, 404]).toContain(res.statusCode);
    });

    test("allows the recipient to accept a ringing call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/accept`)
        .set(auth(tokenB));

      expect(res.statusCode).toBe(200);
      expect(res.body.call.status).toBe("accepted");
    });

    test("rejects accepting an already accepted call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/accept`)
        .set(auth(tokenB));

      expect([400, 409]).toContain(res.statusCode);
    });

    test("rejects declining an already accepted call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/decline`)
        .set(auth(tokenB));

      expect([400, 409]).toContain(res.statusCode);
    });
  });

  describe("LiveKit tokens", () => {
    test("allows the caller to obtain a token for an accepted call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/token`)
        .set(auth(tokenA));

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("token");
      expect(res.body).toHaveProperty("serverUrl");
      expect(res.body).toHaveProperty("roomName");
      expect(res.body.identity).toBe(String(userA.id));
    });

    test("allows the recipient to obtain a token for an accepted call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/token`)
        .set(auth(tokenB));

      expect(res.statusCode).toBe(200);
      expect(res.body).toHaveProperty("token");
      expect(res.body.identity).toBe(String(userB.id));
    });

    test("rejects a non-participant requesting a token", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/token`)
        .set(auth(tokenC));

      expect([403, 404]).toContain(res.statusCode);
    });

    test("rejects arbitrary room names supplied by the client", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/token`)
        .set(auth(tokenA))
        .send({
          roomName: "someone-elses-room",
        });

      expect(res.statusCode).toBe(200);
      expect(res.body.roomName).not.toBe("someone-elses-room");
    });
  });

  describe("Ending calls", () => {
    test("rejects a non-participant ending a call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/end`)
        .set(auth(tokenC));

      expect([403, 404]).toContain(res.statusCode);
    });

    test("allows a participant to end an accepted call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/end`)
        .set(auth(tokenA));

      expect(res.statusCode).toBe(200);
      expect(res.body.call.status).toBe("ended");
    });

    test("rejects ending an already ended call", async () => {
      const res = await request(app)
        .post(`/api/video-calls/${callId}/end`)
        .set(auth(tokenA));

      expect([400, 409]).toContain(res.statusCode);
    });
  });

  describe("Blocking", () => {
    test("rejects calls when either participant has blocked the other", async () => {
      await Block.create({
        blockerId: userA.id,
        blockedUserId: userC.id,
      });

      const res = await request(app)
        .post("/api/video-calls/start")
        .set(auth(tokenA))
        .send({
          conversationId: conversationAC.id,
        });

      expect([403, 404]).toContain(res.statusCode);
    });
  });

  describe("Call persistence", () => {
    test("stores the call in the database without creating another conversation", async () => {
      const calls = await VideoCall.findAll({
        where: {
          conversationId: conversationAB.id,
        },
      });

      expect(calls.length).toBe(1);
      expect(calls[0].status).toBe("ended");

      const conversations = await Conversation.findAll({
        where: {
          [require("sequelize").Op.or]: [
            { user1Id: userA.id, user2Id: userB.id },
            { user1Id: userB.id, user2Id: userA.id },
          ],
        },
      });

      expect(conversations.length).toBe(1);
    });
  });
});
