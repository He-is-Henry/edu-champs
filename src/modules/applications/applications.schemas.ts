import { z } from "zod";
import { EXPERIENCE_LEVELS } from "../../models/Application";

export const applySchema = z.object({
  level: z.enum(EXPERIENCE_LEVELS),
  github: z
    .string()
    .trim()
    .max(200)
    .optional()
    .transform((v) => v || undefined),
  motivation: z.string().trim().min(20, "Tell us a little more (at least 20 characters)").max(1500),
});

export const rejectSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const applicationSettingsSchema = z.object({
  open: z.boolean().optional(),
  closesAt: z.coerce.date().nullable().optional(),
});
