import { describe, expect, it } from "vitest";
import { certificateCode } from "../../src/utils/certificateCode";
import { GRADE_PARTS, isComplete, totalOf } from "../../src/utils/grading";
import { gradesSchema, submissionFields, taskSchema } from "../../src/modules/projects/projects.schemas";

describe("grading", () => {
  it("marks add up to 100", () => {
    expect(Object.values(GRADE_PARTS).reduce((a, b) => a + b, 0)).toBe(100);
  });
  it("totals hand-marked parts plus quizzes; missing parts count as 0", () => {
    expect(totalOf({ research: 8, ui: 12.5 }, 7.25)).toBe(27.75);
    expect(totalOf(undefined, 0)).toBe(0);
    expect(totalOf(null, 4)).toBe(4);
  });
  it("is complete only when all five hand-marked parts are set (0 counts)", () => {
    expect(isComplete({ research: 0, collaboration: 1, functionality: 2, ui: 3, presentation: 4 })).toBe(true);
    expect(isComplete({ research: 1 })).toBe(false);
  });
  it("rejects a score above its maximum, and unknown parts", () => {
    const rec = (scores: unknown) => gradesSchema.safeParse({ records: [{ userId: "x", scores }] }).success;
    expect(rec({ functionality: 30 })).toBe(true);
    expect(rec({ functionality: 31 })).toBe(false);
    expect(rec({ ui: -1 })).toBe(false);
    expect(rec({ bonus: 5 })).toBe(false);
    expect(rec({ ui: null })).toBe(true);
  });
});

describe("submission rules", () => {
  const project = submissionFields("project");
  const assignment = submissionFields("assignment");
  const ok = { title: "Cool app", summary: "A cool app that does things.", repoUrl: "https://github.com/a/b" };

  it("a project needs a title, a description and a real http(s) code link", () => {
    expect(project.safeParse(ok).success).toBe(true);
    expect(project.safeParse({ ...ok, repoUrl: "github.com/a/b" }).success).toBe(false);
    expect(project.safeParse({ ...ok, repoUrl: "javascript:alert(1)" }).success).toBe(false);
    expect(project.safeParse({ ...ok, repoUrl: undefined }).success).toBe(false);
    expect(project.safeParse({ ...ok, summary: "short" }).success).toBe(false);
  });
  it("an assignment needs an answer, a link, or both, and no title", () => {
    expect(assignment.safeParse({ summary: "My answer" }).success).toBe(true);
    expect(assignment.safeParse({ repoUrl: "https://docs.google.com/x" }).success).toBe(true);
    expect(assignment.safeParse({}).success).toBe(false);
    expect(assignment.safeParse({ repoUrl: "nope" }).success).toBe(false);
  });
  it("treats an empty optional link as not given", () => {
    expect(project.parse({ ...ok, liveUrl: "" }).liveUrl).toBeUndefined();
  });
});

describe("certificate codes", () => {
  it("are readable, prefixed and unlikely to repeat", () => {
    const codes = new Set(Array.from({ length: 200 }, () => certificateCode("EC5C")));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^EC5C-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  });
});

describe("task rules", () => {
  it("assignments are always individual and never final; projects default to team", () => {
    expect(taskSchema.parse({ kind: "assignment", title: "Essay one", mode: "team", isFinal: true })).toMatchObject({ mode: "individual", isFinal: false });
    expect(taskSchema.parse({ kind: "project", title: "Hackathon app" })).toMatchObject({ mode: "team", isFinal: false, published: false });
    expect(taskSchema.parse({ kind: "project", title: "Capstone", isFinal: true, mode: "individual" })).toMatchObject({ mode: "individual", isFinal: true });
  });
});
