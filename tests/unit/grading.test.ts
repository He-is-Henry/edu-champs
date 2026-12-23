import { describe, expect, it } from "vitest";
import { certificateCode } from "../../src/utils/certificateCode";
import { GRADE_PARTS, isComplete, totalOf } from "../../src/utils/grading";
import { gradesSchema, submissionSchema } from "../../src/modules/projects/projects.schemas";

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

describe("submission links", () => {
  const ok = { title: "Cool app", summary: "A cool app that does things.", repoUrl: "https://github.com/a/b" };
  it("needs a real http(s) repo link", () => {
    expect(submissionSchema.safeParse(ok).success).toBe(true);
    expect(submissionSchema.safeParse({ ...ok, repoUrl: "github.com/a/b" }).success).toBe(false);
    expect(submissionSchema.safeParse({ ...ok, repoUrl: "javascript:alert(1)" }).success).toBe(false);
  });
  it("treats an empty optional link as not given", () => {
    expect(submissionSchema.parse({ ...ok, liveUrl: "" }).liveUrl).toBeUndefined();
  });
});

describe("certificate codes", () => {
  it("are readable, prefixed and unlikely to repeat", () => {
    const codes = new Set(Array.from({ length: 200 }, () => certificateCode("EC5C")));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(/^EC5C-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  });
});
