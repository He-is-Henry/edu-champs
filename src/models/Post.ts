import "./jsonPlugin";
import { Schema, model } from "mongoose";

/** A public blog post belonging to one cohort. The body is Markdown. */
const postSchema = new Schema(
  {
    cohort: { type: Schema.Types.ObjectId, ref: "Cohort", required: true },
    slug: { type: String, required: true },
    title: { type: String, required: true, trim: true },
    excerpt: { type: String, trim: true },
    body: { type: String, required: true },
    published: { type: Boolean, default: false },
    publishedAt: Date,
    author: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

postSchema.index({ cohort: 1, slug: 1 }, { unique: true });
postSchema.index({ cohort: 1, published: 1, publishedAt: -1 });

export const Post = model("Post", postSchema);
