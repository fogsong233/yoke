import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { issueIdPattern, issueSummary } from "../src/project/issues";
import { MdBlock } from "../src/chat/markdown";

describe("issue ids in text", () => {
  it("match only where they stand alone", () => {
    const pattern = issueIdPattern(["10-06#1", "F7", "h3r2#1"])!;
    const found = (s: string) => [...s.matchAll(pattern)].map((m) => m[0]);
    expect(found("见10-06#1、h3r2#1 和 F7。")).toEqual(["10-06#1", "h3r2#1", "F7"]);
    expect(found("10-06#14 F71 x10-06#1 09-10-06#1")).toEqual([]);
    expect(issueIdPattern([])).toBeNull();
  });

  it("are left alone in markdown outside the board", () => {
    const { container } = render(<MdBlock>{"See 10-06#1."}</MdBlock>);
    expect(container.querySelector(".issue-ref")).toBeNull();
  });

  it("summarise an issue by its first paragraph", () => {
    expect(issueSummary("First line\nsame paragraph.\n\nSecond.")).toBe(
      "First line same paragraph.",
    );
  });
});
