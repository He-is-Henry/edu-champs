import { describe, expect, it } from "vitest";
import { prefixFromSlug } from "../../src/utils/enroll";

describe("prefixFromSlug", () => {
  it("uses initials and keeps numbers whole", () => {
    expect(prefixFromSlug("edu-champs-5-c2ny")).toBe("EC5C");
    expect(prefixFromSlug("edu-champs-12")).toBe("EC12");
  });
  it("caps the length and always returns something", () => {
    expect(prefixFromSlug("a-b-c-d-e-f-g-h-i-j")).toHaveLength(8);
    expect(prefixFromSlug("")).toBe("EC");
  });
});
