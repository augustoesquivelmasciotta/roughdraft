import fs from "node:fs";
import {
  type APIRequestContext,
  expect,
  type Page,
  test,
} from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  readProjectFile,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";

/** Playwright's browser says it is automated; a reader's does not. */
async function asReader(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "webdriver", {
      get: () => false,
    });
  });
}

const AT = '"2026-12-30T10:00:00.000Z"';
const MARKED = [
  "# Plan",
  "",
  "The launch is {~~soon~>on Monday~~}{#s1}.",
  "",
  "The agent wrote {++a longer ++}{#s2}line.",
  "",
  "Somebody wrote {++an unsigned ++}line.",
  "",
  "The budget is {++very ++}{#s3}tight.",
  "",
  "The team is {++quite ++}{#s4}small.",
  "",
  "---",
  "comments:",
  "  c1:",
  '    body: "Is this right?"',
  "    by: user",
  `    at: ${AT}`,
  "    re: s3",
  "suggestions:",
  ...[
    ["s1", "user"],
    ["s2", "AI"],
    ["s3", "user"],
    ["s4", "user"],
  ].flatMap(([id, by]) => [`  ${id}:`, `    by: ${by}`, `    at: ${AT}`]),
  "",
].join("\n");

test.describe("what the reader writes is plain text", () => {
  const name = "plan.md";
  let projectDir: string;

  test.beforeEach(() => {
    projectDir = createMarkdownProject("own-edits");
  });
  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  const read = () => readProjectFile(projectDir, name);
  const target = () => ({ projectPath: projectDir, path: name });
  const setMode = (request: APIRequestContext, mode: string) =>
    request.put("/api/document-mode", { params: target(), data: { mode } });
  const typeAfter = async (page: Page, text: string, typed: string) => {
    await richTextEditor(page).getByText(text).click();
    await page.keyboard.press("End");
    await page.keyboard.type(typed);
  };
  const expectColorless = async (page: Page) => {
    await page.waitForTimeout(1_500);
    await expect(richTextEditor(page).getByTestId("change-block")).toHaveCount(
      0,
    );
  };

  test("typing in a document with no saved mode writes plain text @smoke", async ({
    page,
    request,
  }) => {
    const filePath = writeProjectFile(projectDir, name, "# Plan\n\nFirst.\n");
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expect(page.getByTestId("document-mode-trigger")).toContainText(
      "Editing",
    );
    await typeAfter(page, "First.", " Typed by hand.");
    await expect.poll(read).toBe("# Plan\n\nFirst. Typed by hand.\n");

    await page.reload();
    await expect(richTextEditor(page)).toContainText("Typed by hand.");
    await expectColorless(page);
    expect(read()).toBe("# Plan\n\nFirst. Typed by hand.\n");

    // An agent edits another line: its edit is not taken for the reader's.
    fs.writeFileSync(filePath, `${read()}\nBy the agent.\n`);
    const edits = await request.get("/api/hand-edits", { params: target() });
    expect((await edits.json()).edits).toMatchObject([
      { kind: "changed", oldText: "First.", newText: "First. Typed by hand." },
    ]);
  });

  test("a document left in suggesting keeps the reader's suggestions @smoke", async ({
    page,
    request,
  }) => {
    const filePath = writeProjectFile(projectDir, name, "# Plan\n\nFirst.\n");
    await setMode(request, "suggesting");
    await asReader(page);
    await openMarkdownFile(page, filePath);
    await typeAfter(page, "First.", " Proposed.");
    await expect.poll(read).toContain("First. {++Proposed.++}");

    await page.reload();
    await expect(richTextEditor(page)).toContainText("Proposed.");
    await page.waitForTimeout(2_000);
    expect(read()).toContain("First. {++Proposed.++}");

    // Once they go back to editing, the next reload takes it in.
    await page.getByTestId("document-mode-trigger").click();
    await page.getByTestId("document-mode-option-editing").click();
    await page.waitForTimeout(1_500);
    expect(read()).toContain("First. {++Proposed.++}");
    await page.reload();
    await expect.poll(read).toBe("# Plan\n\nFirst. Proposed.\n");
  });

  test("a seen reload takes in the reader's own suggestions and nobody else's @smoke", async ({
    page,
    browser,
    request,
  }) => {
    const filePath = writeProjectFile(projectDir, name, MARKED);

    // An agent's browser changes nothing.
    const agent = await browser.newPage();
    await openMarkdownFile(agent, filePath);
    await expect(richTextEditor(agent)).toContainText("on Monday");
    await agent.waitForTimeout(2_500);
    await agent.close();
    expect(read()).toBe(MARKED);

    await asReader(page);
    await openMarkdownFile(page, filePath);
    await expect.poll(read).toContain("The launch is on Monday.\n");
    const saved = read();
    expect(saved).toContain("The team is quite small.\n");
    expect(saved).toContain("{++a longer ++}{#s2}line.");
    // Saved with an author by now, and not as the reader's.
    expect(saved).toMatch(
      /Somebody wrote \{\+\+an unsigned\+\+\}\{#s5\} line\./,
    );
    expect(saved).toMatch(/ s5:\n {4}by: AI\n/);
    // A question of theirs nobody answered yet would be lost with it.
    expect(saved).toContain("{++very ++}{#s3}tight.");
    expect(saved).toContain("Is this right?");
    expect(saved).not.toContain("s1:");
    await expectColorless(page);

    // What they changed is still told apart, for the agent.
    const edits = await request.get("/api/hand-edits", { params: target() });
    expect((await edits.json()).edits).toMatchObject([
      { oldText: "The launch is soon.", newText: "The launch is on Monday." },
      { oldText: "The team is small.", newText: "The team is quite small." },
    ]);

    // The answer is read on one load, and the suggestion goes in on the next.
    fs.writeFileSync(
      filePath,
      saved.replace(
        "suggestions:",
        [
          "  c2:",
          '    body: "Yes."',
          "    by: AI",
          `    at: ${AT}`,
          "    re: c1",
          "suggestions:",
        ].join("\n"),
      ),
    );
    await page.reload();
    await expect(page.getByTestId("document-review-rail")).toContainText(
      "Yes.",
    );
    await page.waitForTimeout(2_000);
    expect(read()).toContain("{++very ++}{#s3}tight.");
    await page.reload();
    await expect.poll(read).toContain("The budget is very tight.\n");
    expect(read()).toContain("{++a longer ++}{#s2}line.");
    expect(read()).toContain("{++an unsigned++}{#s5} line.");
  });
});
