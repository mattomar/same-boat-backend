const express = require("express");
const router = express.Router();
const { Op } = require("sequelize");

const db = require("../models");
const authenticateToken = require("../middlewares/auth");
const requireAdmin = require("../middlewares/requireAdmin");

// LOG MODERATION ACTION
const logModerationAction = async ({
  adminId,
  reportId = null,
  targetUserId = null,
  targetType = null,
  targetId = null,
  action,
  reason = null,
  transaction = null,
}) => {
  return db.ModerationLog.create(
    {
      adminId,
      reportId,
      targetUserId,
      targetType,
      targetId,
      action,
      reason,
    },
    { transaction },
  );
};

// ADMIN DASHBOARD OVERVIEW
router.get("/overview", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const [
      totalUsers,
      totalPosts,
      totalComments,
      totalBannedUsers,
      pendingReports,
    ] = await Promise.all([
      db.User.count(),
      db.Post.count(),
      db.Comment.count(),
      db.User.count({ where: { isBanned: true } }),
      db.Report.count({ where: { status: "pending" } }),
    ]);

    return res.status(200).json({
      success: true,
      overview: {
        totalUsers,
        totalPosts,
        totalComments,
        totalBannedUsers,
        pendingReports,
      },
    });
  } catch (error) {
    console.error("Admin overview error:", error);

    return res.status(500).json({
      error: "Failed to load admin overview",
    });
  }
});

// GET ALL USERS + SEARCH + PAGINATION
router.get("/users", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(req.query.limit, 10) || 20),
    );

    const offset = (page - 1) * limit;
    const search = req.query.search?.trim();

    const where = {};

    if (search) {
      where[Op.or] = [
        { username: { [Op.iLike]: `%${search}%` } },
        { email: { [Op.iLike]: `%${search}%` } },
      ];
    }

    const { count, rows } = await db.User.findAndCountAll({
      where,
      attributes: [
        "id",
        "firstName",
        "lastName",
        "username",
        "email",
        "avatarUrl",
        "createdAt",
        "isBanned",
        "banReason",
        "bannedAt",
      ],
      include: [
        {
          model: db.Role,
          as: "role",
          attributes: ["id", "name"],
        },
      ],
      order: [["createdAt", "DESC"]],
      limit,
      offset,
    });

    return res.status(200).json({
      success: true,
      users: rows,
      pagination: {
        totalUsers: count,
        currentPage: page,
        totalPages: Math.ceil(count / limit),
        limit,
      },
    });
  } catch (error) {
    console.error("Admin users error:", error);

    return res.status(500).json({
      error: "Failed to load users",
    });
  }
});

// BAN USER
router.patch(
  "/users/:userId/ban",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    try {
      const userId = Number(req.params.userId);
      const reason = req.body?.reason?.trim();

      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid user ID" });
      }

      if (userId === req.user.id) {
        return res.status(400).json({
          error: "You cannot ban your own account",
        });
      }

      if (!reason) {
        return res.status(400).json({
          error: "A ban reason is required",
        });
      }

      const user = await db.User.findByPk(userId);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      if (user.isBanned) {
        return res.status(400).json({
          error: "User is already banned",
        });
      }

      await user.update({
        isBanned: true,
        banReason: reason,
        bannedAt: new Date(),
      });

      await logModerationAction({
        adminId: req.user.id,
        targetUserId: user.id,
        targetType: "user",
        targetId: user.id,
        action: "ban_user",
        reason,
      });

      return res.status(200).json({
        success: true,
        message: "User banned successfully",
        user: {
          id: user.id,
          username: user.username,
          isBanned: user.isBanned,
          banReason: user.banReason,
          bannedAt: user.bannedAt,
        },
      });
    } catch (error) {
      console.error("Ban user error:", error);
      return res.status(500).json({ error: "Failed to ban user" });
    }
  },
);

// UNBAN USER
router.patch(
  "/users/:userId/unban",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    try {
      const userId = Number(req.params.userId);

      if (!Number.isInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: "Invalid user ID" });
      }

      const user = await db.User.findByPk(userId);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      if (!user.isBanned) {
        return res.status(400).json({
          error: "User is not banned",
        });
      }

      await user.update({
        isBanned: false,
        banReason: null,
        bannedAt: null,
      });

      await logModerationAction({
        adminId: req.user.id,
        targetUserId: user.id,
        targetType: "user",
        targetId: user.id,
        action: "unban_user",
        reason: "User account unbanned",
      });

      return res.status(200).json({
        success: true,
        message: "User unbanned successfully",
        user: {
          id: user.id,
          username: user.username,
          isBanned: user.isBanned,
        },
      });
    } catch (error) {
      console.error("Unban user error:", error);
      return res.status(500).json({ error: "Failed to unban user" });
    }
  },
);

// GET ALL REPORTS
router.get("/reports", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const offset = (page - 1) * limit;

    const { status } = req.query;
    const where = {};

    if (status) {
      const allowedStatuses = ["pending", "reviewed", "actioned", "dismissed"];

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          error: "Invalid report status",
        });
      }

      where.status = status;
    }

    const { count, rows } = await db.Report.findAndCountAll({
      where,
      include: [
        {
          model: db.User,
          as: "reporter",
          attributes: ["id", "username", "avatarUrl"],
        },
        {
          model: db.User,
          as: "reportedUser",
          attributes: ["id", "username", "avatarUrl"],
        },
        {
          model: db.User,
          as: "reviewer",
          attributes: ["id", "username"],
          required: false,
        },
      ],
      order: [["createdAt", "DESC"]],
      limit,
      offset,
    });

    return res.status(200).json({
      success: true,
      reports: rows,
      pagination: {
        currentPage: page,
        totalPages: Math.ceil(count / limit),
        totalReports: count,
        limit,
      },
    });
  } catch (error) {
    console.error("Get reports error:", error);

    return res.status(500).json({
      error: "Failed to retrieve reports",
    });
  }
});

// REVIEW A REPORT WITHOUT TAKING A MODERATION ACTION
router.patch(
  "/reports/:reportId/review",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    try {
      const reportId = Number(req.params.reportId);
      const { status, resolutionNote } = req.body;

      if (!Number.isInteger(reportId) || reportId <= 0) {
        return res.status(400).json({
          error: "Invalid report ID",
        });
      }

      const allowedStatuses = ["reviewed", "actioned", "dismissed"];

      if (!allowedStatuses.includes(status)) {
        return res.status(400).json({
          error: "Invalid review status",
        });
      }

      const report = await db.Report.findByPk(reportId);

      if (!report) {
        return res.status(404).json({
          error: "Report not found",
        });
      }

      if (report.status !== "pending") {
        return res.status(400).json({
          error: "This report has already been reviewed",
        });
      }

      if (resolutionNote !== undefined && typeof resolutionNote !== "string") {
        return res.status(400).json({
          error: "Invalid resolution note",
        });
      }

      await db.sequelize.transaction(async (transaction) => {
        await report.update(
          {
            status,
            reviewedBy: req.user.id,
            reviewedAt: new Date(),
            resolutionNote: resolutionNote?.trim() || null,
          },
          { transaction },
        );

        await logModerationAction({
          adminId: req.user.id,
          reportId: report.id,
          targetUserId: report.reportedUserId,
          targetType: report.targetType,
          targetId: report.targetId,
          action: status === "dismissed" ? "dismiss_report" : "review_report",
          reason: resolutionNote?.trim() || `Report marked as ${status}`,
          transaction,
        });
      });

      return res.status(200).json({
        success: true,
        message: "Report reviewed successfully",
        report,
      });
    } catch (error) {
      console.error("Review report error:", error);

      return res.status(500).json({
        error: "Failed to review report",
      });
    }
  },
);

// TAKE MODERATION ACTION ON A REPORT
router.patch(
  "/reports/:reportId/action",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    try {
      const reportId = Number(req.params.reportId);
      const { action, resolutionNote } = req.body;

      if (!Number.isInteger(reportId) || reportId <= 0) {
        return res.status(400).json({
          error: "Invalid report ID",
        });
      }

      const allowedActions = ["remove_content", "ban_user"];

      if (!allowedActions.includes(action)) {
        return res.status(400).json({
          error: "Invalid moderation action",
        });
      }

      if (resolutionNote !== undefined && typeof resolutionNote !== "string") {
        return res.status(400).json({
          error: "Invalid resolution note",
        });
      }

      const report = await db.Report.findByPk(reportId);

      if (!report) {
        return res.status(404).json({
          error: "Report not found",
        });
      }

      if (report.status !== "pending") {
        return res.status(400).json({
          error: "This report has already been reviewed",
        });
      }

      if (
        action === "remove_content" &&
        !["post", "comment"].includes(report.targetType)
      ) {
        return res.status(400).json({
          error: "Only post and comment reports can use remove_content",
        });
      }

      if (action === "ban_user" && report.reportedUserId === req.user.id) {
        return res.status(400).json({
          error: "You cannot ban your own account",
        });
      }

      const note = resolutionNote?.trim() || null;

      await db.sequelize.transaction(async (transaction) => {
        // REMOVE REPORTED POST OR COMMENT
        if (action === "remove_content") {
          let content;

          if (report.targetType === "post") {
            content = await db.Post.findByPk(report.targetId, {
              transaction,
            });
          } else {
            content = await db.Comment.findByPk(report.targetId, {
              transaction,
            });
          }

          if (!content) {
            const error = new Error("Reported content no longer exists");
            error.status = 404;
            throw error;
          }

          await content.destroy({ transaction });
        }

        // BAN REPORTED USER
        if (action === "ban_user") {
          const user = await db.User.findByPk(report.reportedUserId, {
            transaction,
          });

          if (!user) {
            const error = new Error("Reported user not found");
            error.status = 404;
            throw error;
          }

          if (!user.isBanned) {
            await user.update(
              {
                isBanned: true,
                banReason: note || `Banned following report #${report.id}`,
                bannedAt: new Date(),
              },
              { transaction },
            );
          }
        }

        // UPDATE REPORT
        await report.update(
          {
            status: "actioned",
            reviewedBy: req.user.id,
            reviewedAt: new Date(),
            resolutionNote: note || `Moderation action: ${action}`,
          },
          { transaction },
        );

        // RECORD MODERATION ACTION
        await logModerationAction({
          adminId: req.user.id,
          reportId: report.id,
          targetUserId: report.reportedUserId,
          targetType: report.targetType,
          targetId: report.targetId,
          action,
          reason: note || report.reason,
          transaction,
        });
      });

      return res.status(200).json({
        success: true,
        message: "Moderation action completed successfully",
        action,
        report,
      });
    } catch (error) {
      console.error("Moderation action error:", error);

      return res.status(error.status || 500).json({
        error: error.status
          ? error.message
          : "Failed to perform moderation action",
      });
    }
  },
);

// GET MODERATION LOGS
router.get(
  "/moderation-logs",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    try {
      const page = Math.max(Number(req.query.page) || 1, 1);
      const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
      const offset = (page - 1) * limit;

      const where = {};

      if (req.query.action) {
        where.action = req.query.action;
      }

      if (req.query.targetUserId) {
        const targetUserId = Number(req.query.targetUserId);

        if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
          return res.status(400).json({
            error: "Invalid target user ID",
          });
        }

        where.targetUserId = targetUserId;
      }

      const { count, rows } = await db.ModerationLog.findAndCountAll({
        where,
        include: [
          {
            model: db.User,
            as: "admin",
            attributes: ["id", "username", "avatarUrl"],
          },
          {
            model: db.User,
            as: "targetUser",
            attributes: ["id", "username", "avatarUrl"],
            required: false,
          },
          {
            model: db.Report,
            as: "report",
            required: false,
          },
        ],
        order: [["createdAt", "DESC"]],
        limit,
        offset,
      });

      return res.status(200).json({
        success: true,
        logs: rows,
        pagination: {
          currentPage: page,
          totalPages: Math.ceil(count / limit),
          totalLogs: count,
          limit,
        },
      });
    } catch (error) {
      console.error("Get moderation logs error:", error);

      return res.status(500).json({
        error: "Failed to retrieve moderation logs",
      });
    }
  },
);


// GET MODERATION APPEALS
router.get("/appeals", authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { status = "pending" } = req.query;

    const where = {};

    if (["pending", "accepted", "rejected"].includes(status)) {
      where.status = status;
    }

    const appeals = await db.ModerationAppeal.findAll({
      where,
      include: [
        {
          model: db.User,
          as: "user",
          attributes: ["id", "username", "email"],
        },
        {
          model: db.User,
          as: "reviewer",
          attributes: ["id", "username"],
        },
        {
          model: db.ModerationLog,
          as: "moderationAction",
          attributes: [
            "id",
            "action",
            "targetType",
            "targetId",
            "reason",
            "createdAt",
          ],
        },
      ],
      order: [["createdAt", "DESC"]],
    });

    return res.json(appeals);
  } catch (error) {
    console.error("Get admin appeals error:", error);

    return res.status(500).json({
      error: "Failed to retrieve moderation appeals",
    });
  }
});



// REVIEW MODERATION APPEAL
router.patch(
  "/appeals/:appealId/review",
  authenticateToken,
  requireAdmin,
  async (req, res) => {
    const transaction = await db.sequelize.transaction();

    try {
      const appealId = Number(req.params.appealId);
      const { status, adminResponse } = req.body;

      if (!Number.isInteger(appealId) || appealId <= 0) {
        await transaction.rollback();
        return res.status(400).json({ error: "Invalid appeal ID" });
      }

      if (!["accepted", "rejected"].includes(status)) {
        await transaction.rollback();
        return res.status(400).json({
          error: "Decision must be accepted or rejected",
        });
      }

      if (typeof adminResponse !== "string" || !adminResponse.trim()) {
        await transaction.rollback();
        return res.status(400).json({
          error: "An admin response is required",
        });
      }

      if (adminResponse.trim().length > 3000) {
        await transaction.rollback();
        return res.status(400).json({
          error: "Admin response cannot exceed 3000 characters",
        });
      }

      const appeal = await db.ModerationAppeal.findByPk(appealId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!appeal) {
        await transaction.rollback();
        return res.status(404).json({ error: "Appeal not found" });
      }

      if (appeal.status !== "pending") {
        await transaction.rollback();
        return res.status(409).json({
          error: "This appeal has already been reviewed",
        });
      }

      appeal.status = status;
      appeal.reviewedBy = req.user.id;
      appeal.reviewedAt = new Date();
      appeal.adminResponse = adminResponse.trim();

      await appeal.save({ transaction });

      if (status === "accepted") {
        const log = await db.ModerationLog.findByPk(appeal.moderationLogId, {
          transaction,
        });

        if (log && log.action === "ban_user") {
          await db.User.update(
            { isBanned: false, banReason: null },
            { where: { id: appeal.userId }, transaction },
          );
        }
      }

      // Record the admin's decision.
      await db.ModerationLog.create(
        {
          adminId: req.user.id,
          targetUserId: appeal.userId,
          targetType: "user",
          targetId: appeal.userId,
          action: "review_appeal",
          reason: adminResponse.trim(),
        },
        { transaction },
      );

      // Create the notification inside the transaction.
      const notification = await db.Notification.create(
        {
          userId: appeal.userId,
          senderId: req.user.id,
          type: status === "accepted" ? "appeal_accepted" : "appeal_rejected",
          message:
            status === "accepted"
              ? "Your moderation appeal has been accepted."
              : "Your moderation appeal has been rejected.",
          isRead: false,
          handled: true,
        },
        { transaction },
      );

      await transaction.commit();

      // Emit only after the transaction successfully commits.
      const io = req.app.get("io");

      if (io) {
        io.to(`user:${appeal.userId}`).emit("notification:new", {
          id: notification.id,
          type: notification.type,
          message: notification.message,
          isRead: notification.isRead,
          handled: notification.handled,
          createdAt: notification.createdAt,
          senderUsername: null,
          friendRequestId: null,
          postId: null,
          commentId: null,
        });
      }

      return res.json({
        success: true,
        message: "Appeal reviewed successfully",
        appeal,
      });
    } catch (error) {
      if (!transaction.finished) {
        await transaction.rollback();
      }

      console.error("Review moderation appeal error:", error);

      return res.status(500).json({
        error: "Failed to review appeal",
      });
    }
  },
);


module.exports = router;
