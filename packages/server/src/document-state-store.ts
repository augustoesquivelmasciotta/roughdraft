import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * One small JSON record per document, kept in memory and as a copy under the
 * server's state dir, so a server restart keeps it. A record that cannot be
 * written still works until the restart.
 */
export class DocumentStateStore<T extends object> {
  private records = new Map<string, T>();

  constructor(
    private readonly dir: string,
    /** The record in a parsed file, or null when it is not one. */
    private readonly parse: (value: Record<string, unknown>) => T | null,
  ) {}

  get(documentPath: string): T | null {
    const key = normalize(documentPath);
    const cached = this.records.get(key);
    if (cached) return cached;

    try {
      const value = JSON.parse(fs.readFileSync(this.fileFor(key), "utf-8"));
      const record = value ? this.parse(value) : null;
      if (record) this.records.set(key, record);
      return record;
    } catch {
      // No copy, or an unreadable one: the caller starts afresh.
      return null;
    }
  }

  set(documentPath: string, record: T): T {
    const key = normalize(documentPath);
    this.records.set(key, record);

    const target = this.fileFor(key);
    const temp = `${target}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify({ documentPath: key, ...record }));
      fs.renameSync(temp, target);
    } catch {
      // The in-memory record still works; only restart survival is lost.
      fs.rmSync(temp, { force: true });
    }
    return record;
  }

  private fileFor(key: string): string {
    const hash = crypto.createHash("sha256").update(key).digest("hex");
    return path.join(this.dir, `${hash.slice(0, 32)}.json`);
  }
}

function normalize(documentPath: string): string {
  return path.resolve(documentPath).normalize("NFC");
}
