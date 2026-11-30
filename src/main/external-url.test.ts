import { describe, expect, it } from "vitest";
import { parseSafeExternalUrl } from "./external-url";

describe("parseSafeExternalUrl", () => {
  it("allows http, https, and mailto URLs", () => {
    expect(parseSafeExternalUrl("https://example.com/docs?q=1#intro")).toBe(
      "https://example.com/docs?q=1#intro",
    );
    expect(parseSafeExternalUrl("  http://localhost:3000/page  ")).toBe(
      "http://localhost:3000/page",
    );
    expect(parseSafeExternalUrl("mailto:team@example.com")).toBe("mailto:team@example.com");
  });

  it("rejects unsafe protocols and invalid URLs", () => {
    expect(parseSafeExternalUrl("")).toBeNull();
    expect(parseSafeExternalUrl("   ")).toBeNull();
    expect(parseSafeExternalUrl("not a url")).toBeNull();
    expect(parseSafeExternalUrl("./relative.md")).toBeNull();
    expect(parseSafeExternalUrl("file:///etc/passwd")).toBeNull();
    expect(parseSafeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(parseSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
  });
});
