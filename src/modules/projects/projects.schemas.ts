import { z } from "zod";
import { GRADE_PARTS, MANUAL_PARTS } from "../../utils/grading";

const link = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v) && URL.canParse(v), "Must be a full link starting with http:// or https://");
const optionalLink = link.optional().or(z.literal("").transform(() => undefined));

export const submissionSchema = z.object({
  title: z.string().trim().min(3).max(100),
  summary: z.string().trim().min(10).max(1000),
  repoUrl: link,
  liveUrl: optionalLink,
  videoUrl: optionalLink,
  slidesUrl: optionalLink,
});

export const reviewSchema = z.object({
  reviewStatus: z.enum(["pending", "approved", "changes_requested"]).optional(),
  feedback: z.string().trim().max(2000).optional(),
  featured: z.boolean().optional(),
});

export const projectSettingsSchema = z.object({
  gradesReleased: z.boolean().optional(),
  submissionsCloseAt: z.coerce.date().nullable().optional(),
});

/** A score per part, within that part's maximum. `null` clears it. */
export const scoresSchema = z
  .object(
    Object.fromEntries(
      MANUAL_PARTS.map((k) => [k, z.number().min(0).max(GRADE_PARTS[k], `${k} is out of ${GRADE_PARTS[k]}`).nullable().optional()]),
    ) as Record<(typeof MANUAL_PARTS)[number], z.ZodOptional<z.ZodNullable<z.ZodNumber>>>,
  )
  .strict();

export const gradesSchema = z.object({
  records: z
    .array(z.object({ userId: z.string(), scores: scoresSchema.optional(), comment: z.string().trim().max(1000).optional() }))
    .min(1)
    .max(500),
});

export const teamGradesSchema = z.object({ scores: scoresSchema });

export const issueSchema = z.object({
  userIds: z.array(z.string()).min(1).max(500).optional(),
  // Used when no userIds are given: everyone at or above this total
  minTotal: z.number().min(0).max(100).default(50),
});

export const revokeSchema = z.object({ reason: z.string().trim().min(3).max(500) });
