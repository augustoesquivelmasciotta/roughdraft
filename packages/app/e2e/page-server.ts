import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A page server like the real ones: loopback, its own token, stores the answer
 * itself and then reports through `roughdraft result`. The page speaks the
 * host protocol and keeps its own button when no host answers.
 */
const PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Pick one</title>
<h1>Pick one</h1>
<label><input type="checkbox" id="pick" data-testid="pick"> Option A</label>
<a href="/other" target="_blank" data-testid="popup">Details</a>
<button id="own" data-testid="own-button">Guardar</button>
<script>
  const token = new URLSearchParams(location.search).get("t");
  const pick = document.getElementById("pick");
  localStorage.setItem("opened", "yes");
  pick.dataset.storage = localStorage.getItem("opened");
  let hosted = false;
  const send = (message) => {
    if (window.parent !== window) window.parent.postMessage(message, "*");
  };
  const ready = () => send({
    type: "roughdraft:page-ready", version: 1, canFinish: pick.checked,
    ...(pick.checked ? {} : { hint: "1 question left" }),
  });
  pick.onchange = ready;
  window.addEventListener("message", async (event) => {
    if (event.source !== window.parent) return;
    if (event.data.type === "roughdraft:host-ready") {
      hosted = true;
      document.getElementById("own").hidden = true;
    }
    if (event.data.type === "roughdraft:finish") {
      send({ type: "roughdraft:working" });
      const reply = await fetch("/answer?t=" + token, {
        method: "POST", body: JSON.stringify({ pick: pick.checked }),
      });
      if (reply.ok) send({ type: "roughdraft:working" });
      else send({ type: "roughdraft:finish-failed", reason: await reply.text() });
    }
  });
  ready();
</script>`;

/** What the server does with an answer; "silent" stores it and says nothing. */
export type PageServerOutcome =
  | { result: string[] }
  | { refuse: string }
  | "silent";

export interface PageServer {
  url: string;
  origin: string;
  answers: string[];
  outcome: PageServerOutcome;
  /** The exit code of every `roughdraft result` it ran. */
  reports: Promise<number | null>[];
  close: () => Promise<void>;
}

export async function startPageServer(options: {
  answerFile: string;
  report: (args: string[]) => Promise<number | null>;
  headers?: Record<string, string>;
}): Promise<PageServer> {
  const token = "page-token";
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "POST") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        ...options.headers,
      });
      res.end(PAGE);
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (url.searchParams.get("t") !== token) {
        res.writeHead(403).end();
        return;
      }
      const { outcome } = page;
      if (outcome !== "silent" && "refuse" in outcome) {
        res.writeHead(500).end(outcome.refuse);
        return;
      }
      page.answers.push(body);
      fs.writeFileSync(options.answerFile, body);
      res.writeHead(200).end("{}");
      if (outcome !== "silent") {
        page.reports.push(options.report(outcome.result));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page: PageServer = {
    url: `${origin}/?t=${token}`,
    origin,
    answers: [],
    outcome: "silent",
    reports: [],
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  return page;
}

export interface CliRun {
  exit: Promise<number | null>;
  stdout: () => string;
  stderr: () => string;
  child: ChildProcess;
}

/** The checkout's own CLI, as a page server or an agent runs it. */
export function runRoughdraft(
  args: string[],
  env: Record<string, string>,
): CliRun {
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      new URL("./run-cli.ts", import.meta.url).pathname,
      ...args,
    ],
    { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  return {
    exit: new Promise((resolve) => child.on("close", resolve)),
    stdout: () => stdout,
    stderr: () => stderr,
    child,
  };
}
