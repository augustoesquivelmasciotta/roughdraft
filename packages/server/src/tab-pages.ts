/**
 * HTML pages shown as review tabs.
 *
 * Roughdraft has no comment layer for them: the tab only frames the page. A
 * page that has its own local server (buttons that call `/api/...`) is framed
 * straight from that server, so its requests are the same as when it is opened
 * directly. A page with none is served by Roughdraft in a sandbox with no
 * network access, so nothing in it can reach Roughdraft's own API.
 */
import fs from "node:fs";
import path from "node:path";
import { isLoopbackHost } from "./network.js";

export type TabDocumentKind = "markdown" | "html";

export const TAB_PAGES_FILE = "tab-pages.json";

/** Sent with a page Roughdraft serves itself. */
export const STATIC_TAB_PAGE_CSP = [
  "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads",
  "connect-src 'none'",
  "form-action 'none'",
].join("; ");

export function tabDocumentKind(documentPath: string): TabDocumentKind | null {
  const extension = path.extname(documentPath).toLowerCase();
  if (extension === ".md") return "markdown";
  return extension === ".html" ? "html" : null;
}

/**
 * A page's own server: plain http on this machine, and never Roughdraft's port
 * (the frame keeps the backend's origin, so it must not be Roughdraft's).
 */
export function parseTabBackendUrl(
  value: string,
  roughdraftPort: number,
): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (url.protocol !== "http:" || !isLoopbackHost(host)) return null;
  if (url.username || url.password) return null;
  if (Number(url.port || 80) === roughdraftPort) return null;
  return url.toString();
}

function storeKey(documentPath: string) {
  return path.resolve(documentPath).normalize("NFC");
}

/**
 * Which server each HTML tab loads from. Kept on disk so a queued tab, a
 * reloaded window and a restarted Roughdraft still find it. The URL carries
 * the page's token, so the file is private to the user.
 */
export class TabPageStore {
  private readonly file: string;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, TAB_PAGES_FILE);
  }

  backendFor(documentPath: string): string | null {
    return this.read()[storeKey(documentPath)] ?? null;
  }

  setBackend(documentPath: string, backend: string): void {
    const entries = Object.entries(this.read()).filter(([key]) =>
      fs.existsSync(key),
    );
    const next = {
      ...Object.fromEntries(entries),
      [storeKey(documentPath)]: backend,
    };
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify(next, null, 2)}\n`, {
      mode: 0o600,
    });
    fs.renameSync(temp, this.file);
  }

  private read(): Record<string, string> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Object.fromEntries(
        Object.entries(parsed ?? {}).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      );
    } catch {
      return {};
    }
  }
}
