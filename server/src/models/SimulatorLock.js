import mongoose from "mongoose";

const simulatorLockSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    ownerId: {
      type: String,
      required: true,
      trim: true,
    },
    leaseUntil: {
      type: Date,
      required: true,
    },
  },
  {
    versionKey: false,
  }
);

export const SimulatorLock =
  mongoose.models.SimulatorLock || mongoose.model("SimulatorLock", simulatorLockSchema);
