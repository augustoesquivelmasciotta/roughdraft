import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/*
 * `roughdraft unanswered <dirs> --json` piped into another process was cut at
 * about 64 KB: the bin called process.exit() before a piped stdout drained.
 * This runs the real CLI entry (bin/run.mjs around runCli) in a child process
 * whose stdout is a pipe, and checks that output well past 200 KB arrives whole.
 */

const serverDir = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const runModule = pathToFileURL(path.join(serverDir, "bin", "run.mjs")).href;
const cliModule = pathToFileURL(path.join(serverDir, "src", "cli.ts")).href;

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-pipe-"));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeDocsWithManyComments(dir: string, docs: number, perDoc: number) {
  for (let d = 0; d < docs; d += 1) {
    const body: string[] = [];
    const meta = ["comments:"];
    for (let i = 0; i < perDoc; i += 1) {
      body.push(
        `Paragraph ${i} {==claim ${i}==}{>>Why point ${i}? ${"x".repeat(80)}<<}{#c${i}}`,
      );
      meta.push(
        `  c${i}:`,
        "    by: user",
        '    at: "2026-12-20T11:30:00.000Z"',
      );
    }
    fs.writeFileSync(
      path.join(dir, `doc${d}.md`),
      `${body.join("\n\n")}\n\n---\n${meta.join("\n")}\n`,
    );
  }
}

function runCliThroughPipe(
  args: string[],
): Promise<{ code: number | null; stdout: string }> {
  const entry = path.join(tempDir, "entry.mjs");
  fs.writeFileSync(
    entry,
    [
      `import { runCli } from ${JSON.stringify(cliModule)};`,
      `import { runAndExit } from ${JSON.stringify(runModule)};`,
      "await runAndExit(runCli);",
    ].join("\n"),
  );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", entry, ...args], {
      cwd: serverDir,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({ code, stdout: Buffer.concat(chunks).toString("utf8") }),
    );
  });
}

describe("CLI stdout through a pipe", () => {
  it("delivers unanswered --json output over 200 KB whole before exiting", async () => {
    const docsDir = path.join(tempDir, "docs");
    fs.mkdirSync(docsDir);
    writeDocsWithManyComments(docsDir, 10, 100);

    const { code, stdout } = await runCliThroughPipe([
      "unanswered",
      docsDir,
      "--json",
      "--state-dir",
      path.join(tempDir, "state"),
    ]);

    expect(code).toBe(0);
    expect(stdout.length).toBeGreaterThan(200 * 1024);
    const parsed = JSON.parse(stdout) as unknown[];
    expect(parsed).toHaveLength(1000);
  }, 60_000);
});
