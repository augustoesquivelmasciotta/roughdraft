/**
 * Who may call Roughdraft's API.
 *
 * The server has no token on this machine, so any web page the user visits can
 * send it requests: the browser hides the answers but still delivers a plain
 * POST. A browser names the page that asks (`Origin`, `Sec-Fetch-Site`, which
 * page scripts cannot change), so requests from any page but Roughdraft's own
 * are refused. The CLI and the MCP server are not browsers and send neither.
 */
import { isIP } from "node:net";
import path from "node:path";
import type { NextFunction, Request, Response } from "express";
import { isLoopbackHost } from "./network.js";

/** Reads with no effect: a sandboxed page may load or reload these. */
const READ_ONLY_CONTENT = new Set(["/api/files", "/api/tab-page"]);

function hostNameOf(host: string): string | null {
  try {
    return new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return null;
  }
}

/**
 * A name of the attacker's own domain can point at 127.0.0.1 (DNS rebinding):
 * its page then looks same-origin. An address or `localhost` cannot be
 * pointed anywhere else.
 */
function isUnspoofableHost(host: string): boolean {
  const name = hostNameOf(host);
  return (
    name !== null &&
    (isLoopbackHost(name) || name.endsWith(".localhost") || isIP(name) !== 0)
  );
}

function isFromAnotherOrigin(req: Request): boolean {
  const site = req.get("sec-fetch-site");
  if (site) return site !== "same-origin" && site !== "none";
  // Plain http on a network address carries no Sec-Fetch-Site.
  const origin = req.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.get("host");
  } catch {
    return true;
  }
}

/** True when a browser sent it, Roughdraft's own page included. */
export function isBrowserRequest(req: Request): boolean {
  return Boolean(req.get("origin") || req.get("sec-fetch-site"));
}

export function refuseForeignPages(options: {
  /** A server with a token is meant to be reached by other names. */
  anyHostName: boolean;
}) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!options.anyHostName && !isUnspoofableHost(req.get("host") ?? "")) {
      res.status(403).json({
        error:
          "Roughdraft only answers to localhost or an IP address. Set ROUGHDRAFT_TOKEN to serve it under another name.",
      });
      return;
    }
    const readsContent =
      (req.method === "GET" || req.method === "HEAD") &&
      READ_ONLY_CONTENT.has(req.baseUrl + req.path);
    if (!readsContent && isFromAnotherOrigin(req)) {
      res
        .status(403)
        .json({ error: "Requests from other web pages are refused." });
      return;
    }
    next();
  };
}

/** The browser's PDF viewer does not run in a sandbox, and runs no page script. */
export function runsInSandbox(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() !== ".pdf";
}
