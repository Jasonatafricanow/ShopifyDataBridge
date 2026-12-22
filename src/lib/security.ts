const FORMULA_PREFIX_RE = /^(?:[\t\r\n]|\s*[=+\-@])/;
const MIGRATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const POSITIVE_DIMENSION_RE = /^\d{1,5}$/;

const ALLOWED_TAGS = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "ul",
  "ol",
  "li",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "span",
  "div",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "a",
  "img",
  "hr",
  "pre",
  "code",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const RAW_TEXT_DROP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "iframe",
  "noembed",
  "noframes",
  "textarea",
  "title",
  "xmp",
]);

const NESTED_DROP_TAGS = new Set(["template", "object", "svg", "math"]);
const SELF_CLOSABLE_DROP_TAGS = new Set(["svg", "math"]);

const ALLOWED_ATTRIBUTES: Record<string, ReadonlySet<string>> = {
  a: new Set(["href", "title"]),
  img: new Set(["src", "alt", "width", "height"]),
};

const NAMED_HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  colon: ":",
  tab: "\t",
  newline: "\n",
  sol: "/",
  bsol: "\\",
  num: "#",
  quest: "?",
  excl: "!",
  percnt: "%",
  plus: "+",
  equals: "=",
  period: ".",
  comma: ",",
  semi: ";",
  lpar: "(",
  rpar: ")",
  lsqb: "[",
  rsqb: "]",
  lcub: "{",
  rcub: "}",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
};

const HTML_ENTITY_RE =
  /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([a-zA-Z][a-zA-Z0-9]*);|(amp|lt|gt|quot|apos|nbsp|colon|tab|newline)(?![=a-zA-Z0-9]))/gi;

export function stripControlChars(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

export function escapeCsvFormula(value: string): string {
  const clean = stripControlChars(value);
  return FORMULA_PREFIX_RE.test(clean) ? `'${clean}` : clean;
}

export function sanitizeText(value: string | null | undefined): string {
  return escapeCsvFormula(String(value ?? ""));
}

export function sanitizeNullableText(
  value: string | null | undefined,
): string | null {
  const clean = sanitizeText(value);
  return clean === "" ? null : clean;
}

export function sanitizeCsvList(value: string | null | undefined): string[] {
  return [
    ...new Set(
      String(value ?? "")
        .split(",")
        .map((item) => stripControlChars(item).trim())
        .filter(Boolean)
        .map((item) => sanitizeText(item)),
    ),
  ];
}

function decodeCodePoint(codePoint: number): string {
  if (
    !Number.isFinite(codePoint)
    || codePoint <= 0
    || codePoint > 0x10ffff
    || (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return "";
  }
  return String.fromCodePoint(codePoint);
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(
    HTML_ENTITY_RE,
    (
      match,
      hex: string | undefined,
      dec: string | undefined,
      namedSemi: string | undefined,
      namedBare: string | undefined,
    ) => {
      if (hex !== undefined) {
        return decodeCodePoint(Number.parseInt(hex, 16));
      }
      if (dec !== undefined) {
        return decodeCodePoint(Number.parseInt(dec, 10));
      }
      const named = namedSemi ?? namedBare;
      if (named !== undefined) {
        const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
        if (mapped !== undefined) return mapped;
      }
      return match;
    },
  );
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f";
}

function isAsciiAlpha(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function decodeHtmlEntitiesFully(value: string): string {
  let current = value;
  for (let i = 0; i < 5; i++) {
    const next = decodeHtmlEntities(current);
    if (next === current) break;
    current = next;
  }
  return current;
}

function sanitizeHtmlUrl(
  rawValue: string,
  allowMailto: boolean,
): string | null {
  const decoded = decodeHtmlEntities(rawValue);
  const fullyDecoded = decodeHtmlEntitiesFully(decoded);
  const cleaned = decoded.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return null;

  // Reject protocol-relative and backslash-prefixed paths (browsers normalize /\ or \\ to //).
  const fullClean = fullyDecoded.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (
    cleaned.startsWith("//")
    || cleaned.startsWith("/\\")
    || cleaned.startsWith("\\/")
    || cleaned.startsWith("\\")
    || fullClean.startsWith("//")
    || fullClean.startsWith("/\\")
    || fullClean.startsWith("\\/")
    || fullClean.startsWith("\\")
  ) {
    return null;
  }

  // Inspect scheme after fully decoding nested entities and stripping whitespace/control chars.
  const schemeProbe = fullyDecoded.replace(/[\s\u0000-\u001F\u007F]+/g, "");
  if (!schemeProbe) return null;

  const firstSlash = schemeProbe.indexOf("/");
  const firstQuery = schemeProbe.indexOf("?");
  const firstHash = schemeProbe.indexOf("#");
  const firstDelimiter = [firstSlash, firstQuery, firstHash]
    .filter((index) => index >= 0)
    .reduce((min, index) => Math.min(min, index), schemeProbe.length);

  const colonIndex = schemeProbe.indexOf(":");
  if (colonIndex >= 0 && colonIndex < firstDelimiter) {
    const scheme = schemeProbe.slice(0, colonIndex + 1).toLowerCase();
    if (scheme === "http:" || scheme === "https:") {
      try {
        const parsed = new URL(cleaned);
        if (
          (parsed.protocol === "http:" || parsed.protocol === "https:")
          && parsed.hostname.length > 0
        ) {
          return cleaned;
        }
      } catch {
        return null;
      }
      return null;
    }
    if (allowMailto && scheme === "mailto:") {
      return /^mailto:[^\s<>"']+$/i.test(cleaned) ? cleaned : null;
    }
    return null;
  }

  const lowerProbe = schemeProbe.toLowerCase();
  if (
    lowerProbe.startsWith("//")
    || lowerProbe.startsWith("/\\")
    || lowerProbe.startsWith("\\")
    || lowerProbe.startsWith("javascript:")
    || lowerProbe.startsWith("vbscript:")
    || lowerProbe.startsWith("data:")
  ) {
    return null;
  }

  return cleaned;
}

interface ParsedTag {
  name: string;
  isClosing: boolean;
  selfClosing: boolean;
  attributes: Array<[string, string]>;
  nextIndex: number;
}

function parseTag(input: string, startIndex: number): ParsedTag | null {
  const len = input.length;
  let pos = startIndex + 1;
  if (pos >= len) return null;

  let isClosing = false;
  if (input[pos] === "/") {
    isClosing = true;
    pos += 1;
    if (pos >= len) return null;
  }

  if (!isAsciiAlpha(input[pos])) return null;

  const nameStart = pos;
  while (pos < len) {
    const ch = input[pos];
    if (isAsciiWhitespace(ch) || ch === "/" || ch === ">") break;
    pos += 1;
  }
  const name = input.slice(nameStart, pos).toLowerCase();

  const attributes: Array<[string, string]> = [];
  const seenAttrs = new Set<string>();
  let selfClosing = false;

  while (pos < len) {
    const ch = input[pos];
    if (ch === ">") {
      return {
        name,
        isClosing,
        selfClosing,
        attributes,
        nextIndex: pos + 1,
      };
    }

    if (isAsciiWhitespace(ch)) {
      selfClosing = false;
      pos += 1;
      continue;
    }

    if (ch === "/") {
      // HTML5 treats `/` outside quotes as either self-closing (before `>`) or an attribute separator.
      pos += 1;
      if (pos < len && input[pos] === ">") {
        selfClosing = true;
      }
      continue;
    }

    selfClosing = false;
    const attrNameStart = pos;
    while (pos < len) {
      const c = input[pos];
      if (isAsciiWhitespace(c) || c === "=" || c === "/" || c === ">") break;
      pos += 1;
    }
    const attrName = input.slice(attrNameStart, pos).toLowerCase();

    while (pos < len && isAsciiWhitespace(input[pos])) pos += 1;

    let attrValue = "";
    if (pos < len && input[pos] === "=") {
      pos += 1;
      while (pos < len && isAsciiWhitespace(input[pos])) pos += 1;
      if (pos < len && (input[pos] === '"' || input[pos] === "'")) {
        const quote = input[pos];
        pos += 1;
        const valStart = pos;
        while (pos < len && input[pos] !== quote) pos += 1;
        attrValue = input.slice(valStart, pos);
        if (pos < len && input[pos] === quote) pos += 1;
      } else {
        const valStart = pos;
        while (pos < len && !isAsciiWhitespace(input[pos]) && input[pos] !== ">") {
          pos += 1;
        }
        attrValue = input.slice(valStart, pos);
      }
    }

    if (attrName && !seenAttrs.has(attrName)) {
      seenAttrs.add(attrName);
      attributes.push([attrName, attrValue]);
    }
  }

  // Unclosed tag at EOF: drop completely.
  return {
    name,
    isClosing,
    selfClosing: false,
    attributes: [],
    nextIndex: len,
  };
}

function findRawTextCloseEnd(
  input: string,
  fromIndex: number,
  tagName: string,
): number {
  const lower = input.toLowerCase();
  const needle = `</${tagName}`;
  let searchPos = fromIndex;
  while (searchPos < lower.length) {
    const idx = lower.indexOf(needle, searchPos);
    if (idx === -1) return input.length;
    const afterName = idx + needle.length;
    if (afterName >= input.length) return input.length;
    const boundary = input[afterName];
    if (boundary === ">" || boundary === "/" || isAsciiWhitespace(boundary)) {
      const closeGt = input.indexOf(">", afterName);
      return closeGt === -1 ? input.length : closeGt + 1;
    }
    searchPos = afterName;
  }
  return input.length;
}

function skipCommentOrDeclaration(input: string, startIndex: number): number {
  if (input.startsWith("<!--", startIndex)) {
    if (input.startsWith("<!-->", startIndex)) return startIndex + 5;
    if (input.startsWith("<!--->", startIndex)) return startIndex + 6;
    const end = input.indexOf("-->", startIndex + 4);
    return end === -1 ? input.length : end + 3;
  }
  if (input.startsWith("<![CDATA[", startIndex)) {
    const end = input.indexOf("]]>", startIndex + 9);
    return end === -1 ? input.length : end + 3;
  }
  const end = input.indexOf(">", startIndex + 2);
  return end === -1 ? input.length : end + 1;
}

function serializeAllowedStartTag(tag: ParsedTag): string {
  const allowedAttrs = ALLOWED_ATTRIBUTES[tag.name];
  if (!allowedAttrs || tag.attributes.length === 0) {
    return `<${tag.name}>`;
  }

  const serializedAttrs: string[] = [];
  for (const [attrName, rawValue] of tag.attributes) {
    if (!allowedAttrs.has(attrName)) continue;

    if (attrName === "href") {
      const safeUrl = sanitizeHtmlUrl(rawValue, tag.name === "a");
      if (safeUrl !== null) {
        serializedAttrs.push(`href="${escapeHtmlAttr(safeUrl)}"`);
      }
      continue;
    }

    if (attrName === "src") {
      const safeUrl = sanitizeHtmlUrl(rawValue, false);
      if (safeUrl !== null) {
        serializedAttrs.push(`src="${escapeHtmlAttr(safeUrl)}"`);
      }
      continue;
    }

    if (attrName === "width" || attrName === "height") {
      const decoded = decodeHtmlEntities(rawValue).trim();
      if (POSITIVE_DIMENSION_RE.test(decoded)) {
        serializedAttrs.push(`${attrName}="${decoded}"`);
      }
      continue;
    }

    const decoded = stripControlChars(decodeHtmlEntities(rawValue));
    serializedAttrs.push(`${attrName}="${escapeHtmlAttr(decoded)}"`);
  }

  return serializedAttrs.length > 0
    ? `<${tag.name} ${serializedAttrs.join(" ")}>`
    : `<${tag.name}>`;
}

function sanitizeHtmlTokens(input: string): string {
  const output: string[] = [];
  const openStack: string[] = [];
  let dropNestedTag: string | null = null;
  let dropNestedDepth = 0;

  let pos = 0;
  const len = input.length;

  while (pos < len) {
    const lt = input.indexOf("<", pos);
    if (lt === -1) {
      if (dropNestedTag === null) {
        output.push(escapeHtmlText(decodeHtmlEntities(input.slice(pos))));
      }
      break;
    }

    if (lt > pos && dropNestedTag === null) {
      output.push(escapeHtmlText(decodeHtmlEntities(input.slice(pos, lt))));
    }

    const next = lt + 1 < len ? input[lt + 1] : "";
    if (next === "!" || next === "?") {
      pos = skipCommentOrDeclaration(input, lt);
      continue;
    }

    const tag = parseTag(input, lt);
    if (!tag) {
      if (dropNestedTag === null) {
        output.push("&lt;");
      }
      pos = lt + 1;
      continue;
    }

    pos = tag.nextIndex;

    if (dropNestedTag !== null) {
      if (tag.name === dropNestedTag) {
        if (tag.isClosing) {
          dropNestedDepth -= 1;
          if (dropNestedDepth <= 0) {
            dropNestedTag = null;
            dropNestedDepth = 0;
          }
        } else if (
          !(tag.selfClosing && SELF_CLOSABLE_DROP_TAGS.has(tag.name))
        ) {
          dropNestedDepth += 1;
        }
      }
      continue;
    }

    if (!tag.isClosing && RAW_TEXT_DROP_TAGS.has(tag.name)) {
      pos = findRawTextCloseEnd(input, pos, tag.name);
      continue;
    }

    if (!tag.isClosing && NESTED_DROP_TAGS.has(tag.name)) {
      if (!(tag.selfClosing && SELF_CLOSABLE_DROP_TAGS.has(tag.name))) {
        dropNestedTag = tag.name;
        dropNestedDepth = 1;
      }
      continue;
    }

    if (!ALLOWED_TAGS.has(tag.name)) {
      continue;
    }

    if (tag.isClosing) {
      if (VOID_TAGS.has(tag.name)) continue;
      const stackIdx = openStack.lastIndexOf(tag.name);
      if (stackIdx === -1) continue;
      while (openStack.length > stackIdx) {
        const closed = openStack.pop()!;
        output.push(`</${closed}>`);
      }
      continue;
    }

    output.push(serializeAllowedStartTag(tag));
    if (!VOID_TAGS.has(tag.name)) {
      openStack.push(tag.name);
    }
  }

  while (openStack.length > 0) {
    output.push(`</${openStack.pop()!}>`);
  }

  return output.join("");
}

export function sanitizeHtml(value: string | null | undefined): string {
  const withoutControls = stripControlChars(String(value ?? ""));
  const sanitized = sanitizeHtmlTokens(withoutControls);
  return escapeCsvFormula(sanitized);
}

export function sanitizeEmail(value: string | null | undefined): string {
  return escapeCsvFormula(
    stripControlChars(String(value ?? "")).trim().toLowerCase(),
  );
}

export function isValidMigrationId(value: unknown): value is string {
  return typeof value === "string" && MIGRATION_ID_RE.test(value);
}

export function assertValidMigrationId(value: unknown): string {
  if (!isValidMigrationId(value)) {
    throw new Error("Invalid migration_id format");
  }
  return value;
}

export function isAllowedShopifyImageUrl(
  value: string | null | undefined,
): boolean {
  if (!value) return false;
  if (stripControlChars(value) !== value || value.trim() !== value) {
    return false;
  }
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    const hostname = url.hostname.toLowerCase();
    return (
      url.protocol === "https:"
      && (hostname === "cdn.shopify.com"
        || hostname.endsWith(".shopifycdn.net")
        || hostname.endsWith(".myshopify.com"))
    );
  } catch {
    return false;
  }
}
