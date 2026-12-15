import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const DOCUMENT_MODES = ["editing", "suggesting", "viewing"] as const;
type DocumentMode = (typeof DOCUMENT_MODES)[number];

export function isDocumentMode(value: unknown): value is DocumentMode {
  return DOCUMENT_MODES.includes(value as DocumentMode);
}

/**
 * The editing mode each document was last left in, so a reload opens it the
 * same way. One small file per document under the server's state dir.
 */
export class DocumentModeStore {
  constructor(private readonly dir: string) {}

  /** Null when no mode was ever picked for the document. */
  get(documentPath: string): DocumentMode | null {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.fileFor(documentPath), "utf-8"),
      ) as { mode?: unknown };
      return isDocumentMode(parsed.mode) ? parsed.mode : null;
    } catch {
      return null;
    }
  }

  set(documentPath: string, mode: DocumentMode): void {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(
      this.fileFor(documentPath),
      `${JSON.stringify({ documentPath: path.resolve(documentPath), mode })}\n`,
    );
  }

  private fileFor(documentPath: string): string {
    // By the real path, so a symlinked and a direct open share the setting.
    let resolved = path.resolve(documentPath);
    try {
      resolved = fs.realpathSync(resolved);
    } catch {}
    const hash = crypto.createHash("sha256").update(resolved).digest("hex");
    return path.join(this.dir, `${hash.slice(0, 32)}.json`);
  }
}
