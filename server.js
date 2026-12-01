require("dotenv").config(); // load env variables once, at top

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const sessionMiddleware = require("./middlewares/sessionMiddleware");
const userRoutes = require("./routes/userRoutes");
const authRoutes = require("./routes/authRoute");
const profileRoutes = require("./routes/profileRoute");
const setupMatching = require("./matchingLogic");
const friendRequestRoutes = require("./routes/freindRequestRoute");
const postRoutes = require("./routes/postRoute");
const gitRoutes = require("./routes/gifRoute");
const notificationRoutes = require("./routes/notfisRoute");
const messageRoutes = require("./routes/messageRoute");
const { setupDirectMessages } = require("./socket/dmSocket");
const authenticateToken = require("./middlewares/auth");
const blockRoutes = require("./routes/blockRoute");
const adminRoutes = require("./routes/adminRoutes");
const reportRoutes = require("./routes/reportRoutes");
const moderationAppealRoutes = require("./routes/moderationAppealRoutes");
const videoCallRoutes = require("./routes/videoCallRoute");

const db = require("./models");

const app = express();
const server = http.createServer(app);

// Middleware setup
app.use(
  cors({
    origin: "http://localhost:30056",
    credentials: true,
  }),
);

app.use(sessionMiddleware);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/user", userRoutes);
app.use("/api/auth", authRoutes);
app.use("/profile", profileRoutes);
app.use("/api/friends", friendRequestRoutes);
app.use("/gifs", gitRoutes);

app.use("/uploads", express.static("uploads"));

app.use("/posts", postRoutes);
app.use("/api/notifications", notificationRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/blocks", blockRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/moderation-appeals", moderationAppealRoutes);
app.use("/api/video-calls", videoCallRoutes);

app.get("/protected", authenticateToken, (req, res) => {
  res.json({ user: req.user });
});

// Socket.io setup
const io = new Server(server, {
  cors: {
    origin: "http://localhost:30056",
    credentials: true,
  },
});

// Make Socket.IO accessible to Express routes.
app.set("io", io);

// Session for sockets
io.use((socket, next) => {
  sessionMiddleware(socket.request, {}, next);
});

setupMatching(io);
setupDirectMessages(io);

// Export app and server separately for testing
module.exports = { app, server };

// Sync and seed before starting server
if (process.env.NODE_ENV !== "test") {
  db.sequelize
    .sync({ alter: true })
    .then(async () => {
      const categories = [
        "All",
        "TV/Movies",
        "Books",
        "Brainrot",
        "General",
        "Cooking",
        "Gaming",
        "Music",
      ];

      for (const name of categories) {
        await db.Category.findOrCreate({ where: { name } });
      }

      server.listen(3079, () => {
        console.log("🚀 Server running on http://localhost:3079");
      });
    })
    .catch((err) => {
      console.error("❌ Failed to sync DB:", err);
    });
}
