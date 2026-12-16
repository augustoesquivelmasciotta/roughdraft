import { describe, expect, it } from "vitest";
import { getCriticMarkdownComments } from "../src/critic-markup";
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
    expect(
      [...getCriticMarkdownComments(result.markdown).keys()].sort(),
    ).toEqual(["c1", "c2", "c3"]);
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
    expect(
      [...getCriticMarkdownComments(result.markdown).keys()].sort(),
    ).toEqual(["c1", "c2", "c3"]);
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

// Paragraphs and list items are single long lines, so both sides often touch
// the same line in different places.
describe("mergeOutsideChange within one line", () => {
  const commentEndmatter = `
---
comments:
  c1:
    by: user
    at: "2026-11-30T10:00:00.000Z"
`;

  it("merges a flipped box with a rewording of the same task line", () => {
    const line = "- [ ] Send the invite to the team on Monday\n";

    const result = mergeOutsideChange(
      line,
      line.replace("[ ]", "[x]"),
      line.replace("to the team", "to all volunteers"),
    );

    expect(result).toEqual({
      status: "merged",
      markdown: "- [x] Send the invite to all volunteers on Monday\n",
    });
  });

  it("merges a new comment anchor with a rewording of another sentence", () => {
    const line =
      "The launch is planned for March. The budget needs a sign-off.\n";
    const anchor = "{==planned for March==}{>>Which week?<<}{#c1}";

    const result = mergeOutsideChange(
      line,
      line.replace("planned for March", anchor) + commentEndmatter,
      line.replace("needs a sign-off", "was approved"),
    );

    expect(result).toEqual({
      status: "merged",
      markdown: `The launch is ${anchor}. The budget was approved.\n${commentEndmatter}`,
    });
  });

  it("reports a conflict when both rewrite the same sentence around shared words", () => {
    expect(
      mergeOutsideChange(
        "the cat sat on the mat\n",
        "a dog sat on the mat\n",
        "the cat lay on a rug\n",
      ),
    ).toEqual({ status: "conflict" });
  });

  it.each([
    { prefer: "ours", verb: "slept" },
    { prefer: "theirs", verb: "lay" },
  ] as const)("with prefer $prefer, settles only the disputed words and keeps the rest of both sides", ({
    prefer,
    verb,
  }) => {
    const doc = (sentence: string, first: string, second: string) =>
      `${sentence}\n\n${first}\n${second}\n`;

    const result = mergeOutsideChange(
      doc(
        "The cat sat on the mat. It was warm outside.",
        "- [ ] First card",
        "- [ ] Second card",
      ),
      doc(
        "The cat slept on the mat. It was warm outside.",
        "- [x] First card",
        "- [ ] Second card",
      ),
      doc(
        "The cat lay on the mat. It was cold outside.",
        "- [ ] First card",
        "- [ ] Second card, revised",
      ),
      { prefer },
    );

    expect(result).toEqual({
      status: "merged",
      markdown: doc(
        `The cat ${verb} on the mat. It was cold outside.`,
        "- [x] First card",
        "- [ ] Second card, revised",
      ),
    });
  });

  it("with prefer theirs, keeps a comment added inside a rewritten span", () => {
    const line = "The launch is planned for March.\n";
    const ours =
      line.replace("planned", "{==planned==}{>>Sure about this?<<}{#c1}") +
      commentEndmatter;

    const result = mergeOutsideChange(
      line,
      ours,
      "The launch got pushed to April.\n",
      { prefer: "theirs" },
    );

    expect(result.status).toBe("merged");
    if (result.status !== "merged") return;
    expect(result.markdown).toContain("April");
    expect(result.markdown).toContain("{>>Sure about this?<<}{#c1}");
    expect([...getCriticMarkdownComments(result.markdown).keys()]).toEqual([
      "c1",
    ]);
  });

  it("takes a rewritten phrase whole, never half of it", () => {
    const base = "The review is on Friday. Bring the printed notes.\n";
    const ours = base.replace("Friday", "Monday");
    const theirs = base
      .replace("Friday", "Tuesday")
      .replace("the printed notes", "a charged laptop");

    expect(mergeOutsideChange(base, ours, theirs, { prefer: "ours" })).toEqual({
      status: "merged",
      markdown: "The review is on Monday. Bring a charged laptop.\n",
    });
  });
});
