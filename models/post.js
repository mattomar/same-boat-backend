module.exports = (sequelize, DataTypes) => {
  const Post = sequelize.define("Post", {
    content: {
      type: DataTypes.TEXT,
      allowNull: false,
    },

    // Media fields
    photoUrl: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    photoPublicId: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    gifUrl: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    youtubeUrl: {
      type: DataTypes.STRING,
      allowNull: true,
    },
  });

  Post.associate = (models) => {
    Post.belongsTo(models.User, {
      foreignKey: "userId",
      as: "user",
    });

    Post.belongsTo(models.Category, {
      foreignKey: "categoryId",
      as: "category",
    });
  };

  return Post;
};
