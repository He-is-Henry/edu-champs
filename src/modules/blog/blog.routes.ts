import { Router } from "express";
import { z } from "zod";
import { Cohort } from "../../models/Cohort";
import { Post } from "../../models/Post";
import { User } from "../../models/User";
import { notFound } from "../../utils/httpError";
import { oid, slugify } from "../../utils/misc";

const excerptOf = (body: string) =>
  body
    .replace(/[#*_`>\[\]()!-]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);

const postSchema = z.object({
  title: z.string().trim().min(3).max(150),
  body: z.string().trim().min(1).max(30_000),
  excerpt: z.string().trim().max(300).optional(),
  published: z.boolean().default(false),
});
const postUpdateSchema = postSchema.partial();

// ------------------------------------------------------------------ admin (mounted inside the admin router)

export const adminBlogRouter = Router();

async function uniqueSlug(cohort: unknown, title: string, ignoreId?: string) {
  const base = slugify(title) || "post";
  for (let i = 0; ; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    const clash = await Post.exists({ cohort: cohort as string, slug, ...(ignoreId ? { _id: { $ne: ignoreId } } : {}) });
    if (!clash) return slug;
  }
}

adminBlogRouter.get("/cohorts/:id/posts", async (req, res) => {
  const items = await Post.find({ cohort: oid(req.params.id, "Cohort") }, "-body").sort({ createdAt: -1 });
  res.json({ items });
});

adminBlogRouter.post("/cohorts/:id/posts", async (req, res) => {
  const cohortId = oid(req.params.id, "Cohort");
  if (!(await Cohort.exists({ _id: cohortId }))) throw notFound("Cohort not found");
  const body = postSchema.parse(req.body);
  const post = await Post.create({
    ...body,
    cohort: cohortId,
    slug: await uniqueSlug(cohortId, body.title),
    excerpt: body.excerpt || excerptOf(body.body),
    publishedAt: body.published ? new Date() : undefined,
    author: req.auth!.userId,
  });
  res.status(201).json(post);
});

adminBlogRouter.get("/posts/:pid", async (req, res) => {
  const post = await Post.findById(oid(req.params.pid, "Post"));
  if (!post) throw notFound("Post not found");
  res.json(post);
});

adminBlogRouter.patch("/posts/:pid", async (req, res) => {
  const post = await Post.findById(oid(req.params.pid, "Post"));
  if (!post) throw notFound("Post not found");
  const body = postUpdateSchema.parse(req.body);
  post.set(body);
  if (body.body !== undefined && body.excerpt === undefined) post.excerpt = excerptOf(post.body);
  // The date people see is when it first went live, not the last edit; the link never changes once published
  if (body.published && !post.publishedAt) post.publishedAt = new Date();
  if (body.title && !post.publishedAt) post.slug = await uniqueSlug(post.cohort, body.title, post.id);
  await post.save();
  res.json(post);
});

adminBlogRouter.delete("/posts/:pid", async (req, res) => {
  const r = await Post.deleteOne({ _id: oid(req.params.pid, "Post") });
  if (!r.deletedCount) throw notFound("Post not found");
  res.status(204).end();
});

// ------------------------------------------------------------------ public

export const publicBlogRouter = Router();

const publicCohort = async (slug: string) => {
  const cohort = await Cohort.findOne({ slug: slug.toLowerCase(), status: { $ne: "draft" } }, "name slug");
  if (!cohort) throw notFound("Cohort not found");
  return cohort;
};

publicBlogRouter.get("/cohorts/:slug/posts", async (req, res) => {
  const cohort = await publicCohort(req.params.slug);
  const posts = await Post.find({ cohort: cohort._id, published: true }, "-body").sort({ publishedAt: -1 }).populate<{ author: InstanceType<typeof User> }>("author", "name");
  res.json({
    cohort: { name: cohort.name, slug: cohort.slug },
    items: posts.map((p) => ({ slug: p.slug, title: p.title, excerpt: p.excerpt ?? "", publishedAt: p.publishedAt, author: p.author?.name ?? null })),
  });
});

publicBlogRouter.get("/cohorts/:slug/posts/:postSlug", async (req, res) => {
  const cohort = await publicCohort(req.params.slug);
  const post = await Post.findOne({ cohort: cohort._id, slug: req.params.postSlug, published: true }).populate<{ author: InstanceType<typeof User> }>("author", "name");
  if (!post) throw notFound("Post not found");
  res.json({
    cohort: { name: cohort.name, slug: cohort.slug },
    post: { slug: post.slug, title: post.title, body: post.body, excerpt: post.excerpt ?? "", publishedAt: post.publishedAt, author: post.author?.name ?? null },
  });
});
