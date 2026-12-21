import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import {
  createMarkdownProject,
  removeMarkdownProject,
  richTextEditor,
  writeProjectFile,
} from "./helpers";

/** A review page like the real ones: inline CSS and JS, relative `/api` calls. */
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Stub review</title>
<style>h1 { color: rgb(12, 34, 56); }</style>
<h1 data-testid="heading">Stub review</h1>
<p id="script" data-testid="script">script did not run</p>
<input id="draft" data-testid="draft">
<button id="go" data-testid="go">Listo</button>
<p id="state" data-testid="state"></p>
<script>
  const t = new URLSearchParams(location.search).get('t') || '';
  let shell = 'reached';
  try { parent.document.title; } catch (e) { shell = 'blocked'; }
  document.getElementById('script').textContent = 'script ran, shell ' + shell;
  document.getElementById('go').onclick = async () => {
    try {
      const r = await fetch('/api/answer?t=' + encodeURIComponent(t), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ general: document.getElementById('draft').value }),
      });
      document.getElementById('state').textContent = 'sent ' + r.status;
    } catch (e) { document.getElementById('state').textContent = 'no network'; }
  };
</script>`;

interface Call {
  method: string;
  url: string;
  body: string;
}

test.describe("HTML pages as review tabs", () => {
  let projectDir: string;
  let backend: Server;
  let backendUrl: string;
  let calls: Call[];

  test.beforeEach(async () => {
    projectDir = createMarkdownProject("tab-html");
    calls = [];
    backend = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const url = req.url ?? "";
        if (url.startsWith("/api/")) {
          calls.push({ method: req.method ?? "", url, body });
          res.setHeader("Content-Type", "application/json");
          res.end("{}");
          return;
        }
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.end(PAGE);
      });
    });
    await new Promise<void>((resolve) =>
      backend.listen(0, "127.0.0.1", resolve),
    );
    backendUrl = `http://127.0.0.1:${(backend.address() as AddressInfo).port}/?t=tok`;
  });

  test.afterEach(async () => {
    backend.closeAllConnections();
    await new Promise((resolve) => backend.close(resolve));
    removeMarkdownProject(projectDir);
  });

  const tabId = (page: Page, filePath: string) =>
    page.getByTestId(`tab-window-tab-${filePath}`);
  const frameOf = (page: Page, filePath: string) =>
    page.getByTestId(`tab-window-frame-${filePath}`).contentFrame();

  test("shows a page beside markdown and sends its button to its own server @smoke", async ({
    page,
    request,
  }) => {
    const markdownPath = writeProjectFile(projectDir, "notes.md", "# Notes\n");
    const htmlPath = writeProjectFile(projectDir, "review.html", PAGE);
    const opened = await request.post("/api/tabs/open", {
      data: {
        tabs: [{ path: markdownPath }, { path: htmlPath, backend: backendUrl }],
        now: true,
        windowId: crypto.randomUUID(),
      },
    });
    const { url } = (await opened.json()) as { url: string };
    await page.goto(url);

    await expect(richTextEditor(frameOf(page, markdownPath))).toContainText(
      "Notes",
    );
    await expect(tabId(page, htmlPath)).toContainText("Stub review");

    await tabId(page, htmlPath).click();
    const frame = frameOf(page, htmlPath);
    await expect(frame.getByTestId("script")).toHaveText(
      "script ran, shell blocked",
    );
    await expect(frame.getByTestId("heading")).toHaveCSS(
      "color",
      "rgb(12, 34, 56)",
    );
    await frame.getByTestId("draft").fill("looks good");

    // Both tabs keep their state across switching.
    await tabId(page, markdownPath).click();
    await expect(richTextEditor(frameOf(page, markdownPath))).toBeVisible();
    await tabId(page, htmlPath).click();
    await expect(frame.getByTestId("draft")).toHaveValue("looks good");

    await frame.getByTestId("go").click();
    await expect(frame.getByTestId("state")).toHaveText("sent 200");
    expect(calls).toEqual([
      {
        method: "POST",
        url: "/api/answer?t=tok",
        body: JSON.stringify({ general: "looks good" }),
      },
    ]);
  });

  test("reloads an open page when `tabs add` brings a new server URL", async ({
    page,
    request,
  }) => {
    const htmlPath = writeProjectFile(projectDir, "review.html", PAGE);
    const windowId = crypto.randomUUID();
    const add = (backend: string) =>
      request.post("/api/tabs/open", {
        data: { tabs: [{ path: htmlPath, backend }], now: true, windowId },
      });
    const { url } = (await (await add(backendUrl)).json()) as { url: string };
    await page.goto(url);
    const frame = frameOf(page, htmlPath);
    await frame.getByTestId("go").click();
    await expect(frame.getByTestId("state")).toHaveText("sent 200");

    await add(backendUrl.replace("t=tok", "t=second"));
    await expect(frame.getByTestId("state")).toHaveText("");
    await frame.getByTestId("go").click();
    await expect(frame.getByTestId("state")).toHaveText("sent 200");
    expect(calls.map((call) => call.url)).toEqual([
      "/api/answer?t=tok",
      "/api/answer?t=second",
    ]);
  });

  test("shows a page with no server in a sandbox with no network", async ({
    page,
    request,
  }) => {
    const htmlPath = writeProjectFile(projectDir, "static.html", PAGE);
    const opened = await request.post("/api/tabs/open", {
      data: {
        tabs: [{ path: htmlPath }],
        now: true,
        windowId: crypto.randomUUID(),
      },
    });
    const { url } = (await opened.json()) as { url: string };
    await page.goto(url);

    const frame = frameOf(page, htmlPath);
    await expect(frame.getByTestId("script")).toHaveText(
      "script ran, shell blocked",
    );
    await frame.getByTestId("go").click();
    await expect(frame.getByTestId("state")).toHaveText("no network");
  });
});
