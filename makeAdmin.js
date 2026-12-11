require("dotenv").config();

const { User, Role, sequelize } = require("./models");

async function makeAdmin() {
  try {
    const email = process.env.INITIAL_ADMIN_EMAIL?.trim().toLowerCase();

    if (!email) {
      throw new Error("INITIAL_ADMIN_EMAIL is missing from .env");
    }

    await Role.findOrCreate({
      where: { name: "Member" },
    });

    const [adminRole] = await Role.findOrCreate({
      where: { name: "admin" },
    });


if (!adminRole) {
  const roles = await Role.findAll({
    attributes: ["id", "name"],
    raw: true,
  });

  console.log("Available roles:", roles);
  throw new Error('Role "admin" does not exist in the database.');
}

    const user = await User.findOne({
      where: sequelize.where(
        sequelize.fn("LOWER", sequelize.col("email")),
        email,
      ),
    });

    if (!user) {
      throw new Error(`No existing account found for ${email}`);
    }

    await user.update({ roleId: adminRole.id });

    console.log(`Successfully promoted ${email} to Admin.`);
  } catch (error) {
    console.error("Admin promotion failed:", error.message);
    process.exitCode = 1;
  } finally {
    await sequelize.close();
  }
}

makeAdmin();
