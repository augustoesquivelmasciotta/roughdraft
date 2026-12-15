import fs from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";
import { callTool } from "./mcp";

describe("document mode", () => {
  let tempDir: string;
  let documentPath: string;
  let server: Server;
  let url: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roughdraft-mode-"));
    documentPath = path.join(tempDir, "draft.md");
    fs.writeFileSync(documentPath, "# Draft\n");
    const { app } = createApp({ homeDir: tempDir });
    server = app.listen(0);
    await new Promise((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    url = `http://localhost:${port}`;
    const stateFile = path.join(tempDir, "server.json");
    fs.writeFileSync(stateFile, JSON.stringify({ url, port }));
    env = { ROUGHDRAFT_STATE_FILE: stateFile };
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const route = () =>
    `${url}/api/document-mode?${new URLSearchParams({
      projectPath: tempDir,
      path: "draft.md",
    })}`;

  const put = (mode: unknown) =>
    fetch(route(), {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode }),
    });

  it("has no mode until one is set, then keeps it", async () => {
    expect(await (await fetch(route())).json()).toEqual({ mode: null });

    expect((await put("viewing")).status).toBe(200);

    expect(await (await fetch(route())).json()).toEqual({ mode: "viewing" });
    expect(fs.readFileSync(documentPath, "utf8")).toBe("# Draft\n");
  });

  it("refuses an unknown mode", async () => {
    expect((await put("reading")).status).toBe(400);
  });

  it("is read and set by the MCP tool", async () => {
    const call = (args: Record<string, unknown>) =>
      callTool(
        "roughdraft_document_mode",
        { documentPath, ...args },
        env,
        fetch,
      );

    expect(await call({ mode: "editing" })).toMatchObject({ mode: "editing" });
    expect(await call({})).toEqual({ documentPath, mode: "editing" });
    expect(await (await fetch(route())).json()).toEqual({ mode: "editing" });
    await expect(call({ mode: "reading" })).rejects.toThrow(/mode must be/);
  });
});
