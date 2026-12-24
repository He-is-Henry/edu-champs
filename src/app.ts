import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
import helmet from "helmet";
import { env } from "./config/env";
import { errorHandler, notFoundHandler } from "./middleware/errors";
import { adminRouter } from "./modules/admin/admin.routes";
import { agendaRouter } from "./modules/agenda/agenda.routes";
import { publicBlogRouter } from "./modules/blog/blog.routes";
import mongoose from "mongoose";
import { getClientInfo } from "./utils/clientInfo";
import { jobStatus, jobsHealthy } from "./jobs/reminders";
import { jobsRouter, notificationsRouter } from "./modules/notifications/notifications.routes";
import { projectsPublicRouter } from "./modules/projects/projects.public.routes";
import { projectsStudentRouter } from "./modules/projects/projects.student.routes";
import { quizzesRouter } from "./modules/quizzes/quizzes.student.routes";
import { publicRouter } from "./modules/applications/applications.public.routes";
import { authRouter } from "./modules/auth/auth.routes";
import { cohortsRouter } from "./modules/cohorts/cohorts.routes";
import { profilesRouter } from "./modules/profiles/profiles.routes";

export function createApp() {
  const app = express();

  // Needed so req.ip is the real client IP when behind a proxy (login tracking relies on this)
  app.set("trust proxy", env.TRUST_PROXY);

  app.use(helmet());
  app.use(cors({ origin: env.CLIENT_ORIGIN, credentials: true }));
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Setup helper: shows how the caller's address is being worked out. Only reflects back what the caller sent.
  app.get("/api/ip-check", (req, res) => {
    const info = getClientInfo(req);
    res.json({
      usedIp: info.ip,
      location: info.location.label,
      trustProxy: env.TRUST_PROXY,
      clientIpHeader: env.CLIENT_IP_HEADER ?? null,
      expressIp: req.ip,
      expressIps: req.ips, // with TRUST_PROXY=n, the forwarded chain Express can see
      socketAddress: req.socket.remoteAddress,
      headers: Object.fromEntries(
        ["x-forwarded-for", "cf-connecting-ip", "true-client-ip", "x-real-ip"].map((h) => [h, req.get(h) ?? null]),
      ),
    });
  });

  // Point an uptime monitor here. It answers 503 when the database is down or the reminder loop has stopped ticking.
  app.get("/api/health", (_req, res) => {
    const db = mongoose.connection.readyState === 1;
    const jobs = jobsHealthy();
    res.status(db && jobs ? 200 : 503).json({
      ok: db && jobs,
      db,
      reminders: { running: jobStatus.started, lastRunAt: jobStatus.lastRunAt, lastError: jobStatus.lastError },
    });
  });
  app.use("/api/auth", authRouter);
  app.use("/api/cohorts", cohortsRouter);
  app.use("/api/cohorts", projectsStudentRouter);
  app.use("/api/profiles", profilesRouter);
  app.use("/api/public", publicRouter);
  app.use("/api/public", projectsPublicRouter);
  app.use("/api/quizzes", quizzesRouter);
  app.use("/api/notifications", notificationsRouter);
  app.use("/api/jobs", jobsRouter);
  app.use("/api/agenda", agendaRouter);
  app.use("/api/public", publicBlogRouter);
  app.use("/api/admin", adminRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
