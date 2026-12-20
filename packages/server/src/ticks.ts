import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Where the server keeps its state unless it is told otherwise. */
export function defaultStateDir(homeDir: string = os.homedir()): string {
  return path.join(homeDir, ".roughdraft", "state");
}

/** One box the reviewer ticked in the browser. Markdown itself keeps no author or time for a tick. */
export interface RecordedTick {
  path: string;
  itemText: string;
  /** ISO time of the browser save that ticked the box. */
  at: string;
  by: "user";
}

export interface TaskItem {
  /** 1-based line of the item's first line. */
  line: number;
  /** Last line that belongs to the item: its own line plus the lines nested under it. */
  endLine: number;
  checked: boolean;
  /** The first line's text after the box. */
  text: string;
}

const TASK_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+\[( |x|X)\]\s+(.*?)\s*$/;
const FENCE = /^\s*(```|~~~)/;

/**
 * The item's text without review markup, so an agent's comment added on the
 * item's line does not change which item it is: `{>>…<<}` comments, `{#id}` and
 * `{id=…}` attribute blocks, and `{==…==}` highlights (kept as their text).
 */
function plainItemText(text: string): string {
  return text
    .replace(/\{>>[\s\S]*?<<\}/g, "")
    .replace(/\{#[^}]*\}/g, "")
    .replace(/\{id=[^}]*\}/g, "")
    .replace(/\{==([\s\S]*?)==\}/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** Every task-list item (`- [ ]` or `- [x]`) outside code fences, with the lines nested under it. */
export function parseTaskItems(markdown: string): TaskItem[] {
  const lines = markdown.split(/\r?\n/);
  const items: TaskItem[] = [];
  let fence: string | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const fenceMatch = FENCE.exec(line);
    if (fenceMatch) {
      fence = fence === null ? (fenceMatch[1] ?? null) : null;
      continue;
    }
    if (fence !== null) continue;
    const match = TASK_ITEM.exec(line);
    if (!match) continue;
    const indent = (match[1] ?? "").length;
    let endLine = index + 1;
    for (let next = index + 1; next < lines.length; next += 1) {
      const nextLine = lines[next] ?? "";
      if (nextLine.trim() === "") continue;
      if (indentOf(nextLine) <= indent) break;
      endLine = next + 1;
    }
    items.push({
      line: index + 1,
      endLine,
      checked: (match[2] ?? " ") !== " ",
      text: plainItemText(match[3] ?? ""),
    });
  }
  return items;
}

/**
 * The items whose box went from unchecked to checked between two versions of a
 * document, by item text. An item that was already checked, or that is new and
 * arrives checked, is not a tick.
 */
export function detectNewTicks(previous: string, next: string): string[] {
  const count = (items: TaskItem[], checked: boolean) => {
    const counts = new Map<string, number>();
    for (const item of items) {
      if (item.checked !== checked) continue;
      counts.set(item.text, (counts.get(item.text) ?? 0) + 1);
    }
    return counts;
  };
  const before = parseTaskItems(previous);
  const after = parseTaskItems(next);
  const uncheckedBefore = count(before, false);
  const checkedBefore = count(before, true);
  const ticked: string[] = [];
  for (const [text, checkedNow] of count(after, true)) {
    const gained = checkedNow - (checkedBefore.get(text) ?? 0);
    const flippable = uncheckedBefore.get(text) ?? 0;
    for (let index = 0; index < Math.min(gained, flippable); index += 1) {
      ticked.push(text);
    }
  }
  return ticked;
}

/**
 * The ticks the reviewer made in the browser, one small file per document
 * under `<state dir>/ticks`. The server writes it when the browser saves; the
 * `unanswered` command reads it straight from disk.
 */
export class TickStore {
  constructor(private readonly dir: string) {}

  static forStateDir(stateDir: string): TickStore {
    return new TickStore(path.join(stateDir, "ticks"));
  }

  read(documentPath: string): RecordedTick[] {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.fileFor(documentPath), "utf-8"),
      ) as { ticks?: unknown };
      if (!Array.isArray(parsed.ticks)) return [];
      return parsed.ticks.filter(
        (tick): tick is RecordedTick =>
          typeof tick === "object" &&
          tick !== null &&
          typeof (tick as RecordedTick).itemText === "string" &&
          typeof (tick as RecordedTick).at === "string",
      );
    } catch {
      return [];
    }
  }

  /** Appends one tick per box a save flipped on; a box ticked again replaces its older entry. */
  recordFromSave(
    documentPath: string,
    previous: string,
    next: string,
    at: string = new Date().toISOString(),
  ): RecordedTick[] {
    const texts = detectNewTicks(previous, next);
    if (texts.length === 0) return [];
    const resolved = path.resolve(documentPath);
    const fresh: RecordedTick[] = [...new Set(texts)].map((itemText) => ({
      path: resolved,
      itemText,
      at,
      by: "user",
    }));
    const replaced = new Set(fresh.map((tick) => tick.itemText));
    const kept = this.read(documentPath).filter(
      (tick) => !replaced.has(tick.itemText),
    );
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(
      this.fileFor(documentPath),
      `${JSON.stringify({ path: resolved, ticks: [...kept, ...fresh] }, null, 2)}\n`,
    );
    return fresh;
  }

  private fileFor(documentPath: string): string {
    // By the real path, so a symlinked and a direct open share the record.
    let resolved = path.resolve(documentPath);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {}
    const hash = crypto.createHash("sha256").update(resolved).digest("hex");
    return path.join(this.dir, `${hash.slice(0, 32)}.json`);
  }
}
