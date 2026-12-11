require("dotenv").config();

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

const isTestEnvironment = process.env.NODE_ENV === "test";
const isProduction = process.env.NODE_ENV === "production";

if (isProduction && !process.env.FRONTEND_URL) {
  throw new Error("FRONTEND_URL is missing in production!");
}

const allowedOrigins = [
  process.env.FRONTEND_URL,
  "https://same-boat-frontend-ni8tgzc77-mattomars-projects.vercel.app",
  ...(isProduction ? [] : ["http://localhost:30056"]),
].filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    // Allow requests without an Origin header (e.g. server-to-server).
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }

    return callback(new Error(`CORS blocked origin: ${origin}`));
  },
  credentials: true,
};

// Middleware setup
app.use(cors(corsOptions));

app.use(sessionMiddleware);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Health check
app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    message: "Same-Boat backend is running",
  });
});

// API Routes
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

// Socket.IO setup
const io = new Server(server, {
  cors: corsOptions,
});

// Make Socket.IO accessible to Express routes
app.set("io", io);

// Session for sockets
io.use((socket, next) => {
  sessionMiddleware(socket.request, {}, next);
});

setupMatching(io);
setupDirectMessages(io);

// Export app and server separately for testing
module.exports = { app, server };

// Database setup and server startup
if (!isTestEnvironment) {
  db.sequelize
    .sync()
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

      const PORT = process.env.PORT || 3079;

      server.listen(PORT, () => {
        console.log(`🚀 Same-Boat backend running on port ${PORT}`);
      });
    })
    .catch((err) => {
      console.error("❌ Failed to initialize database:", err);
      process.exit(1);
    });
}
