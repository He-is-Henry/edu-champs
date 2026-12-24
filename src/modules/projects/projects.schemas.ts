import { z } from "zod";
import { GRADE_PARTS, MANUAL_PARTS } from "../../utils/grading";

const link = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v) && URL.canParse(v), "Must be a full link starting with http:// or https://");
const optionalLink = link.optional().or(z.literal("").transform(() => undefined));

const base = z.object({
  title: z.string().trim().max(100).optional(),
  summary: z.string().trim().max(2000).optional(),
  repoUrl: optionalLink,
  liveUrl: optionalLink,
  videoUrl: optionalLink,
  slidesUrl: optionalLink,
});

/**
 * What a student must hand in depends on the task: a project needs a title, a description of what it does and a
 * code link; an assignment needs an answer, a link, or both.
 */
export const submissionFields = (kind: "project" | "assignment") =>
  base.superRefine((v, ctx) => {
    if (kind === "project") {
      if (!v.title || v.title.length < 3) ctx.addIssue({ code: "custom", path: ["title"], message: "Give the project a title (3+ characters)" });
      if (!v.summary || v.summary.length < 10) ctx.addIssue({ code: "custom", path: ["summary"], message: "Describe what it does (10+ characters)" });
      if (!v.repoUrl) ctx.addIssue({ code: "custom", path: ["repoUrl"], message: "Add a link to your code" });
    } else if (!v.summary && !v.repoUrl) {
      ctx.addIssue({ code: "custom", path: ["summary"], message: "Write your answer or add a link" });
    }
  });

export const taskSchema = z
  .object({
    kind: z.enum(["project", "assignment"]),
    title: z.string().trim().min(3).max(120),
    description: z.string().trim().max(3000).optional(),
    isFinal: z.boolean().default(false),
    mode: z.enum(["team", "individual"]).optional(),
    dueAt: z.coerce.date().nullable().optional(),
    published: z.boolean().default(false),
  })
  .transform((t) => ({ ...t, mode: t.kind === "assignment" ? ("individual" as const) : (t.mode ?? ("team" as const)), isFinal: t.kind === "project" && t.isFinal }));

/** For edits: any field may be left out. */
export const taskUpdateSchema = z.object({
  title: z.string().trim().min(3).max(120).optional(),
  description: z.string().trim().max(3000).optional(),
  isFinal: z.boolean().optional(),
  mode: z.enum(["team", "individual"]).optional(),
  dueAt: z.coerce.date().nullable().optional(),
  published: z.boolean().optional(),
});

export const reviewSchema = z.object({
  reviewStatus: z.enum(["pending", "approved", "changes_requested"]).optional(),
  feedback: z.string().trim().max(2000).optional(),
  featured: z.boolean().optional(),
});

export const projectSettingsSchema = z.object({
  gradesReleased: z.boolean().optional(),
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
