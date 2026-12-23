/** How CriticMarkup markers are found in markdown source text. */

// Scanning for a marker's closing delimiter treats a backslash as covering the
// character after it, which is what makes an escaped delimiter literal. A
// document written before escaping existed can end a marker's text with a bare
// backslash, and that scan reads it as escaping the close. Each marker
// therefore has a legacy form as well, which reads every backslash as ordinary
// text, tried when the escape-aware form does not match. Both forms come from
// one shape so they cannot drift.
//
// What bounds the escape-aware form is that a marker's text cannot contain an
// unescaped opening delimiter: an unescaped opener is another marker starting,
// so the text ended before it. Without that bound the scan ran on to a later
// marker's closing delimiter and the first marker swallowed everything between,
// taking the marker in between with it. The bound never fires on a document
// this format wrote, because every opener in its marker text is escaped.
const markerOpenerAlternatives = String.raw`\{==|\{>>|\{\+\+|\{--|\{~~`;
const markerTextAtom = String.raw`(?:\\[\s\S]|(?!${markerOpenerAlternatives})[^\\])`;
const legacyMarkerTextAtom = String.raw`[\s\S]`;

interface MarkerPattern {
  escaped: RegExp;
  legacy: RegExp;
}

function markerPattern(build: (textAtom: string) => string): MarkerPattern {
  return {
    escaped: new RegExp(build(markerTextAtom)),
    legacy: new RegExp(build(legacyMarkerTextAtom)),
  };
}

export function matchMarker(src: string, pattern: MarkerPattern) {
  return src.match(pattern.escaped) ?? src.match(pattern.legacy);
}

export const criticCommentAnchorPattern = markerPattern(
  (text) => String.raw`^\{==(${text}+?)==\}`,
);
export const criticCommentBlockPattern = markerPattern(
  (text) =>
    String.raw`^\{>>(${text}*?)<<\}(?:(\{@([\s\S]+?)@\})|(\{(?:\s*[A-Za-z][A-Za-z0-9_-]*="(?:\\[\s\S]|[^"\\])*")+\s*\})|(\{#[A-Za-z][A-Za-z0-9_-]*\}))?`,
);
export const criticAdditionPattern = markerPattern(
  (text) => String.raw`^\{\+\+(${text}+?)\+\+\}`,
);
export const criticDeletionPattern = markerPattern(
  (text) => String.raw`^\{--(${text}+?)--\}`,
);
export const criticSubstitutionPattern = markerPattern(
  (text) => String.raw`^\{~~(${text}+?)~>(${text}+?)~~\}`,
);
export const attributeMetadataBlockPattern =
  /^\{(?:\s*[A-Za-z][A-Za-z0-9_-]*="(?:\\[\s\S]|[^"\\])*")+\s*\}/;

const anyMarkerOpener = new RegExp(markerOpenerAlternatives);
const codeSpanPattern = /^(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/;
const blankOrFenceLine =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t])|\d+[.)](?=[ \t])))*[ \t]*(?:`{3,}[^`]*|~{3,}.*)?\r?$/;
const blockStartLine =
  /^(?:[ \t]*(?:[-*+]|\d+[.)]|#{1,6})[ \t]| {0,3}<\/?(?:details|summary)\b)/i;

/**
 * Replaces every CriticMarkup marker with a filler of the same length, line
 * breaks kept, so a scan for HTML tags does not take the words of a comment or
 * a suggestion for tags. Offsets in the result are offsets in `markdown`.
 *
 * Like the lexer, it reads left to right (code spans and escapes keep their
 * text) and never lets a marker run past the block of text it starts in.
 *
 * `"comments"` leaves the text of highlights and suggestions, which is part of
 * the document, and masks only comments and metadata.
 */
export function maskCriticMarkup(
  markdown: string,
  scope: "all" | "comments" = "all",
): string {
  if (!anyMarkerOpener.test(markdown)) return markdown;

  const patterns =
    scope === "all"
      ? [
          criticCommentBlockPattern,
          criticCommentAnchorPattern,
          criticAdditionPattern,
          criticDeletionPattern,
          criticSubstitutionPattern,
        ]
      : [criticCommentBlockPattern];
  let output = "";
  let block = "";
  const flushBlock = () => {
    output += anyMarkerOpener.test(block) ? maskBlock(block, patterns) : block;
    block = "";
  };

  for (const line of markdown.split(/(?<=\n)/)) {
    const text = line.replace(/\n$/, "");
    if (blankOrFenceLine.test(text)) {
      flushBlock();
      output += line;
      continue;
    }
    if (blockStartLine.test(text)) flushBlock();
    block += line;
  }
  flushBlock();

  return output;
}

function maskBlock(text: string, patterns: MarkerPattern[]): string {
  let output = "";
  let offset = 0;

  while (offset < text.length) {
    const rest = text.slice(offset);
    let kept = rest[0] ?? "";

    if (kept === "\\") {
      kept = rest.slice(0, 2);
    } else if (kept === "`") {
      kept = (rest.match(codeSpanPattern) ?? rest.match(/^`+/))?.[0] ?? kept;
    } else if (kept === "{") {
      const marker =
        rest.match(attributeMetadataBlockPattern)?.[0] ??
        patterns
          .map((pattern) => matchMarker(rest, pattern)?.[0])
          .find((match) => match !== undefined);
      if (marker) {
        output += marker.replace(/[^\r\n]/g, "x");
        offset += marker.length;
        continue;
      }
    } else {
      kept = rest.match(/^[^\\`{]+/)?.[0] ?? kept;
    }

    output += kept;
    offset += kept.length;
  }

  return output;
}
