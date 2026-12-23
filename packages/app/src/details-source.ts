import { maskCriticMarkup } from "./critic-markup/markers";

/**
 * A `<details>` block split into the parts rich text edits (the summary's
 * text and the body's markdown) and the HTML around them, which is written
 * back exactly as it was. The parts joined in order are the original text.
 */
export interface DetailsSource {
  /** From `<details` up to the summary's text. */
  head: string;
  summary: string;
  /** From the end of the summary's text to the end of the `</summary>` line. */
  middle: string;
  /** The body's markdown, with the blank lines around it. */
  body: string;
  /** The `</details>` line. */
  tail: string;
  /** Whether the opening tag carries the `open` attribute. */
  open: boolean;
  /** Formatting tags the summary uses, so an edit writes them back as tags. */
  summaryTags: string[];
}

const headPattern =
  /^<details((?:\s[^<>]*)?)>\s*<summary(?:\s[^<>]*)?>[ \t]*(?:\n[ \t]*)?/i;
const summaryClosePattern = /\s*<\/summary\s*>[ \t]*\n/i;
const closingLinePattern = /(?:^|\n)( {0,3}<\/details\s*>[ \t]*)$/i;
const plainFormattingTagPattern = /<\/?(b|strong|i|em|code)>/gi;

/**
 * Splits a `<details>` block, or returns null for a shape rich text could not
 * write back safely, which stays a read-only raw block: no summary, a body
 * with no blank line before it (HTML, not markdown, by CommonMark), HTML other
 * than plain formatting tags in the summary, an indented block (it may belong
 * to a list), text beside `</details>`, or CRLF line endings.
 */
export function parseDetailsSource(source: string): DetailsSource | null {
  if (source.includes("\r")) return null;

  const block = source.replace(/\n$/, "");
  const opening = block.match(headPattern);
  if (!opening) return null;
  const head = opening[0];
  const rest = block.slice(head.length);

  // Tags in the words of a comment are not tags.
  const readable = maskCriticMarkup(block, "comments").slice(head.length);
  const close = readable.match(summaryClosePattern);
  if (close?.index === undefined) return null;
  const summary = rest.slice(0, close.index);
  const summaryHtml = readable.slice(0, close.index);
  if (/\n[ \t]*\n/.test(summary)) return null;
  const summaryTags = [
    ...new Set(
      [...summaryHtml.matchAll(plainFormattingTagPattern)].map((match) =>
        (match[1] ?? "").toLowerCase(),
      ),
    ),
  ];
  if (/<[a-z/!?]/i.test(summaryHtml.replace(plainFormattingTagPattern, ""))) {
    return null;
  }

  const afterSummary = rest.slice(close.index + close[0].length);
  const closing = afterSummary.match(closingLinePattern);
  if (closing?.index === undefined) return null;
  const tail = closing[1] ?? "";
  const body = afterSummary.slice(0, afterSummary.length - tail.length);
  if (!/^[ \t]*\n/.test(body)) return null;

  return {
    head,
    summary,
    middle: close[0],
    body,
    tail,
    open: /\sopen(?:[\s=/]|$)/i.test(
      (opening[1] ?? "").replace(/"[^"]*"|'[^']*'/g, '""'),
    ),
    summaryTags,
  };
}
