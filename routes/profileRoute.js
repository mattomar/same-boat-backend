const express = require("express");
const router = express.Router();

const { Op } = require("sequelize");
const { User, Profile, Post, Category, Block } = require("../models");
const multer = require("multer");
const streamifier = require("streamifier");
const cloudinary = require("../config/cloudinary");
const authenticateToken = require("../middlewares/auth");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

const uploadAvatarToCloudinary = (buffer) => {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        resource_type: "image",
        folder: "sameboat/avatars",
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result.secure_url);
      },
    );

    streamifier.createReadStream(buffer).pipe(stream);
  });
};

// --------------------------------------------------
// EDIT OWN PROFILE
// --------------------------------------------------

router.put(
  "/edit",
  authenticateToken,
  upload.single("avatar"),
  async (req, res) => {
    try {
      const userId = req.user.id;
      const { firstName, lastName, username, bio } = req.body;
      const user = await User.findByPk(userId);

      if (!user) {
        return res.status(404).json({
          message: "User not found",
        });
      }

      // Validate and update first name
      if (firstName !== undefined) {
        const trimmedFirstName = firstName.trim();

        if (!trimmedFirstName) {
          return res.status(400).json({
            message: "First name is required",
          });
        }

        user.firstName = trimmedFirstName;
      }

      // Validate and update last name
      if (lastName !== undefined) {
        const trimmedLastName = lastName.trim();

        if (!trimmedLastName) {
          return res.status(400).json({
            message: "Last name is required",
          });
        }

        user.lastName = trimmedLastName;
      }

      // Validate username if provided
      if (username !== undefined) {
        const trimmedUsername = username.trim();

        if (
          trimmedUsername.length < 3 ||
          trimmedUsername.length > 25 ||
          !/^[a-zA-Z0-9_.-]+$/.test(trimmedUsername)
        ) {
          return res.status(400).json({
            message:
              "Username must be 3–25 characters and contain only letters, numbers, underscores, dots, or hyphens.",
          });
        }

        // Check whether another user already has this username
        const existingUser = await User.findOne({
          where: {
            username: trimmedUsername,
            id: { [Op.ne]: userId },
          },
        });

        if (existingUser) {
          return res.status(409).json({
            message: "Username is already taken",
          });
        }

        user.username = trimmedUsername;
      }

      await user.save();

      // Find or create the user's Profile
      const [profile] = await Profile.findOrCreate({
        where: { userId },
        defaults: {
          bio: null,
          avatarUrl: null,
        },
      });

      // Update bio if provided
      if (bio !== undefined) {
        if (bio.length > 500) {
          return res.status(400).json({
            message: "Bio cannot exceed 500 characters",
          });
        }

        profile.bio = bio.trim();
      }

      // Upload avatar if provided
      if (req.file) {
        const avatarUrl = await uploadAvatarToCloudinary(req.file.buffer);

        profile.avatarUrl = avatarUrl;
      }

      await profile.save();

      return res.status(200).json({
        message: "Profile updated successfully",
        user: {
          id: user.id,
          username: user.username,
          firstName: user.firstName,
          lastName: user.lastName,
        },
        profile: {
          bio: profile.bio,
          avatarUrl: profile.avatarUrl,
        },
      });
    } catch (error) {
      console.error("Edit profile error:", error);

      if (error.name === "SequelizeUniqueConstraintError") {
        return res.status(409).json({
          message: "Username is already taken",
        });
      }

      return res.status(500).json({
        message: "Internal server error",
      });
    }
  },
);

router.get("/:username", async (req, res) => {
  try {
    const { username } = req.params;

    const user = await User.findOne({
      where: { username },
      attributes: [
        "id",
        "firstName",
        "lastName",
        "username",
        "email",
        "isBanned",
      ],
      include: [
        {
          model: Profile,
          as: "profile",
          attributes: ["bio", "avatarUrl", "phone"],
        },
        {
          model: Post,
          as: "posts",
          include: [
            {
              model: Category,
              as: "category",
              attributes: ["id", "name"],
            },
            {
              model: User,
              as: "user",
              attributes: ["id", "username"],
            },
          ],
        },
      ],
    });

    if (!user) {
      return res.status(404).json({ message: "User not found" });
    }

    // If the requester is logged in, check whether either user blocked the other.
    const currentUserId = req.user?.id;

    if (currentUserId && Number(currentUserId) !== Number(user.id)) {
      const block = await Block.findOne({
        where: {
          [Op.or]: [
            {
              blockerId: currentUserId,
              blockedUserId: user.id,
            },
            {
              blockerId: user.id,
              blockedUserId: currentUserId,
            },
          ],
        },
      });

      if (block) {
        return res.status(404).json({ message: "User not found" });
      }
    }

    return res.json(user);
  } catch (error) {
    console.error("Profile fetch error:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
});

module.exports = router;
