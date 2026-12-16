const { Sequelize, DataTypes } = require("sequelize");
require("dotenv").config();

const isTestEnvironment = process.env.NODE_ENV === "test";
const isProduction = process.env.NODE_ENV === "production";

let sequelize;

// PRODUCTION: Neon PostgreSQL
if (isProduction) {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is missing from production environment!");
  }

  sequelize = new Sequelize(process.env.DATABASE_URL, {
    dialect: "postgres",
    dialectOptions: {
      ssl: {
        require: true,
        rejectUnauthorized: false,
      },
    },
    logging: false,
    pool: {
      max: 5,
      min: 0,
      acquire: 30000,
      idle: 10000,
    },
  });
} else {
  // DEVELOPMENT AND TEST DATABASES
  const databaseName = isTestEnvironment
    ? process.env.DB_NAME_TEST
    : process.env.DB_NAME;

  // Safety checks
  if (!databaseName) {
    throw new Error(
      `Database name is missing for environment: ${process.env.NODE_ENV}`,
    );
  }

  if (isTestEnvironment && databaseName === process.env.DB_NAME) {
    throw new Error("SAFETY ERROR: Tests cannot use the development database!");
  }

  sequelize = new Sequelize(
    databaseName,
    process.env.DB_USER,
    process.env.DB_PASSWORD,
    {
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 5432,
      dialect: "postgres",
      dialectOptions: {
        ssl:
          process.env.DB_SSL === "true"
            ? { require: true, rejectUnauthorized: false }
            : false,
      },
      logging: false,
    },
  );
}

const db = {};
db.sequelize = sequelize;
db.Sequelize = Sequelize;

// Load models
db.Role = require("./role")(sequelize, DataTypes);
db.User = require("./user")(sequelize, DataTypes);
db.Profile = require("./profile")(sequelize, DataTypes);
db.Category = require("./category")(sequelize, DataTypes);
db.Post = require("./post")(sequelize, DataTypes);
db.Comment = require("./comment")(sequelize, DataTypes);
db.FriendRequest = require("./friendRequest")(sequelize, DataTypes);
db.Notification = require("./notifs")(sequelize, DataTypes);
db.Block = require("./block")(sequelize, DataTypes);
db.Report = require("./report")(sequelize, DataTypes);
db.ModerationLog = require("./moderationLog")(sequelize, DataTypes);
db.ModerationAppeal = require("./moderationAppeal")(sequelize, DataTypes);
db.VideoCall = require("./videoCall")(sequelize, DataTypes);
db.PostLike = require("./postLike")(sequelize, DataTypes);
require("./directMessaging")(db, sequelize, DataTypes);

// --- Define Associations ---

// Role <-> User
db.Role.hasMany(db.User, { foreignKey: "roleId", as: "users" });
db.User.belongsTo(db.Role, { foreignKey: "roleId", as: "role" });

// User <-> Profile
db.User.hasOne(db.Profile, { foreignKey: "userId", as: "profile" });
db.Profile.belongsTo(db.User, { foreignKey: "userId", as: "user" });

// User <-> Post
db.User.hasMany(db.Post, { foreignKey: "userId", as: "posts" });
db.Post.belongsTo(db.User, { foreignKey: "userId", as: "user" });

// Category <-> Post
db.Category.hasMany(db.Post, { foreignKey: "categoryId", as: "posts" });
db.Post.belongsTo(db.Category, { foreignKey: "categoryId", as: "category" });

// Post <-> Comment
db.Post.hasMany(db.Comment, {
  foreignKey: "postId",
  as: "comments",
  onDelete: "CASCADE",
  hooks: true,
});
db.Comment.belongsTo(db.Post, { foreignKey: "postId", as: "post" });

// User <-> Comment
db.User.hasMany(db.Comment, { foreignKey: "userId", as: "comments" });
db.Comment.belongsTo(db.User, { foreignKey: "userId", as: "user" });

// Nested Comments (Replies)
db.Comment.belongsTo(db.Comment, {
  as: "parent",
  foreignKey: "parentId",
});
db.Comment.hasMany(db.Comment, {
  as: "replies",
  foreignKey: "parentId",
  onDelete: "CASCADE",
  hooks: true,
});

// FriendRequest <-> User
db.FriendRequest.belongsTo(db.User, {
  as: "sender",
  foreignKey: "senderId",
});
db.FriendRequest.belongsTo(db.User, {
  as: "receiver",
  foreignKey: "receiverId",
});
db.User.hasMany(db.FriendRequest, {
  as: "sentRequests",
  foreignKey: "senderId",
});
db.User.hasMany(db.FriendRequest, {
  as: "receivedRequests",
  foreignKey: "receiverId",
});

// User <-> Notification
db.User.hasMany(db.Notification, {
  foreignKey: "userId",
  as: "notifications",
  onDelete: "CASCADE",
});

db.User.hasMany(db.Block, {
  foreignKey: "blockerId",
  as: "blocksMade",
  onDelete: "CASCADE",
});

db.User.hasMany(db.Block, {
  foreignKey: "blockedUserId",
  as: "blocksReceived",
  onDelete: "CASCADE",
});

db.Block.belongsTo(db.User, {
  foreignKey: "blockerId",
  as: "blocker",
});

db.Block.belongsTo(db.User, {
  foreignKey: "blockedUserId",
  as: "blockedUser",
});

db.Notification.belongsTo(db.User, {
  foreignKey: "userId",
  as: "user",
});

db.Notification.belongsTo(db.User, {
  foreignKey: "senderId",
  as: "sender",
});

// Post <-> PostLike
db.Post.hasMany(db.PostLike, {
  foreignKey: "postId",
  as: "likes",
  onDelete: "CASCADE",
});

db.PostLike.belongsTo(db.Post, {
  foreignKey: "postId",
  as: "post",
});

// User <-> PostLike
db.User.hasMany(db.PostLike, {
  foreignKey: "userId",
  as: "postLikes",
  onDelete: "CASCADE",
});

db.PostLike.belongsTo(db.User, {
  foreignKey: "userId",
  as: "user",
});

// REPORT ASSOCIATIONS
db.User.hasMany(db.Report, {
  foreignKey: "reporterId",
  as: "submittedReports",
  onDelete: "CASCADE",
});

db.Report.belongsTo(db.User, {
  foreignKey: "reporterId",
  as: "reporter",
});

db.User.hasMany(db.Report, {
  foreignKey: "reportedUserId",
  as: "receivedReports",
});

db.Report.belongsTo(db.User, {
  foreignKey: "reportedUserId",
  as: "reportedUser",
});

db.User.hasMany(db.Report, {
  foreignKey: "reviewedBy",
  as: "reviewedReports",
});

db.Report.belongsTo(db.User, {
  foreignKey: "reviewedBy",
  as: "reviewer",
});

// MODERATION LOG ASSOCIATIONS
db.User.hasMany(db.ModerationLog, {
  foreignKey: "adminId",
  as: "moderationActions",
});

db.ModerationLog.belongsTo(db.User, {
  foreignKey: "adminId",
  as: "admin",
});

db.User.hasMany(db.ModerationLog, {
  foreignKey: "targetUserId",
  as: "moderationHistory",
});

db.ModerationLog.belongsTo(db.User, {
  foreignKey: "targetUserId",
  as: "targetUser",
});

db.Report.hasMany(db.ModerationLog, {
  foreignKey: "reportId",
  as: "moderationLogs",
});

db.ModerationLog.belongsTo(db.Report, {
  foreignKey: "reportId",
  as: "report",
});

// MODERATION APPEAL ASSOCIATIONS
db.User.hasMany(db.ModerationAppeal, {
  foreignKey: "userId",
  as: "moderationAppeals",
  onDelete: "CASCADE",
});

db.ModerationAppeal.belongsTo(db.User, {
  foreignKey: "userId",
  as: "user",
});

db.User.hasMany(db.ModerationAppeal, {
  foreignKey: "reviewedBy",
  as: "reviewedAppeals",
});

db.ModerationAppeal.belongsTo(db.User, {
  foreignKey: "reviewedBy",
  as: "reviewer",
});

db.ModerationLog.hasOne(db.ModerationAppeal, {
  foreignKey: "moderationLogId",
  as: "appeal",
  onDelete: "CASCADE",
});

db.ModerationAppeal.belongsTo(db.ModerationLog, {
  foreignKey: "moderationLogId",
  as: "moderationAction",
});

// VIDEO CALL ASSOCIATIONS
db.User.hasMany(db.VideoCall, {
  foreignKey: "callerId",
  as: "videoCallsInitiated",
});

db.VideoCall.belongsTo(db.User, {
  foreignKey: "callerId",
  as: "caller",
});

db.User.hasMany(db.VideoCall, {
  foreignKey: "recipientId",
  as: "videoCallsReceived",
});

db.VideoCall.belongsTo(db.User, {
  foreignKey: "recipientId",
  as: "recipient",
});

// Conversation <-> VideoCall
db.Conversation.hasMany(db.VideoCall, {
  foreignKey: "conversationId",
  as: "videoCalls",
});

db.VideoCall.belongsTo(db.Conversation, {
  foreignKey: "conversationId",
  as: "conversation",
});

module.exports = db;
