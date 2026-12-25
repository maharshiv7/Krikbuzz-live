import mongoose from "mongoose";

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    role: {
      type: String,
      enum: ["fan", "admin"],
      default: "fan",
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export function toPublicUser(user) {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.createdAt,
  };
}

userSchema.methods.toJSON = function toJSON() {
  return toPublicUser(this);
};

export const User = mongoose.models.User || mongoose.model("User", userSchema);
