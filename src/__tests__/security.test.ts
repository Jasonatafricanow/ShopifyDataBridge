import { describe, expect, it } from "vitest";

import {
  escapeCsvFormula,
  isAllowedShopifyImageUrl,
  isValidMigrationId,
  sanitizeCsvList,
  sanitizeEmail,
  sanitizeHtml,
} from "@/lib/security";

describe("migration input security", () => {
  describe("CSV formula neutralization", () => {
    it("neutralizes spreadsheet formulas including leading newline and whitespace prefixes", () => {
      expect(escapeCsvFormula('=HYPERLINK("https://evil.test")')).toMatch(/^'/);
      expect(escapeCsvFormula("+1+1")).toBe("'+1+1");
      expect(escapeCsvFormula("-2+3")).toBe("'-2+3");
      expect(escapeCsvFormula("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
      expect(escapeCsvFormula("\t=1+1")).toMatch(/^'/);
      expect(escapeCsvFormula("\r=1+1")).toMatch(/^'/);
      expect(escapeCsvFormula("\n=1+1")).toMatch(/^'/);
      expect(escapeCsvFormula("\nnormal")).toMatch(/^'/);
      expect(escapeCsvFormula("   =CMD|' /C calc'!A0")).toMatch(/^'/);
      expect(escapeCsvFormula(" \t +1+1")).toMatch(/^'/);
      expect(escapeCsvFormula(" \n -1+1")).toMatch(/^'/);
      expect(escapeCsvFormula(" @SUM(1,2)")).toMatch(/^'/);
      expect(escapeCsvFormula("\u0000=1+1")).toBe("'=1+1");
      expect(escapeCsvFormula("normal text")).toBe("normal text");
    });

    it("neutralizes formulas in comma-separated lists per item after split and trim", () => {
      expect(
        sanitizeCsvList("safe, =CMD|' /C calc'!A0,  +1+1, \n-2+3, @SUM(A1)"),
      ).toEqual([
        "safe",
        "'=CMD|' /C calc'!A0",
        "'+1+1",
        "'-2+3",
        "'@SUM(A1)",
      ]);
    });

    it("neutralizes formula prefixes in sanitizeEmail while preserving normal emails", () => {
      expect(sanitizeEmail("  Alice@Example.COM ")).toBe("alice@example.com");
      expect(sanitizeEmail("=cmd()@evil.test")).toBe("'=cmd()@evil.test");
      expect(sanitizeEmail("+1+1@evil.test")).toBe("'+1+1@evil.test");
      expect(sanitizeEmail("-1@evil.test")).toBe("'-1@evil.test");
      expect(sanitizeEmail("@sum(a1)@evil.test")).toBe("'@sum(a1)@evil.test");
      expect(sanitizeEmail(" \n=evil@evil.test")).toBe("'=evil@evil.test");
    });
  });

  describe("allowlist HTML sanitizer (P1-41)", () => {
    it("removes executable HTML and event handlers while preserving safe formatting", () => {
      const clean = sanitizeHtml(
        '<script>alert(1)</script><p onclick="alert(2)">ok</p>',
      );
      expect(clean).not.toContain("script");
      expect(clean).not.toContain("onclick");
      expect(clean).toContain("<p>ok</p>");

      const rich = sanitizeHtml(
        '<h2>Specs</h2><ul><li><strong>Cotton</strong> &amp; <em>Linen</em></li></ul><a href="https://example.com/item?a=1&amp;b=2" title="Details">View</a><img src="https://cdn.shopify.com/a.png" alt="Shirt" width="400" height="300"><br><hr>',
      );
      expect(rich).toBe(
        '<h2>Specs</h2><ul><li><strong>Cotton</strong> &amp; <em>Linen</em></li></ul><a href="https://example.com/item?a=1&amp;b=2" title="Details">View</a><img src="https://cdn.shopify.com/a.png" alt="Shirt" width="400" height="300"><br><hr>',
      );
    });

    it("blocks HTML5 slash attribute separator bypasses like <img/onerror=...>", () => {
      const payloads = [
        '<img/onerror=alert(1) src="https://cdn.shopify.com/a.png">',
        '<img/src="https://cdn.shopify.com/a.png"/onerror="alert(1)">',
        "<img/onerror=alert(1)>",
        "<p/onclick=alert(1)>hello</p>",
        '<a/href="javascript:alert(1)"/onmouseover="alert(2)">click</a>',
      ];
      for (const payload of payloads) {
        const clean = sanitizeHtml(payload);
        expect(clean.toLowerCase()).not.toContain("onerror");
        expect(clean.toLowerCase()).not.toContain("onclick");
        expect(clean.toLowerCase()).not.toContain("onmouseover");
        expect(clean.toLowerCase()).not.toContain("javascript:");
      }
      expect(
        sanitizeHtml('<img/onerror=alert(1) src="https://cdn.shopify.com/a.png">'),
      ).toBe('<img src="https://cdn.shopify.com/a.png">');
    });

    it("prevents nested and split tag reassembly like <scr<script>ipt>", () => {
      const nested = sanitizeHtml("<scr<script>ipt>alert(1)</scr</script>ipt>");
      expect(nested.toLowerCase()).not.toContain("<script");
      expect(nested.toLowerCase()).not.toContain("</script");

      const doubled = sanitizeHtml("<<script>alert(1)</script>");
      expect(doubled.toLowerCase()).not.toContain("<script");
      expect(doubled).not.toContain("alert(1)");

      const nullByte = sanitizeHtml("<scr\u0000ipt>alert(1)</scr\u0000ipt>");
      expect(nullByte).toBe("");

      const unclosed = sanitizeHtml("<script>alert(1)");
      expect(unclosed).toBe("");
    });

    it("drops SVG, MathML, animate, details, template, noscript, style, iframe, object, embed, form, input, meta, link, base", () => {
      expect(
        sanitizeHtml("<svg onload=alert(1)><animate onbegin=alert(1)></svg><p>ok</p>"),
      ).toBe("<p>ok</p>");
      expect(sanitizeHtml('<svg onload="alert(1)"/><p>ok</p>')).toBe("<p>ok</p>");
      expect(sanitizeHtml("<svg onload=alert(1)/><p>ok</p>")).toBe("");
      expect(
        sanitizeHtml("<math><mtext><mi>x</mi></mtext></math><p>ok</p>"),
      ).toBe("<p>ok</p>");
      const mxssMath = sanitizeHtml(
        '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;"></math><p>ok</p>',
      );
      expect(mxssMath.toLowerCase()).not.toContain("onerror");
      expect(mxssMath.toLowerCase()).not.toContain("<math");
      expect(
        sanitizeHtml("<template><script>alert(1)</script></template><p>ok</p>"),
      ).toBe("<p>ok</p>");
      expect(
        sanitizeHtml("<noscript><img src=x onerror=alert(1)></noscript><p>ok</p>"),
      ).toBe("<p>ok</p>");
      expect(
        sanitizeHtml('<style>body{background:url("javascript:alert(1)")}</style><p>ok</p>'),
      ).toBe("<p>ok</p>");
      expect(
        sanitizeHtml('<iframe srcdoc="<script>alert(1)</script>">fallback</iframe><p>ok</p>'),
      ).toBe("<p>ok</p>");
      expect(
        sanitizeHtml('<object data="javascript:alert(1)">fallback</object><embed src="x.swf"><p>ok</p>'),
      ).toBe("<p>ok</p>");
      expect(
        sanitizeHtml('<details open ontoggle=alert(1)><summary>sum</summary>hi</details>'),
      ).toBe("sumhi");
      expect(
        sanitizeHtml(
          '<form action="https://evil.test"><input formaction="javascript:alert(1)"></form><base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><link rel="stylesheet" href="https://evil.test/x.css"><p>ok</p>',
        ),
      ).toBe("<p>ok</p>");
    });

    it("decodes HTML decimal, hex, and named entities before rejecting dangerous URL schemes", () => {
      const dangerousLinks = [
        '<a href="&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)">x</a>',
        '<a href="&#x6a;&#x61;&#x76;&#x61;&#x73;&#x63;&#x72;&#x69;&#x70;&#x74;&#x3a;alert(1)">x</a>',
        '<a href="&#0000106&#0000097&#0000118&#0000097&#0000115&#0000099&#0000114&#0000105&#0000112&#0000116&#0000058alert(1)">x</a>',
        '<a href="javascript&colon;alert(1)">x</a>',
        '<a href="java&#x09;script&NewLine;&colon;alert(1)">x</a>',
        '<a href="vbscript:msgbox(1)">x</a>',
        '<a href="data:text/html,<script>alert(1)</script>">x</a>',
        '<a href="//evil.test/phish">x</a>',
        '<a href="/\\evil.test/phish">x</a>',
        '<a href="&amp;#106;avascript:alert(1)">x</a>',
      ];
      for (const html of dangerousLinks) {
        expect(sanitizeHtml(html)).toBe("<a>x</a>");
      }

      const dangerousImgs = [
        '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
        '<img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+">',
        '<img src="javascript&#x3a;alert(1)">',
        '<img src="mailto:user@example.com">',
        '<img src="//evil.test/track.png">',
      ];
      for (const html of dangerousImgs) {
        expect(sanitizeHtml(html)).toBe("<img>");
      }

      // Permitted schemes and relative paths
      expect(sanitizeHtml('<a href="mailto:support@example.com">Mail</a>')).toBe(
        '<a href="mailto:support@example.com">Mail</a>',
      );
      expect(sanitizeHtml('<a href="/products/shoe">Shoe</a>')).toBe(
        '<a href="/products/shoe">Shoe</a>',
      );
      expect(sanitizeHtml('<a href="#specs">Specs</a>')).toBe(
        '<a href="#specs">Specs</a>',
      );
    });

    it("strips dangerous attributes and comments, stays idempotent, and neutralizes leading formulas", () => {
      const clean = sanitizeHtml(
        '<!-- <script>alert(1)</script> --><p style="background:url(javascript:alert(1))" srcdoc="x" formaction="y" xlink:href="javascript:alert(1)">Text</p>',
      );
      expect(clean).toBe("<p>Text</p>");
      expect(sanitizeHtml(clean)).toBe(clean);

      const postStripFormula = sanitizeHtml("<script>alert(1)</script>=CMD()");
      expect(postStripFormula).toBe("'=CMD()");
    });
  });

  describe("migration_id and image URL validation", () => {
    it("accepts strict UUID/session IDs and rejects traversal or separators", () => {
      expect(isValidMigrationId("550e8400-e29b-41d4-a716-446655440000")).toBe(true);
      expect(isValidMigrationId("sess_2026_001-abc")).toBe(true);
      expect(isValidMigrationId(".")).toBe(false);
      expect(isValidMigrationId("..")).toBe(false);
      expect(isValidMigrationId("../admin")).toBe(false);
      expect(isValidMigrationId("foo/bar")).toBe(false);
      expect(isValidMigrationId("foo\\bar")).toBe(false);
      expect(isValidMigrationId("foo%2fbar")).toBe(false);
      expect(isValidMigrationId("")).toBe(false);
      expect(isValidMigrationId("a".repeat(129))).toBe(false);
    });

    it("only accepts HTTPS Shopify image hosts without credentials or control chars", () => {
      expect(isAllowedShopifyImageUrl("https://cdn.shopify.com/a.png")).toBe(true);
      expect(isAllowedShopifyImageUrl("http://cdn.shopify.com/a.png")).toBe(false);
      expect(isAllowedShopifyImageUrl("https://shopify.com.evil.test/a.png")).toBe(false);
      expect(isAllowedShopifyImageUrl("https://user:pass@cdn.shopify.com/a.png")).toBe(false);
      expect(isAllowedShopifyImageUrl(" https://cdn.shopify.com/a.png")).toBe(false);
    });
  });
});
