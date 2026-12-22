import mongoose, { type Schema } from "mongoose";

/**
 * Every document serialises as { id, ... } instead of { _id, __v, ... }.
 * Registered globally, so each model file just has to import this module before calling model().
 * A schema's own toJSON transform (e.g. User hiding passwordHash) still runs first.
 */
mongoose.plugin((schema: Schema) => {
  const existing = (schema.get("toJSON") ?? {}) as {
    transform?: (doc: unknown, ret: Record<string, unknown>, options: unknown) => Record<string, unknown> | void;
  };
  const previous = existing.transform;

  schema.set("toJSON", {
    ...existing,
    virtuals: true,
    versionKey: false,
    transform: (doc: unknown, ret: Record<string, unknown>, options: unknown) => {
      const out = (typeof previous === "function" ? previous(doc, ret, options) : undefined) ?? ret;
      delete out._id;
      return out;
    },
  });
});
