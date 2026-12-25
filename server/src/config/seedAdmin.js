import { User } from "../models/User.js";
import { hashPassword } from "../utils/auth.js";

export async function seedAdmin({ adminEmail, adminPassword }) {
  const email = adminEmail.trim().toLowerCase();

  const existing = await User.findOne({ email }).select("email role");
  if (existing) {
    if (existing.role !== "admin") {
      throw new Error(
        `Cannot seed admin account: ${email} already belongs to a "${existing.role}" account.`
      );
    }
    return { created: false, user: existing };
  }

  const passwordHash = await hashPassword(adminPassword);

  try {
    const user = await User.create({
      name: "Admin",
      email,
      passwordHash,
      role: "admin",
    });
    return { created: true, user };
  } catch (error) {
    if (error?.code === 11000) {
      const winner = await User.findOne({ email }).select("email role");
      if (winner && winner.role !== "admin") {
        throw new Error(
          `Cannot seed admin account: ${email} already belongs to a "${winner.role}" account.`
        );
      }
      return { created: false, user: winner };
    }
    throw error;
  }
}
