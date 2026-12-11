const express = require("express");
const bcrypt = require("bcryptjs");
const { User, Role, Profile } = require("../models");
const jwt = require("jsonwebtoken");
require("dotenv").config();
const multer = require("multer");
const path = require("path");
const { Op } = require("sequelize");

const router = express.Router();

const normalizeEmail = (email) =>
  typeof email === "string" ? email.trim().toLowerCase() : "";

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, "uploads/");
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, "avatar-" + uniqueSuffix + ext);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith("image/")) {
      return cb(new Error("Only image files are allowed!"), false);
    }
    cb(null, true);
  },
});

// SIGNUP
router.post("/signup", upload.single("avatar"), async (req, res) => {
  try {
    const { firstName, lastName, username, password, bio } = req.body;

    const email = normalizeEmail(req.body.email);

    if (!email) {
      return res.status(400).json({ message: "Email is required." });
    }

    const existingUser = await User.findOne({
      where: {
        [Op.or]: [{ email }, { username }],
      },
    });

    if (existingUser) {
      return res.status(400).json({
        message: "Email or username already in use",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const userRole = await Role.findOne({
      where: { name: "Member" },
    });

    let avatarUrl = null;

    if (req.file) {
      avatarUrl = `${req.protocol}://${req.get("host")}/uploads/${req.file.filename}`;
    }

    const newUser = await User.create({
      firstName,
      lastName,
      username,
      email,
      password: hashedPassword,
      bio,
      avatarUrl,
      roleId: userRole ? userRole.id : null,
    });

    await Profile.create({
      userId: newUser.id,
      bio: bio || null,
      avatarUrl: avatarUrl || null,
    });

    return res.status(201).json({
      message: "User registered successfully",
      role: "Member",
      user: {
        id: newUser.id,
        firstName,
        lastName,
        username,
        email,
        bio,
        avatarUrl,
      },
    });
  } catch (error) {
    console.error("Signup Error:", error);

    if (error.name === "SequelizeUniqueConstraintError") {
      return res.status(400).json({
        message: "Email or username already in use",
      });
    }

    return res.status(500).json({
      message: "Internal server error",
    });
  }
});

// LOGIN
router.post("/login", async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password } = req.body;

    if (!email || !password) {
      return res.status(400).json({
        message: "Email and password are required.",
      });
    }

const normalizedEmail = email.trim();

const user = await User.findOne({
  where: {
    email: {
      [Op.iLike]: normalizedEmail,
    },
  },
});

    if (!user) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    const isMatch = await bcrypt.compare(password, user.password);

    if (!isMatch) {
      return res.status(401).json({
        message: "Invalid email or password",
      });
    }

    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        roleId: user.roleId,
      },
      process.env.JWT_SECRET,
      { expiresIn: "7d" },
    );

    return res.status(200).json({
      message: user.isBanned
        ? "Account banned. You may submit an appeal."
        : "Login successful",
      token,
      banned: Boolean(user.isBanned),
      reason: user.banReason || null,
      bannedAt: user.bannedAt || null,
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
      },
    });
  } catch (error) {
    console.error("Login Error:", error);

    return res.status(500).json({
      message: "Internal server error",
    });
  }
});

module.exports = router;
