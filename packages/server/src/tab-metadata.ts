/**
 * What the tab window's document list shows about each open document: its
 * first H1 and whether something marks it as blocking.
 */
import fs from "node:fs";
import path from "node:path";
import { tabDocumentKind } from "./tab-pages.js";

export interface TabDocumentMetadata {
  path: string;
  /** The server an HTML page is framed from; absent when Roughdraft serves it. */
  backend?: string;
  /** The round of an HTML page with a server of its own. */
  round?: number;
  /** The first H1 (an HTML page's `<title>`), or null when the file has none or cannot be read. */
  title: string | null;
  /** Front matter or the review batch gives it severity blocking. */
  blocking: boolean;
}

export const MAX_METADATA_PATHS = 500;
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

function stripInlineMarkup(text: string) {
  return (
    text
      // CriticMarkup: comments and deletions go, the new side of a change stays.
      .replace(/\{>>[\s\S]*?<<\}/g, "")
      .replace(/\{--[\s\S]*?--\}/g, "")
      .replace(/\{~~[\s\S]*?~>([\s\S]*?)~~\}/g, "$1")
      .replace(/\{\+\+([\s\S]*?)\+\+\}/g, "$1")
      .replace(/\{==([\s\S]*?)==\}/g, "$1")
      .replace(/\{#[\w-]+\}/g, "")
      .replace(/<!--[\s\S]*?-->/g, "")
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(\*\*|__|~~)(.+?)\1/g, "$2")
      .replace(/(^|\W)([*_])(\S(?:.*?\S)?)\2(?=\W|$)/g, "$1$3")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** The first H1 (`# x`, or `x` underlined with `=`) outside code and comments. */
export function extractDocumentTitle(markdown: string): string | null {
  const lines = markdown
    .replace(/^﻿/, "")
    .replace(FRONT_MATTER, "")
    .split(/\r?\n/);
  let fence: string | null = null;
  let inComment = false;
  let previous = "";

  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = null;
      continue;
    }
    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    if (marker) {
      fence = marker;
      previous = "";
      continue;
    }
    if (line.lastIndexOf("<!--") > line.lastIndexOf("-->")) {
      inComment = true;
      previous = "";
      continue;
    }

    const atx = /^ {0,3}#[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)?.[1];
    const setext = /^ {0,3}=+[ \t]*$/.test(line) ? previous : "";
    const title = stripInlineMarkup(atx ?? setext);
    if (title) return title;
    previous = /^ {0,3}(?![#>\-*+|=]|\d+[.)])\S/.test(line) ? line : "";
  }
  return null;
}

const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
};

export function extractHtmlTitle(html: string): string | null {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i
    .exec(html)?.[1]
    ?.replace(/&(amp|lt|gt|quot|#39);/g, (_, name) => HTML_ENTITIES[name] ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return title || null;
}

export function hasBlockingFrontMatter(markdown: string) {
  const frontMatter = FRONT_MATTER.exec(markdown.replace(/^﻿/, ""))?.[1];
  return /^severity:[ \t]*["']?blocking["']?[ \t]*$/im.test(frontMatter ?? "");
}

/**
 * The documents `review-batch` still has waiting with severity blocking. A
 * missing or unreadable ledger marks nothing.
 */
export function readBlockingLedgerPaths(ledgerPath: string): Set<string> {
  try {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
      entries?: unknown;
    };
    const entries = Array.isArray(ledger.entries) ? ledger.entries : [];
    return new Set(
      entries.flatMap((candidate) => {
        const entry = candidate as {
          path?: unknown;
          severity?: unknown;
          state?: unknown;
        } | null;
        return typeof entry?.path === "string" &&
          entry.severity === "blocking" &&
          (entry.state === "queued" || entry.state === "released")
          ? [path.resolve(entry.path)]
          : [];
      }),
    );
  } catch {
    return new Set();
  }
}

export function describeTabDocuments(
  paths: string[],
  ledgerPath: string,
  backendFor: (documentPath: string) => string | null = () => null,
  roundFor: (documentPath: string) => number | null = () => null,
): TabDocumentMetadata[] {
  const blockingPaths = readBlockingLedgerPaths(ledgerPath);
  return paths.map((documentPath) => {
    const blocking = blockingPaths.has(path.resolve(documentPath));
    const kind = tabDocumentKind(documentPath) ?? "markdown";
    const backend = kind === "html" ? backendFor(documentPath) : null;
    const round = backend ? roundFor(documentPath) : null;
    const described = {
      path: documentPath,
      ...(backend ? { backend } : {}),
      ...(round === null ? {} : { round }),
    };
    try {
      if (!path.isAbsolute(documentPath) || !tabDocumentKind(documentPath)) {
        return { ...described, title: null, blocking };
      }
      const stats = fs.statSync(documentPath);
      if (!stats.isFile() || stats.size > MAX_DOCUMENT_BYTES) {
        return { ...described, title: null, blocking };
      }
      const content = fs.readFileSync(documentPath, "utf8");
      return kind === "html"
        ? { ...described, title: extractHtmlTitle(content), blocking }
        : {
            ...described,
            title: extractDocumentTitle(content),
            blocking: blocking || hasBlockingFrontMatter(content),
          };
    } catch {
      return { ...described, title: null, blocking };
    }
  });
}
