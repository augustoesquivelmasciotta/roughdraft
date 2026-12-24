import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  openMarkdownFile,
  removeMarkdownProject,
  richTextEditor,
  selectRichText,
  writeProjectFile,
} from "./helpers";

/**
 * A click on a link in a review document shows the target next to the
 * document: the text keeps one half, the page takes the other. Before this a
 * click only opened the link's edit box, so links seemed dead (the user, 22/12).
 */
test.describe("links open in a split view", () => {
  let projectDir: string;
  let pages: http.Server;
  let pagesOrigin: string;

  test.use({ viewport: { width: 1500, height: 850 } });

  test.beforeAll(async () => {
    // A page on another origin that may be framed, and one that refuses to be,
    // like Notion (X-Frame-Options) or Substack (CSP frame-ancestors).
    pages = http.createServer((req, res) => {
      if (req.url?.startsWith("/blocked")) {
        res.writeHead(200, {
          "content-type": "text/html",
          "x-frame-options": "SAMEORIGIN",
        });
        res.end("<h1>Blocked page</h1>");
        return;
      }
      if (req.url?.startsWith("/csp")) {
        res.writeHead(200, {
          "content-type": "text/html",
          "content-security-policy": "frame-ancestors 'self' https://*.example",
        });
        res.end("<h1>CSP page</h1>");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<h1>Framed page</h1>");
    });
    await new Promise<void>((resolve) =>
      pages.listen(0, "127.0.0.1", () => resolve()),
    );
    pagesOrigin = `http://127.0.0.1:${(pages.address() as AddressInfo).port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve) => pages.close(() => resolve()));
  });

  test.beforeEach(() => {
    projectDir = createMarkdownProject("link-split");
    writeProjectFile(projectDir, "other.md", "# Other review\n\nHello.\n");
  });

  test.afterEach(() => {
    removeMarkdownProject(projectDir);
  });

  async function openDoc(page: Page) {
    const filler = "Some filler text so the document scrolls. ".repeat(30);
    const filePath = writeProjectFile(
      projectDir,
      "links.md",
      [
        "# Links",
        "",
        "This paragraph has target text to review.",
        "",
        filler,
        "",
        filler,
        "",
        `Read [the framed page](${pagesOrigin}/ok) first.`,
        "",
        `Then [the blocked page](${pagesOrigin}/blocked) and [the CSP page](${pagesOrigin}/csp).`,
        "",
        "And [the other review](./other.md).",
        "",
        filler,
        "",
      ].join("\n"),
    );
    await openMarkdownFile(page, filePath);
    await expect(richTextEditor(page)).toContainText("target text");
  }

  const splitPane = (page: Page) => page.getByTestId("link-split-pane");
  const docLink = (page: Page, name: string) =>
    richTextEditor(page).getByRole("link", { name, exact: true });

  test("a click shows the page beside the document, which keeps its place and its unsent comment @smoke", async ({
    page,
  }) => {
    await openDoc(page);

    // An unsent comment.
    await selectRichText(page, "target text");
    await page.getByTestId("selection-menu-action-comment").click();
    await page.getByTestId("comment-rail-c1-editor").fill("Not sent yet.");

    const link = docLink(page, "the framed page");
    await link.scrollIntoViewIfNeeded();
    await link.click();

    await expect(splitPane(page)).toBeVisible();
    const frame = page.frameLocator("[data-testid=link-split-frame]");
    await expect(
      frame.getByRole("heading", { name: "Framed page" }),
    ).toBeVisible();

    // Half and half.
    const pane = await splitPane(page).boundingBox();
    expect(pane?.width ?? 0).toBeGreaterThan(600);
    expect(pane?.width ?? 0).toBeLessThan(900);
    expect(pane?.x ?? 0).toBeGreaterThan(600);

    // The document did not reload: the draft and the clicked link are still there.
    await expect(page.getByTestId("comment-rail-c1-editor")).toHaveValue(
      "Not sent yet.",
    );
    await expect(link).toBeInViewport();
    const linkBox = await link.boundingBox();
    expect((linkBox?.x ?? 9999) + (linkBox?.width ?? 0)).toBeLessThan(
      pane?.x ?? 0,
    );

    // The edit box does not pop up for a plain click.
    await expect(page.getByTestId("link-url-input")).toHaveCount(0);

    // Closing gives the document its full width back.
    await page.getByTestId("link-split-close").click();
    await expect(splitPane(page)).toHaveCount(0);
    await expect(page.getByTestId("comment-rail-c1-editor")).toHaveValue(
      "Not sent yet.",
    );
  });

  test("a page that refuses to be embedded shows why and a way to open it", async ({
    page,
  }) => {
    await openDoc(page);

    for (const name of ["the blocked page", "the CSP page"]) {
      await docLink(page, name).click();
      await expect(splitPane(page)).toBeVisible();
      await expect(page.getByTestId("link-split-blocked")).toBeVisible();
      await expect(page.getByTestId("link-split-frame")).toHaveCount(0);
      const open = page.getByTestId("link-split-blocked-open");
      await expect(open).toHaveAttribute(
        "href",
        new RegExp(`^${pagesOrigin}/`),
      );
      await expect(open).toHaveAttribute("target", "_blank");
    }
  });

  test("a link to another review document opens that document beside this one", async ({
    page,
  }) => {
    await openDoc(page);
    await docLink(page, "the other review").click();
    const frame = page.frameLocator("[data-testid=link-split-frame]");
    await expect(
      frame.getByTestId("rich-text-editor").getByText("Hello."),
    ).toBeVisible();
  });

  test("a local HTML file runs apart from Roughdraft: no access to its page or its API @smoke", async ({
    page,
  }) => {
    writeProjectFile(
      projectDir,
      "report.html",
      `<p data-testid="shell"></p><p data-testid="api"></p><script>
        const show = (id, text) => {
          document.querySelector('[data-testid=' + id + ']').textContent = text;
        };
        try { parent.document.title; show('shell', 'reached'); }
        catch { show('shell', 'blocked'); }
        fetch('/api/status').then(
          () => show('api', 'reached'), () => show('api', 'blocked'));
      </script>`,
    );
    const filePath = writeProjectFile(
      projectDir,
      "links.md",
      "# Links\n\nSee [the report](./report.html).\n",
    );
    await openMarkdownFile(page, filePath);
    await docLink(page, "the report").click();

    const frame = page.frameLocator("[data-testid=link-split-frame]");
    await expect(frame.getByTestId("shell")).toHaveText("blocked");
    await expect(frame.getByTestId("api")).toHaveText("blocked");

    // The same file in a browser tab of its own.
    const href = await page
      .getByTestId("link-split-open-tab")
      .getAttribute("href");
    await page.goto(href ?? "");
    await expect(page.getByTestId("api")).toHaveText("blocked");
  });

  test("clicking another link swaps the page; the header can open it in a tab", async ({
    page,
  }) => {
    await openDoc(page);
    await docLink(page, "the framed page").click();
    await expect(splitPane(page)).toBeVisible();
    await docLink(page, "the other review").click();
    await expect(page.getByTestId("link-split-pane")).toHaveCount(1);
    await expect(page.getByTestId("link-split-open-tab")).toHaveAttribute(
      "href",
      /other\.md/,
    );
  });
});
