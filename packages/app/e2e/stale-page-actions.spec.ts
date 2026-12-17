import fs from "node:fs";
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  createMarkdownProject,
  documentSaveStatus,
  fileConflictNotice,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

const FILE = "review.md";

// The page keeps showing the body it loaded after an agent edits the file, so
// every action below is taken on stale text. Version polling stays on.
test.describe("actions on a page the agent edited underneath", () => {
  let projectDir: string;
  let filePath: string;
  let pendingWatch: Promise<unknown> | null;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("stale-page-actions");
    pendingWatch = null;
  });

  test.afterEach(async () => {
    await pendingWatch?.catch(() => undefined);
    removeMarkdownProject(projectDir);
  });

  const fileNow = () => readProjectFile(projectDir, FILE);

  /**
   * Opens `lines`, then rewrites the file as the agent would (each pair is one
   * [from, to] replacement) and waits for the page to have read that write.
   */
  async function openThenAgentEdits(
    page: Page,
    lines: string[],
    edits: Array<[string, string]>,
    { editing = false } = {},
  ) {
    const original = `${lines.join("\n")}\n`;
    filePath = writeProjectFile(projectDir, FILE, original);
    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page)).toBeVisible();
    // Documents open in Suggesting mode, where typing is saved as a suggestion.
    if (editing) {
      await page.getByTestId("document-mode-trigger").click();
      await page.getByTestId("document-mode-option-editing").click();
      await expect(page.getByTestId("document-mode-trigger")).toContainText(
        "Editing",
      );
    }

    const agentVersion = edits.reduce(
      (text, [from, to]) => text.replace(from, to),
      original,
    );
    fs.writeFileSync(filePath, agentVersion);
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();
    return agentVersion;
  }

  /** Waits until the user's action reaches the file, with no conflict. */
  async function expectMergedSave(page: Page, userAction: RegExp) {
    await expect
      .poll(async () => {
        if (await fileConflictNotice(page).count()) return "conflict notice";
        return userAction.test(fileNow()) ? "saved" : "not saved yet";
      })
      .toBe("saved");
    await expect(documentSaveStatus(page)).toHaveAttribute(
      "aria-label",
      "Saved",
    );
    await expect(fileConflictNotice(page)).toHaveCount(0);
  }

  async function commentOn(page: Page, phrase: string, comment: string) {
    await selectRichText(page, phrase);
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill(comment);
    await page.getByTestId("comment-rail-c1-action-save").click();
  }

  async function typeOver(page: Page, phrase: string, replacement: string) {
    await selectRichText(page, phrase);
    await page.keyboard.type(replacement);
  }

  function checkbox(page: Page, taskText: string) {
    return richTextEditor(page)
      .getByRole("listitem")
      .filter({ hasText: taskText })
      .getByRole("checkbox");
  }

  /** «I'm done» only shows while an agent is waiting for the review. */
  function waitForReview(request: APIRequestContext) {
    pendingWatch = request.post("/api/review-events/watch", {
      data: { projectPath: projectDir, path: FILE, timeoutSeconds: 15 },
    });
  }

  test.describe("same line, different words", () => {
    test("merges an inline comment with a reworded sentence of its paragraph", async ({
      page,
    }) => {
      await openThenAgentEdits(
        page,
        [
          "# Plan",
          "",
          "The launch is planned for March. The budget still needs a sign-off.",
          "",
          "Owner: Ana.",
        ],
        [
          ["still needs a sign-off", "was approved yesterday"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      await commentOn(page, "planned for March", "Which week?");

      await expectMergedSave(page, /Which week\?/);
      expect(fileNow()).toMatch(
        /The launch is \{==planned for March==\}\{>>Which week\?<<\}\{[^}]*\}\. The budget was approved yesterday\./,
      );
      expect(fileNow()).toContain("Owner: Bruno.");
    });

    test("merges a heading comment with a reworded heading", async ({
      page,
    }) => {
      await openThenAgentEdits(
        page,
        ["## Rollout plan for the pilot", "", "Owner: Ana."],
        [
          ["the pilot", "the beta cohort"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      await commentOn(page, "Rollout plan", "Too vague");

      await expectMergedSave(page, /Too vague/);
      expect(fileNow()).toMatch(
        /## \{==Rollout plan==\}\{>>Too vague<<\}\{[^}]*\} for the beta cohort/,
      );
      expect(fileNow()).toContain("Owner: Bruno.");
    });

    test("merges a Done Reviewing overall comment with the agent's edits", async ({
      page,
      request,
    }) => {
      waitForReview(request);
      await openThenAgentEdits(
        page,
        ["# Plan", "", "The launch is in March.", "", "Owner: Ana."],
        [
          ["in March", "in April"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      await page.getByTestId("review-handoff-comment-trigger").click();
      await page
        .getByTestId("review-handoff-overall-comment")
        .fill("Looks good overall.");
      await page.getByTestId("review-handoff-submit-comment").click();

      await expectMergedSave(page, /Looks good overall\./);
      expect(fileNow()).toContain("The launch is in April.");
      expect(fileNow()).toContain("Owner: Bruno.");
    });

    test("merges ticking a box with a reworded task line", async ({ page }) => {
      await openThenAgentEdits(
        page,
        [
          "# Tasks",
          "",
          "- [ ] Send the invite to the team on Monday",
          "",
          "Owner: Ana.",
        ],
        [
          ["to the team", "to all volunteers"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      await checkbox(page, "Send the invite").click();

      await expectMergedSave(page, /- \[x\] Send the invite/);
      expect(fileNow()).toContain(
        "- [x] Send the invite to all volunteers on Monday",
      );
      expect(fileNow()).toContain("Owner: Bruno.");
    });

    test("merges unticking a box with a task line reworded near its end", async ({
      page,
    }) => {
      await openThenAgentEdits(
        page,
        [
          "# Tasks",
          "",
          "- [x] Book the room for the workshop on Friday",
          "",
          "Owner: Ana.",
        ],
        [
          ["on Friday", "on Saturday"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      await checkbox(page, "Book the room").click();

      await expectMergedSave(page, /- \[ \] Book the room/);
      expect(fileNow()).toContain(
        "- [ ] Book the room for the workshop on Saturday",
      );
      expect(fileNow()).toContain("Owner: Bruno.");
    });

    for (const { mode, editing, saved } of [
      { mode: "Editing", editing: true, saved: "on Thursday" },
      {
        mode: "Suggesting",
        editing: false,
        saved: "{~~on Friday~>on Thursday~~}",
      },
    ]) {
      test(`merges typing in ${mode} mode with a reworded sentence of the same paragraph`, async ({
        page,
      }) => {
        await openThenAgentEdits(
          page,
          [
            "# Plan",
            "",
            "The kickoff is on Friday. Lunch is provided by the venue.",
            "",
            "Owner: Ana.",
          ],
          [
            ["provided by the venue", "not included"],
            ["Owner: Ana.", "Owner: Bruno."],
          ],
          { editing },
        );

        await typeOver(page, "on Friday", "on Thursday");

        await expectMergedSave(page, /on Thursday/);
        // A suggestion's mark is followed by its id and date.
        expect(fileNow().replace(/\{id="[^}]*\}/g, "")).toContain(
          `The kickoff is ${saved}. Lunch is not included.`,
        );
        expect(fileNow()).toContain("Owner: Bruno.");
      });
    }

    test("merges an accepted suggestion with a reworded sentence of its line", async ({
      page,
      request,
    }) => {
      waitForReview(request);
      await openThenAgentEdits(
        page,
        [
          "# Plan",
          "",
          'The demo is {++now ++}{id="s1" by="AI" at="2026-04-23T18:00:00.000Z"}on Friday. Slides are due the day before.',
          "",
          "Owner: Ana.",
        ],
        [
          ["the day before", "two days earlier"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
      );

      const rail = page.getByTestId("document-review-rail");
      await rail.getByTestId("comment-rail-s1-action-approve").click();
      await rail.getByTestId("comment-rail-s1-action-approve-confirm").click();
      await expect(
        rail.getByTestId("comment-rail-s1-approval-pending"),
      ).toHaveText("Approved");
      await page.getByTestId("review-handoff-button").click();

      await expectMergedSave(page, /The demo is now on Friday\./);
      expect(fileNow()).toContain(
        "The demo is now on Friday. Slides are due two days earlier.",
      );
      expect(fileNow()).toContain("Owner: Bruno.");
    });
  });

  test.describe("same words changed by both", () => {
    /** The user types «Monday» where the agent wrote «Tuesday». */
    async function reachConflict(page: Page) {
      const agentVersion = await openThenAgentEdits(
        page,
        [
          "# Plan",
          "",
          "The review is on Friday. Bring the printed notes.",
          "",
          "- [ ] Order the coffee",
          "",
          "Owner: Ana.",
        ],
        [
          ["on Friday", "on Tuesday"],
          ["the printed notes", "a charged laptop"],
          ["Owner: Ana.", "Owner: Bruno."],
        ],
        { editing: true },
      );

      await typeOver(page, "Friday", "Monday");

      await expect(fileConflictNotice(page)).toBeVisible();
      expect(fileNow()).toBe(agentVersion);
      return agentVersion;
    }

    test("keeping my edit replaces only the disputed words on disk", async ({
      page,
    }) => {
      await reachConflict(page);

      await page.getByTestId("file-conflict-action-overwrite").click();

      await expect.poll(fileNow).toContain("on Monday");
      expect(fileNow()).toContain(
        "The review is on Monday. Bring a charged laptop.",
      );
      expect(fileNow()).toContain("Owner: Bruno.");
      await expect(fileConflictNotice(page)).toHaveCount(0);
    });

    test("reloading takes the agent's words and keeps my other unsaved edit", async ({
      page,
    }) => {
      const agentVersion = await reachConflict(page);
      await page.getByTestId("file-conflict-action-keep-editing").click();
      await checkbox(page, "Order the coffee").click();
      await expect(checkbox(page, "Order the coffee")).toBeChecked();
      expect(fileNow()).toBe(agentVersion);

      await page.getByTestId("file-conflict-action-reload").click();

      await expect(richTextEditor(page)).toContainText("on Tuesday");
      await expect.poll(fileNow).toContain("- [x] Order the coffee");
      expect(fileNow()).toContain(
        "The review is on Tuesday. Bring a charged laptop.",
      );
      expect(fileNow()).toContain("Owner: Bruno.");
      await expect(checkbox(page, "Order the coffee")).toBeChecked();
      await expect(fileConflictNotice(page)).toHaveCount(0);
    });
  });

  /** Holds the next request of `method` for the file until released. */
  async function holdNext(page: Page, method: "GET" | "PUT") {
    let release = () => {};
    let held = false;
    let arrived = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reached = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    await page.route(/\/api\/markdown-file\b/, async (route) => {
      if (held || route.request().method() !== method) {
        await route.fallback();
        return;
      }
      held = true;
      arrived();
      await released;
      await route.fallback();
    });
    return { reached, release: () => release() };
  }

  const PLAN = [
    "# Plan",
    "",
    "Alpha stays here.",
    "",
    "The review is on Friday.",
    "",
    "Owner: Ana.",
  ];
  const PLAN_EDITS: Array<[string, string]> = [["on Friday", "on Tuesday"]];

  test("keeps words typed while an earlier save was on its way", async ({
    page,
  }) => {
    await openThenAgentEdits(page, PLAN, PLAN_EDITS, { editing: true });
    const save = await holdNext(page, "PUT");
    await typeOver(page, "stays", "moved");
    await save.reached;
    await typeOver(page, "Friday", "Monday");
    save.release();

    await expect(fileConflictNotice(page)).toBeVisible();
    await page.getByTestId("file-conflict-action-overwrite").click();

    await expect.poll(fileNow).toContain("on Monday");
    expect(fileNow()).toContain("Alpha moved here.");
    await expect(richTextEditor(page)).toContainText("on Monday");
  });

  test("keeps words typed while a conflict was being resolved", async ({
    page,
  }) => {
    await openThenAgentEdits(page, PLAN, PLAN_EDITS, { editing: true });
    await typeOver(page, "Friday", "Monday");
    await expect(fileConflictNotice(page)).toBeVisible();

    const read = await holdNext(page, "GET");
    await page.getByTestId("file-conflict-action-overwrite").click();
    await read.reached;
    await typeOver(page, "Ana", "Carla");
    read.release();

    await expect.poll(fileNow).toContain("Owner: Carla.");
    expect(fileNow()).toContain("on Monday");
    await expect(richTextEditor(page)).toContainText("Owner: Carla.");
  });

  for (const { button, testId } of [
    { button: "overwriting", testId: "file-conflict-action-overwrite" },
    { button: "reloading", testId: "file-conflict-action-reload" },
  ]) {
    test(`keeps both sides when ${button} a file that was deleted and written again`, async ({
      page,
    }) => {
      await openThenAgentEdits(page, PLAN, PLAN_EDITS, { editing: true });
      fs.rmSync(filePath);
      await expect(fileConflictNotice(page)).toBeVisible();
      await typeOver(page, "stays", "moved");
      fs.writeFileSync(filePath, `${PLAN.join("\n")}\n\nAdded by the agent.\n`);

      await page.getByTestId(testId).click();

      await expect.poll(fileNow).toContain("Alpha moved here.");
      expect(fileNow()).toContain("Added by the agent.");
      await expect(richTextEditor(page)).toContainText("Added by the agent.");
      await expect(richTextEditor(page)).toContainText("Alpha moved here.");
    });
  }

  test("does not discard the round over edits the page has not shown", async ({
    page,
  }) => {
    filePath = writeProjectFile(projectDir, FILE, `${PLAN.join("\n")}\n`);
    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page)).toBeVisible();
    await typeOver(page, "stays", "moved");
    await expect.poll(fileNow).toContain("moved");
    await expect(documentSaveStatus(page)).toHaveAttribute(
      "aria-label",
      "Saved",
    );
    const agentVersion = fileNow().replace("on Friday", "on Tuesday");
    fs.writeFileSync(filePath, agentVersion);
    await expect(
      page.getByTestId("document-changed-outside-notice"),
    ).toBeVisible();

    await page.getByTestId("document-file-menu-trigger").click();
    const discard = page.getByTestId("document-file-menu-discard-changes");
    await expect(discard).toHaveText("Recargá (⌘R) antes de descartar");
    await discard.click();
    await discard.click();
    await page.waitForTimeout(1000);

    expect(fileNow()).toBe(agentVersion);
  });
});
