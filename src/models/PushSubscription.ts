import "./jsonPlugin";
import { Schema, model } from "mongoose";

/** One row per browser or installed app that allowed push. A person can have several. */
const pushSubscriptionSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    endpoint: { type: String, required: true, unique: true },
    p256dh: { type: String, required: true },
    auth: { type: String, required: true },
    userAgent: String,
  },
  { timestamps: true },
);

export const PushSubscription = model("PushSubscription", pushSubscriptionSchema);
