module.exports = (sequelize, DataTypes) => {
  const VideoCall = sequelize.define(
    "VideoCall",
    {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
      },

      conversationId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      callerId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      recipientId: {
        type: DataTypes.INTEGER,
        allowNull: false,
      },

      roomName: {
        type: DataTypes.STRING(150),
        allowNull: false,
        unique: true,
      },

      status: {
        type: DataTypes.ENUM(
          "ringing",
          "accepted",
          "declined",
          "ended",
          "missed",
          "cancelled",
        ),
        allowNull: false,
        defaultValue: "ringing",
      },

      startedAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW,
      },

      answeredAt: {
        type: DataTypes.DATE,
        allowNull: true,
      },

      endedAt: {
        type: DataTypes.DATE,
        allowNull: true,
      },
    },
    {
      tableName: "video_calls",
      timestamps: true,
      indexes: [
        {
          fields: ["conversationId"],
        },
        {
          fields: ["callerId"],
        },
        {
          fields: ["recipientId"],
        },
        {
          fields: ["status"],
        },
      ],
    },
  );

  return VideoCall;
};
