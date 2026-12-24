import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { createApp } from "../../server/src/index";
import {
  type CliRun,
  type PageServer,
  runRoughdraft,
  startPageServer,
} from "./page-server";

const ANSWER_TIMEOUT_MS = 2500;
const appDir = fileURLToPath(new URL("..", import.meta.url));

/**
 * The built app, served by Roughdraft's own server, with a page server beside
 * it and the real CLI for `open`, `watch` and `result`.
 */
test.describe("HTML page reviews in the built app", () => {
  // One worker, so the app is built once.
  test.describe.configure({ mode: "default", timeout: 60_000 });

  let dist: string;
  test.beforeAll(() => {
    test.setTimeout(120_000);
    dist = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-dist-"));
    execFileSync(
      "pnpm",
      ["exec", "vite", "build", "--outDir", dist, "--emptyOutDir"],
      { cwd: appDir, stdio: "pipe" },
    );
  });
  test.afterAll(() => fs.rmSync(dist, { recursive: true, force: true }));

  let dir: string;
  let htmlPath: string;
  let env: Record<string, string>;
  let roughdraft: Server;
  let origin: string;
  let dispose: () => void;
  let pageServer: PageServer;
  let onWatch: () => void;

  test.beforeEach(async () => {
    dir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-page-")),
    );
    htmlPath = path.join(dir, "page.html");
    fs.writeFileSync(htmlPath, "<title>Pick one</title>");
    const cliState = path.join(dir, "cli-state");
    env = {
      ROUGHDRAFT_STATE_DIR: cliState,
      ROUGHDRAFT_NO_OPEN: "1",
      ROUGHDRAFT_NO_UPDATE_CHECK: "1",
      ROUGHDRAFT_ORCA: "0",
    };
    onWatch = () => {};
    roughdraft = createServer((req, res) => {
      if (req.url === "/api/review-events/watch") setTimeout(onWatch, 200);
      handler(req, res);
    });
    await new Promise<void>((resolve) =>
      roughdraft.listen(0, "127.0.0.1", resolve),
    );
    const { port } = roughdraft.address() as AddressInfo;
    const created = createApp({
      port,
      homeDir: dir,
      stateDir: path.join(dir, "state"),
      staticDirPath: dist,
      pageAnswerTimeoutMs: ANSWER_TIMEOUT_MS,
      openTabWindow: async () => true,
    });
    const handler = created.app;
    dispose = created.dispose;
    origin = `http://127.0.0.1:${port}`;
    fs.mkdirSync(cliState, { recursive: true });
    fs.writeFileSync(
      path.join(cliState, "server.json"),
      JSON.stringify({
        port,
        pid: process.pid,
        startedAt: new Date().toISOString(),
        url: origin,
      }),
    );
    pageServer = await startPageServer({
      answerFile: path.join(dir, "page-answer.json"),
      report: (args) => runRoughdraft(["result", htmlPath, ...args], env).exit,
    });
  });

  test.afterEach(async () => {
    await pageServer.close();
    dispose();
    roughdraft.closeAllConnections();
    await new Promise((resolve) => roughdraft.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const byId = (page: Page, name: string) =>
    page.getByTestId(`html-tab-${name}-${htmlPath}`);
  const tab = (page: Page) => page.getByTestId(`tab-window-tab-${htmlPath}`);
  const frame = (page: Page) =>
    page.getByTestId(`tab-window-frame-${htmlPath}`).contentFrame();

  /** Opens the page as an agent does. */
  async function openPage(...flags: string[]) {
    const opened = runRoughdraft(
      [
        "open",
        htmlPath,
        "--backend",
        pageServer.url,
        "--no-watch",
        "--json",
        ...flags,
      ],
      env,
    );
    expect(await opened.exit, opened.stderr()).toBe(0);
    return opened;
  }

  /** The first open: the window it asks for, with a second document in it. */
  async function openWindow(page: Page) {
    const opened = await openPage();
    const { url } = JSON.parse(opened.stdout()) as { url: string };
    // A second document keeps the window open when the page's tab closes.
    const notes = path.join(dir, "notes.md");
    fs.writeFileSync(notes, "# Notes\n");
    const target = new URL(url);
    target.searchParams.append("tab", notes);
    await page.goto(`${origin}${target.pathname}${target.search}`);
    return opened;
  }

  /** Resolves once the watch is waiting on the server. */
  async function startWatch(): Promise<CliRun> {
    const waiting = new Promise<void>((resolve) => {
      onWatch = resolve;
    });
    const watch = runRoughdraft(
      ["watch", htmlPath, "--json", "--timeout", "40"],
      env,
    );
    await waiting;
    return watch;
  }

  async function watched(watch: CliRun) {
    expect(await watch.exit, watch.stderr()).toBe(0);
    return JSON.parse(watch.stdout()) as Record<string, unknown>;
  }

  async function answerAndFinish(page: Page) {
    await frame(page).getByTestId("pick").check();
    await expect(byId(page, "finish")).toBeEnabled();
    await byId(page, "finish").click();
  }

  test("finishes a page: button and hint, saving, saved, the tab closes @smoke", async ({
    page,
  }) => {
    pageServer.outcome = {
      result: [
        "--state",
        "saved",
        "--line",
        "1 choice stored.",
        "--answer-file",
        path.join(dir, "page-answer.json"),
      ],
    };
    await openWindow(page);
    const watch = await startWatch();

    await expect(byId(page, "finish")).toHaveText("I'm done");
    await expect(byId(page, "finish")).toBeDisabled();
    await expect(byId(page, "hint")).toHaveText("1 question left");
    // The host has the button now; the page keeps its storage and its links.
    await expect(frame(page).getByTestId("own-button")).toBeHidden();
    await expect(frame(page).getByTestId("pick")).toHaveAttribute(
      "data-storage",
      "yes",
    );
    const popup = page.waitForEvent("popup");
    await frame(page).getByTestId("popup").click();
    await (await popup).close();

    await answerAndFinish(page);
    await expect(byId(page, "status")).toHaveText("Saving…");
    await expect(byId(page, "status")).toHaveText("Saved. 1 choice stored.");
    await expect(tab(page)).toBeVisible();
    await expect(tab(page)).toHaveCount(0);

    expect(pageServer.answers).toEqual(['{"pick":true}']);
    expect(await Promise.all(pageServer.reports)).toEqual([0]);
    expect(await watched(watch)).toMatchObject({
      path: htmlPath,
      round: 1,
      state: "saved",
      line: "1 choice stored.",
      answerFile: path.join(dir, "page-answer.json"),
    });
  });

  test("keeps a partly saved page open and says what happened", async ({
    page,
  }) => {
    pageServer.outcome = {
      result: ["--state", "partly-saved", "--line", "1 of 2 applied"],
    };
    await openWindow(page);
    const watch = await startWatch();
    await answerAndFinish(page);

    await expect(byId(page, "status")).toHaveText(
      "Partly saved: 1 of 2 applied",
    );
    await expect(byId(page, "finish")).toHaveCount(0);
    expect(await watched(watch)).toMatchObject({ state: "partly-saved" });
    await page.waitForTimeout(4000);
    await expect(tab(page)).toBeVisible();
  });

  test("shows a failed save, and the next press can succeed", async ({
    page,
  }) => {
    pageServer.outcome = { refuse: "disk full" };
    await openWindow(page);
    const watch = await startWatch();
    await answerAndFinish(page);
    await expect(byId(page, "status")).toHaveText(
      "Not saved: disk full. Try again",
    );
    await expect(byId(page, "finish")).toBeEnabled();

    // The same from the page's server instead of from the page.
    pageServer.outcome = {
      result: ["--state", "not-saved", "--line", "no space left"],
    };
    await byId(page, "finish").click();
    await expect(byId(page, "status")).toHaveText(
      "Not saved: no space left. Try again",
    );
    expect(watch.stdout()).toBe("");

    pageServer.outcome = { result: ["--state", "saved", "--keep-open"] };
    await byId(page, "finish").click();
    await expect(byId(page, "status")).toHaveText("Saved.");
    expect(await watched(watch)).toMatchObject({ round: 1, state: "saved" });
    await page.waitForTimeout(4000);
    await expect(tab(page)).toBeVisible();
  });

  test("says when the page never answers, and a late result still counts", async ({
    page,
  }) => {
    await openWindow(page);
    const watch = await startWatch();
    await answerAndFinish(page);
    await expect(byId(page, "status")).toHaveText(
      "Not saved: no answer from the page. Try again",
    );
    await expect(byId(page, "finish")).toBeEnabled();

    const late = runRoughdraft(["result", htmlPath, "--state", "saved"], env);
    expect(await late.exit, late.stderr()).toBe(0);
    await expect(byId(page, "status")).toHaveText("Saved.");
    await expect(tab(page)).toHaveCount(0);
    expect(await watched(watch)).toMatchObject({ state: "saved" });
  });

  test("records a page closed without finishing, and opens the same round again", async ({
    page,
  }) => {
    await openWindow(page);
    const watch = await startWatch();
    await expect(byId(page, "finish")).toBeVisible();
    await page.getByTestId(`tab-window-close-${htmlPath}`).click();
    expect(await watched(watch)).toMatchObject({
      round: 1,
      state: "dismissed",
      line: null,
    });

    await openPage("--now");
    await tab(page).click();
    await expect(byId(page, "finish")).toBeVisible();
    const status = runRoughdraft(["status", htmlPath, "--json"], env);
    expect(await status.exit).toBe(0);
    expect(JSON.parse(status.stdout())).toMatchObject({
      page: { round: 1, state: "open" },
    });
  });

  test("asks for a new window when the page is opened again right after its window closed", async ({
    page,
  }) => {
    const opened = await openPage();
    const { url } = JSON.parse(opened.stdout()) as { url: string };
    // A window that a script opened can close itself, like an app window.
    await page.goto(origin);
    const popup = page.waitForEvent("popup");
    await page.evaluate((target) => void window.open(target), url);
    const only = await popup;
    await expect(byId(only, "finish")).toBeVisible();
    const closed = only.waitForEvent("close");
    await only.getByTestId(`tab-window-close-${htmlPath}`).click();
    await closed;

    const again = await openPage("--now");
    expect(JSON.parse(again.stdout())).toMatchObject({
      url: expect.stringContaining("/tabs?"),
      round: 1,
      state: "open",
    });
  });

  test("shows a finished page without a button, and asks again only in a new round", async ({
    page,
  }) => {
    pageServer.outcome = { result: ["--state", "saved"] };
    await openWindow(page);
    await answerAndFinish(page);
    await expect(tab(page)).toHaveCount(0);

    await openPage("--now");
    await tab(page).click();
    await expect(byId(page, "status")).toHaveText("Saved.");
    await expect(frame(page).getByTestId("own-button")).toBeHidden();
    await expect(byId(page, "finish")).toHaveCount(0);

    await openPage("--now", "--new-round");
    await expect(byId(page, "finish")).toBeVisible();
    await expect(byId(page, "status")).toHaveText("");
  });

  test("no page of another origin can finish a review or forge its result @smoke", async ({
    page,
    context,
  }) => {
    await openWindow(page);
    await expect(byId(page, "finish")).toBeVisible();

    // The page's own origin is another origin too: only its server may report.
    const attacker = await context.newPage();
    await attacker.goto(pageServer.url);
    const statuses = await attacker.evaluate(
      async ({ origin, htmlPath }) => {
        const post = async (route: string, body: unknown, type: string) => {
          try {
            const mode = type === "text/plain" ? "no-cors" : "cors";
            const reply = await fetch(origin + route, {
              method: "POST",
              mode,
              headers: { "Content-Type": type },
              body: JSON.stringify(body),
            });
            return reply.type === "opaque" ? "opaque" : String(reply.status);
          } catch {
            return "blocked";
          }
        };
        const result = { path: htmlPath, state: "saved" };
        const finish = { path: htmlPath, round: 1, type: "finish" };
        return [
          await post("/api/page-round/result", result, "application/json"),
          await post("/api/page-round/result", result, "text/plain"),
          await post("/api/page-round/event", finish, "application/json"),
          await post("/api/page-round/event", finish, "text/plain"),
        ];
      },
      { origin, htmlPath },
    );
    expect(statuses).not.toContain("200");

    // Nor can the framed page, or a frame inside it, by message.
    await frame(page)
      .getByTestId("pick")
      .evaluate(() => {
        const nested = document.createElement("iframe");
        nested.srcdoc = `<script>top.postMessage(
          { type: "roughdraft:page-ready", version: 1, canFinish: true, hint: "forged" }, "*")</script>`;
        document.body.append(nested);
        window.parent.postMessage({ type: "roughdraft:saved" }, "*");
      });
    // An honest message after them shows that they were seen and ignored.
    await frame(page).getByTestId("pick").check();
    await expect(byId(page, "finish")).toBeEnabled();
    await frame(page).getByTestId("pick").uncheck();
    await expect(byId(page, "hint")).toHaveText("1 question left");
    await expect(byId(page, "finish")).toBeDisabled();

    const status = runRoughdraft(["status", htmlPath, "--json"], env);
    await status.exit;
    expect(JSON.parse(status.stdout())).toMatchObject({
      page: { state: "open" },
    });
  });

  test("says that the page's server is gone, and shows the page once it is back", async ({
    page,
  }) => {
    const url = new URL(pageServer.url);
    await pageServer.close();
    const opened = await openWindow(page);
    expect(opened.stderr()).toContain("The page's server does not answer");
    await expect(byId(page, "problem")).toContainText(
      "The page's server does not answer",
    );

    const revived = createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end('<p data-testid="back">Back</p>');
    });
    await new Promise<void>((resolve) =>
      revived.listen(Number(url.port), "127.0.0.1", resolve),
    );
    await byId(page, "retry").click();
    await expect(frame(page).getByTestId("back")).toBeVisible();
    revived.closeAllConnections();
    await new Promise((resolve) => revived.close(resolve));
  });

  test("says that the page's server refuses to be framed", async ({ page }) => {
    await pageServer.close();
    pageServer = await startPageServer({
      answerFile: path.join(dir, "page-answer.json"),
      report: async () => 1,
      headers: { "Content-Security-Policy": "frame-ancestors 'none'" },
    });

    const opened = await openWindow(page);

    expect(opened.stderr()).toContain("does not allow showing the page");
    await expect(byId(page, "problem")).toContainText(
      "does not allow showing the page",
    );
  });
});
