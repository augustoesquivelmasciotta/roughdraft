import { describe, expect, it } from "vitest";
import {
  checkLinkFrame,
  frameVerdictFromHeaders,
  isFramableUrl,
} from "./link-frame";

const ours = "http://localhost:7373";

function verdict(
  headers: Record<string, string>,
  origin: string | null = ours,
) {
  return frameVerdictFromHeaders(new Headers(headers), origin);
}

describe("frameVerdictFromHeaders", () => {
  it("allows a page with no framing headers", () => {
    expect(verdict({})).toEqual({ embeddable: true });
  });

  it("blocks X-Frame-Options DENY and SAMEORIGIN", () => {
    expect(verdict({ "x-frame-options": "DENY" })).toEqual({
      embeddable: false,
      reason: "x-frame-options",
    });
    expect(verdict({ "x-frame-options": "sameorigin" })).toMatchObject({
      embeddable: false,
    });
  });

  it("blocks Notion-style frame-ancestors that list only their own domains", () => {
    expect(
      verdict({
        "x-frame-options": "SAMEORIGIN",
        "content-security-policy":
          "default-src 'self'; frame-ancestors 'self' https://*.notion.so https://notion.so",
      }),
    ).toEqual({ embeddable: false, reason: "frame-ancestors" });
  });

  it("lets frame-ancestors win over X-Frame-Options", () => {
    expect(
      verdict({
        "x-frame-options": "DENY",
        "content-security-policy": "frame-ancestors *",
      }),
    ).toEqual({ embeddable: true });
    expect(
      verdict({
        "content-security-policy": "frame-ancestors http://localhost:7373",
      }),
    ).toEqual({ embeddable: true });
    expect(
      verdict({
        "content-security-policy": "frame-ancestors http://localhost:9999",
      }),
    ).toMatchObject({ embeddable: false });
    expect(
      verdict({ "content-security-policy": "frame-ancestors 'none'" }),
    ).toMatchObject({ embeddable: false });
    expect(
      verdict({ "content-security-policy": "frame-ancestors http:" }),
    ).toEqual({ embeddable: true });
  });

  it("ignores a CSP without frame-ancestors", () => {
    expect(
      verdict({ "content-security-policy": "default-src 'self'; img-src *" }),
    ).toEqual({ embeddable: true });
  });
});

describe("isFramableUrl", () => {
  it("accepts only http and https", () => {
    expect(isFramableUrl("https://example.com")).toBe(true);
    expect(isFramableUrl("http://127.0.0.1:3000/a")).toBe(true);
    expect(isFramableUrl("file:///etc/passwd")).toBe(false);
    expect(isFramableUrl("javascript:alert(1)")).toBe(false);
    expect(isFramableUrl("not a url")).toBe(false);
  });
});

describe("checkLinkFrame", () => {
  it("tries the frame when the page cannot be reached", async () => {
    const failing = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    await expect(
      checkLinkFrame("https://x.test", ours, failing),
    ).resolves.toEqual({
      embeddable: true,
      checked: false,
    });
  });

  it("reads the headers of the final response", async () => {
    const blocked = (async () =>
      new Response("<p>hi</p>", {
        headers: { "x-frame-options": "DENY" },
      })) as unknown as typeof fetch;
    await expect(
      checkLinkFrame("https://x.test", ours, blocked),
    ).resolves.toEqual({
      embeddable: false,
      reason: "x-frame-options",
      checked: true,
    });
  });
});
