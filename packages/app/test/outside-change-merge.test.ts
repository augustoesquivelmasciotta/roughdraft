import { describe, expect, it } from "vitest";
import { getCriticMarkdownCommentIds } from "../src/critic-markup";
import { mergeOutsideChange } from "../src/outside-change-merge";

// A review document the page opened: one comment by the user.
const base = `# Cards

- [ ] First card
- [ ] Second card

Intro paragraph.{>>Is this right?<<}{#c1}

---
comments:
  c1:
    by: user
    at: "2026-11-30T10:00:00.000Z"
`;

describe("mergeOutsideChange", () => {
  it("keeps the draft and an outside edit to other lines", () => {
    const ours = base.replace("- [ ] First card", "- [x] First card");
    const theirs = base.replace("Intro paragraph.", "Intro paragraph, fixed.");

    const result = mergeOutsideChange(base, ours, theirs);

    expect(result).toEqual({
      status: "merged",
      markdown: base
        .replace("- [ ] First card", "- [x] First card")
        .replace("Intro paragraph.", "Intro paragraph, fixed."),
    });
  });

  it("keeps edits to neighbouring lines from both sides", () => {
    const ours = base.replace("- [ ] First card", "- [x] First card");
    const theirs = base.replace("- [ ] Second card", "- [x] Second card");

    const result = mergeOutsideChange(base, ours, theirs);

    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect(result.markdown).toContain("- [x] First card\n- [x] Second card");
  });

  it("keeps an agent reply and a new user comment added at the same place", () => {
    const theirs = `${base}  c2:
    body: Yes, it is.
    by: AI
    at: "2026-11-30T10:05:00.000Z"
    re: c1
`;
    const ours = base
      .replace("- [ ] Second card", "- [ ] Second card{>>Typo?<<}{#c3}")
      .concat(`  c3:
    by: user
    at: "2026-11-30T10:06:00.000Z"
`);

    const result = mergeOutsideChange(base, ours, theirs);

    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect([...getCriticMarkdownCommentIds(result.markdown)].sort()).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
    expect(result.markdown).toContain("body: Yes, it is.");
    expect(result.markdown).toContain("Second card{>>Typo?<<}{#c3}");
  });

  it("moves an outside comment to a free id when the draft took the same id", () => {
    // The agent replied as c2 while the user, not seeing it, also wrote c2.
    const theirs = `${base}  c2:
    body: Yes, it is.
    by: AI
    at: "2026-11-30T10:05:00.000Z"
    re: c1
`;
    const ours = base
      .replace("- [ ] Second card", "- [ ] Second card{>>Typo?<<}{#c2}")
      .concat(`  c2:
    by: user
    at: "2026-11-30T10:06:00.000Z"
`);

    const result = mergeOutsideChange(base, ours, theirs);

    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect(result.markdown).toContain("Second card{>>Typo?<<}{#c2}");
    expect(result.markdown).toContain(
      `  c3:
    body: Yes, it is.
    by: AI
    at: "2026-11-30T10:05:00.000Z"
    re: c1`,
    );
    expect([...getCriticMarkdownCommentIds(result.markdown)].sort()).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
  });

  it("keeps a comment the user deleted deleted", () => {
    const ours = base.replace("{>>Is this right?<<}{#c1}", "").replace(
      `  c1:
    by: user
    at: "2026-11-30T10:00:00.000Z"
`,
      "",
    );
    const theirs = base.replace("# Cards", "# Cards, round 2");

    const result = mergeOutsideChange(base, ours, theirs);

    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect(result.markdown).toContain("# Cards, round 2");
    expect(result.markdown).not.toContain("{#c1}");
  });

  it("reports a conflict when both sides changed the same line differently", () => {
    const ours = base.replace("Intro paragraph.", "Intro paragraph by me.");
    const theirs = base.replace("Intro paragraph.", "Intro paragraph by AI.");

    expect(mergeOutsideChange(base, ours, theirs)).toEqual({
      status: "conflict",
    });
  });

  it("takes the side that changed when only one did", () => {
    const changed = base.replace("# Cards", "# Deck");

    expect(mergeOutsideChange(base, base, changed)).toEqual({
      status: "merged",
      markdown: changed,
    });
    expect(mergeOutsideChange(base, changed, base)).toEqual({
      status: "merged",
      markdown: changed,
    });
  });
});
