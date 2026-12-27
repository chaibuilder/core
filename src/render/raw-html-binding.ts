import type { ICSSFilter } from "xss";

const BINDING_REGEX = /\{\{(.*?)\}\}/g;

const HTML_ENTITY_REGEX = /&#x([0-9a-f]+);?|&#([0-9]+);?|&([a-z]+);?/gi;

const NAMED_ENTITIES: Record<string, string> = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  sol: "/",
  bsol: "\\",
};

// Raster image data URIs cannot execute script in any HTML/SVG context; SVG data URIs are excluded.
const SAFE_URL_SCHEME_REGEX =
  /^(?:https?:\/\/|ftp:\/\/|mailto:|tel:|data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,])/i;

// Single-URL HTML & SVG attributes whose values are resolved as URLs by browsers.
const URL_ATTRIBUTES = new Set([
  "href",
  "xlink:href",
  "src",
  "action",
  "formaction",
  "poster",
  "data",
  "cite",
  "background",
  "codebase",
  "manifest",
  "longdesc",
  "usemap",
  "archive",
  "classid",
  "profile",
  "dynsrc",
  "lowsrc",
]);

const SRCSET_ATTRIBUTES = new Set(["srcset", "imagesrcset"]);

const SVG_ANIMATION_TAGS = new Set(["animate", "set", "animatemotion", "animatetransform"]);
const SVG_ANIMATION_BLOCKED_ATTRS = new Set(["to", "from", "values", "by", "attributename", "href", "xlink:href"]);

// Elements whose bodies are parsed as raw text or RCDATA rather than HTML markup.
const SCRIPT_OR_STYLE_TAGS = new Set(["script", "style"]);
const RCDATA_TAGS = new Set(["textarea", "title"]);
const RAWTEXT_TAGS = new Set(["iframe", "xmp", "noembed", "noframes"]);

const isAsciiWhitespace = (ch: string | undefined): boolean =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\f" || ch === "\r";

const isAsciiAlpha = (ch: string | undefined): boolean =>
  ch !== undefined && ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z"));

const hasBindingToken = (str: string): boolean => {
  BINDING_REGEX.lastIndex = 0;
  return BINDING_REGEX.test(str);
};

// Matches `{{...}}` starting at `index` with the same non-greedy, single-line semantics as BINDING_REGEX.
const matchBindingAt = (str: string, index: number): number => {
  if (str[index] !== "{" || str[index + 1] !== "{") return -1;
  const close = str.indexOf("}}", index + 2);
  if (close === -1) return -1;
  const inner = str.slice(index + 2, close);
  if (inner.includes("\n") || inner.includes("\r")) return -1;
  return close + 2;
};

export const escapeAttrText = (str: string): string =>
  str.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeAngleBrackets = (str: string): string => str.replace(/</g, "&lt;").replace(/>/g, "&gt;");

const escapeStaticForDoubleQuote = (str: string): string =>
  str.replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const sanitizeCommentBinding = (str: string): string => escapeAngleBrackets(str).replace(/-/g, "&#45;");

// Decode HTML character references once for security inspection (scheme / CSS / refresh checks).
const decodeHtmlEntitiesForCheck = (str: string): string =>
  str.replace(HTML_ENTITY_REGEX, (full, hex?: string, dec?: string, named?: string) => {
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (dec !== undefined) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    if (named !== undefined) {
      const decoded = NAMED_ENTITIES[named.toLowerCase()];
      return decoded ?? full;
    }
    return full;
  });

const decodeCssEscapes = (str: string): string =>
  str
    .replace(/\\([0-9a-f]{1,6})[\t\n\f\r ]?/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\\([^\n\r\f])/g, "$1");

export const isSafeUrl = (rawUrl: string): boolean => {
  const decoded = decodeHtmlEntitiesForCheck(rawUrl);
  // Browsers strip leading/trailing C0 controls & spaces and ignore ASCII tab/LF/CR anywhere in URLs.
  const normalized = decoded.replace(/[\u0000-\u001f\u007f]+/g, "").trim();
  if (!normalized) return true;

  // Relative URLs have no `:` before the first path/query/fragment delimiter.
  const firstDelimiter = normalized.search(/[/?#\\]/);
  const firstColon = normalized.indexOf(":");
  if (firstColon === -1 || (firstDelimiter !== -1 && firstDelimiter < firstColon)) {
    return true;
  }

  return SAFE_URL_SCHEME_REGEX.test(normalized);
};

export const sanitizeStyleAttributeValue = (rawCss: string, cssFilter: ICSSFilter): string => {
  const decoded = decodeHtmlEntitiesForCheck(rawCss);
  const cssDecoded = decodeCssEscapes(decoded);

  if (
    /expression\s*\(/i.test(cssDecoded) ||
    /(?:^|[;\s])(?:behavior|-moz-binding)\s*:/i.test(cssDecoded) ||
    /@import\b/i.test(cssDecoded)
  ) {
    return "";
  }

  // Validate every `url(...)` argument against the URL allowlist and reject unclosed `url(`.
  const urlCallRegex = /url\s*\(/gi;
  let match: RegExpExecArray | null;
  while ((match = urlCallRegex.exec(cssDecoded)) !== null) {
    let cursor = match.index + match[0].length;
    while (cursor < cssDecoded.length && isAsciiWhitespace(cssDecoded[cursor])) cursor++;
    if (cursor >= cssDecoded.length) return "";

    let arg: string;
    const ch = cssDecoded[cursor];
    if (ch === '"' || ch === "'") {
      const closeQuote = cssDecoded.indexOf(ch, cursor + 1);
      if (closeQuote === -1) return "";
      arg = cssDecoded.slice(cursor + 1, closeQuote).trim();
      let afterQuote = closeQuote + 1;
      while (afterQuote < cssDecoded.length && isAsciiWhitespace(cssDecoded[afterQuote])) afterQuote++;
      if (cssDecoded[afterQuote] !== ")") return "";
    } else {
      const end = cssDecoded.indexOf(")", cursor);
      if (end === -1) return "";
      arg = cssDecoded.slice(cursor, end).trim();
    }
    if (!isSafeUrl(arg)) return "";
  }

  const filtered = cssFilter.process(decoded);
  return escapeAttrText(filtered);
};

// Parse HTML5 srcset image candidates while preserving commas inside `data:` URLs.
const sanitizeSrcsetValue = (rawSrcset: string): string => {
  const kept: string[] = [];
  let i = 0;
  const len = rawSrcset.length;

  while (i < len) {
    while (i < len && (isAsciiWhitespace(rawSrcset[i]) || rawSrcset[i] === ",")) i++;
    if (i >= len) break;

    const urlStart = i;
    const startsWithData = rawSrcset.slice(i, i + 5).toLowerCase() === "data:";
    while (i < len && !isAsciiWhitespace(rawSrcset[i])) {
      if (!startsWithData && rawSrcset[i] === ",") break;
      i++;
    }
    let url = rawSrcset.slice(urlStart, i);
    let hasTrailingComma = false;
    if (!startsWithData && url.endsWith(",")) {
      url = url.replace(/,+$/, "");
      hasTrailingComma = true;
    }

    let descriptor = "";
    if (!hasTrailingComma && rawSrcset[i] !== ",") {
      while (i < len && isAsciiWhitespace(rawSrcset[i])) i++;
      const descStart = i;
      let parenDepth = 0;
      while (i < len) {
        const ch = rawSrcset[i];
        if (ch === "(") parenDepth++;
        else if (ch === ")" && parenDepth > 0) parenDepth--;
        else if (ch === "," && parenDepth === 0) break;
        i++;
      }
      descriptor = rawSrcset.slice(descStart, i).trim();
    }
    if (i < len && rawSrcset[i] === ",") i++;

    if (url && isSafeUrl(url)) {
      kept.push(descriptor ? `${url} ${descriptor}` : url);
    }
  }

  return escapeAttrText(kept.join(", "));
};

const sanitizePingValue = (rawPing: string): string => {
  const urls = rawPing.split(/[ \t\n\f\r]+/).filter((token) => token.length > 0 && isSafeUrl(token));
  return escapeAttrText(urls.join(" "));
};

const isSafeMetaRefreshContent = (rawContent: string): boolean => {
  const decoded = decodeHtmlEntitiesForCheck(rawContent);
  const urlMatch = /(?:^|;)\s*url\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]*))/i.exec(decoded);
  if (!urlMatch) return true;
  const candidate = (urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "").trim();
  return isSafeUrl(candidate);
};

// Resolve an attribute value template into both its decoded plain value (for security checks)
// and its properly encoded HTML attribute representation (keeping static entities intact while
// escaping all bound segments).
const resolveAttrTemplate = (
  rawValTemplate: string,
  quote: '"' | "'" | "",
  resolveMatch: (match: string) => string,
): { decodedFull: string; encodedValue: string } => {
  let decodedFull = "";
  let encodedValue = "";
  let lastIndex = 0;

  BINDING_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = BINDING_REGEX.exec(rawValTemplate)) !== null) {
    const staticPart = rawValTemplate.slice(lastIndex, match.index);
    decodedFull += decodeHtmlEntitiesForCheck(staticPart);
    encodedValue += quote === "" ? escapeStaticForDoubleQuote(staticPart) : staticPart;

    const boundRaw = resolveMatch(match[0]);
    decodedFull += boundRaw;
    encodedValue += escapeAttrText(boundRaw);

    lastIndex = match.index + match[0].length;
  }

  const tail = rawValTemplate.slice(lastIndex);
  decodedFull += decodeHtmlEntitiesForCheck(tail);
  encodedValue += quote === "" ? escapeStaticForDoubleQuote(tail) : tail;

  return { decodedFull, encodedValue };
};

const sanitizeBoundAttribute = (
  lowerTag: string,
  rawName: string,
  rawValTemplate: string,
  quote: '"' | "'" | "",
  resolveMatch: (match: string) => string,
  cssFilter: ICSSFilter,
): string | null => {
  const lowerAttr = rawName.toLowerCase();

  // Never allow untrusted data in inline event handlers or live HTML `srcdoc`.
  if (lowerAttr.startsWith("on") || lowerAttr === "srcdoc") {
    return null;
  }

  // Never allow untrusted data to load remote scripts, hijack <base>, or drive SVG animations.
  if (lowerTag === "script" && (lowerAttr === "src" || lowerAttr === "href" || lowerAttr === "xlink:href")) {
    return null;
  }
  if (lowerTag === "base" && lowerAttr === "href") {
    return null;
  }
  if (SVG_ANIMATION_TAGS.has(lowerTag) && SVG_ANIMATION_BLOCKED_ATTRS.has(lowerAttr)) {
    return null;
  }

  const outQuote = quote || '"';
  const { decodedFull, encodedValue } = resolveAttrTemplate(rawValTemplate, quote, resolveMatch);

  if (lowerAttr === "style") {
    const safeCss = sanitizeStyleAttributeValue(decodedFull, cssFilter);
    return `${rawName}=${outQuote}${safeCss}${outQuote}`;
  }

  if (SRCSET_ATTRIBUTES.has(lowerAttr)) {
    const safeSrcset = sanitizeSrcsetValue(decodedFull);
    return `${rawName}=${outQuote}${safeSrcset}${outQuote}`;
  }

  if (lowerAttr === "ping") {
    const safePing = sanitizePingValue(decodedFull);
    return `${rawName}=${outQuote}${safePing}${outQuote}`;
  }

  if (URL_ATTRIBUTES.has(lowerAttr)) {
    if (!isSafeUrl(decodedFull)) {
      return `${rawName}=${outQuote}${outQuote}`;
    }
    return `${rawName}=${outQuote}${encodedValue}${outQuote}`;
  }

  if (lowerTag === "meta" && lowerAttr === "content") {
    if (!isSafeMetaRefreshContent(decodedFull)) {
      return `${rawName}=${outQuote}${outQuote}`;
    }
  }

  return `${rawName}=${outQuote}${encodedValue}${outQuote}`;
};

type ParsedAttr = {
  nameStart: number;
  nameEnd: number;
  hasValue: boolean;
  quote: '"' | "'" | "";
  valueStart: number;
  valueEnd: number;
  rawEnd: number;
};

type ParsedOpenTag = {
  end: number;
  rawTagName: string;
  lowerTagName: string;
  attrs: ParsedAttr[];
  selfClosing: boolean;
  closed: boolean;
};

const parseOpenTag = (html: string, startPos: number): ParsedOpenTag => {
  const len = html.length;
  let i = startPos + 1;

  // Scan tag name, treating `{{...}}` as atomic so spaces inside bindings do not end the name.
  const tagNameStart = i;
  while (i < len) {
    if (html[i] === "{") {
      const bEnd = matchBindingAt(html, i);
      if (bEnd !== -1 && !html.slice(i, bEnd).includes(">")) {
        i = bEnd;
        continue;
      }
    }
    if (isAsciiWhitespace(html[i]) || html[i] === "/" || html[i] === ">") break;
    i++;
  }
  const rawTagName = html.slice(tagNameStart, i);

  const attrs: ParsedAttr[] = [];
  let selfClosing = false;
  let closed = false;

  while (i < len) {
    while (i < len && isAsciiWhitespace(html[i])) i++;
    if (i >= len) break;

    if (html[i] === ">") {
      i++;
      closed = true;
      break;
    }

    if (html[i] === "/") {
      if (html[i + 1] === ">") {
        selfClosing = true;
        closed = true;
        i += 2;
        break;
      }
      // HTML5 treats a stray `/` inside a tag as an attribute separator (e.g. `<img/src=...>`).
      i++;
      continue;
    }

    const nameStart = i;
    // Per HTML5 before-attribute-name state, a leading `=` starts the attribute name.
    if (html[i] === "=") i++;
    while (i < len) {
      if (html[i] === "{") {
        const bEnd = matchBindingAt(html, i);
        if (bEnd !== -1 && !html.slice(i, bEnd).includes(">")) {
          i = bEnd;
          continue;
        }
      }
      if (isAsciiWhitespace(html[i]) || html[i] === "=" || html[i] === "/" || html[i] === ">") break;
      i++;
    }
    const nameEnd = i;

    while (i < len && isAsciiWhitespace(html[i])) i++;

    if (i < len && html[i] === "=") {
      i++;
      while (i < len && isAsciiWhitespace(html[i])) i++;

      if (i < len && (html[i] === '"' || html[i] === "'")) {
        const quote = html[i] as '"' | "'";
        i++;
        const valueStart = i;
        while (i < len && html[i] !== quote) i++;
        const valueEnd = i;
        if (i < len && html[i] === quote) i++;
        attrs.push({ nameStart, nameEnd, hasValue: true, quote, valueStart, valueEnd, rawEnd: i });
      } else {
        const valueStart = i;
        while (i < len) {
          if (html[i] === "{") {
            const bEnd = matchBindingAt(html, i);
            if (bEnd !== -1 && !html.slice(i, bEnd).includes(">")) {
              i = bEnd;
              continue;
            }
          }
          if (isAsciiWhitespace(html[i]) || html[i] === ">") break;
          i++;
        }
        const valueEnd = i;
        attrs.push({ nameStart, nameEnd, hasValue: true, quote: "", valueStart, valueEnd, rawEnd: i });
      }
    } else {
      attrs.push({
        nameStart,
        nameEnd,
        hasValue: false,
        quote: "",
        valueStart: nameEnd,
        valueEnd: nameEnd,
        rawEnd: nameEnd,
      });
    }
  }

  return {
    end: i,
    rawTagName,
    lowerTagName: rawTagName.toLowerCase(),
    attrs,
    selfClosing,
    closed,
  };
};

const findClosingTagStart = (html: string, fromIndex: number, tagName: string): number => {
  const lower = html.toLowerCase();
  const needle = `</${tagName}`;
  let idx = lower.indexOf(needle, fromIndex);
  while (idx !== -1) {
    const nextChar = html[idx + needle.length];
    if (nextChar === undefined || isAsciiWhitespace(nextChar) || nextChar === "/" || nextChar === ">") {
      return idx;
    }
    idx = lower.indexOf(needle, idx + 2);
  }
  return -1;
};

const findCommentEnd = (html: string, startPos: number): number => {
  // HTML5 abrupt-closing comments `<!-->` and `<!--->`.
  if (html.startsWith("<!-->", startPos)) return startPos + 5;
  if (html.startsWith("<!--->", startPos)) return startPos + 6;
  const searchFrom = startPos + 4;
  const normalEnd = html.indexOf("-->", searchFrom);
  const bangEnd = html.indexOf("--!>", searchFrom);
  if (normalEnd === -1 && bangEnd === -1) return html.length;
  if (normalEnd === -1) return bangEnd + 4;
  if (bangEnd === -1) return normalEnd + 3;
  return normalEnd <= bangEnd ? normalEnd + 3 : bangEnd + 4;
};

/**
 * Context-aware interpolation of `{{ ... }}` bindings into a raw-HTML template.
 *
 * - Author's static markup (tags, attributes, comments, scripts, styles) without bindings
 *   is left completely untouched.
 * - Bindings in HTML text/data context are sanitized with `sanitizeHtmlText` so safe
 *   rich-text / SVG markup survives while scripts and event handlers are stripped.
 * - Bindings inside HTML attribute values are escaped for attribute context (quotes and
 *   angle brackets), unquoted bound attributes are double-quoted, URL attributes are checked
 *   against a safe scheme allowlist on the full resolved value, `style` attributes pass
 *   through CSS filtering and URL checks, and executable attributes (`on*`, `srcdoc`,
 *   `<script src>`, `<base href>`, SVG animation targets) are dropped.
 * - Bindings in tag-name, attribute-name, `<script>`/`<style>` body, comment, and
 *   RCDATA/RAWTEXT contexts are neutralized for their respective contexts.
 */
export const resolveRawHtmlBindings = (
  template: string,
  resolveMatch: (match: string) => string,
  sanitizeHtmlText: (html: string) => string,
  cssFilter: ICSSFilter,
): string => {
  // Fast path: no HTML markup at all -> pure HTML data context.
  if (!template.includes("<")) {
    BINDING_REGEX.lastIndex = 0;
    return template.replace(BINDING_REGEX, (match) => sanitizeHtmlText(resolveMatch(match)));
  }

  let out = "";
  let i = 0;
  const len = template.length;

  while (i < len) {
    // 1. Binding in normal HTML text/data context.
    if (template[i] === "{") {
      const bEnd = matchBindingAt(template, i);
      if (bEnd !== -1) {
        out += sanitizeHtmlText(resolveMatch(template.slice(i, bEnd)));
        i = bEnd;
        continue;
      }
      out += template[i++];
      continue;
    }

    if (template[i] !== "<") {
      // Copy plain text run up to the next `<` or `{`.
      const nextLt = template.indexOf("<", i);
      const nextBrace = template.indexOf("{", i);
      const nextSpecial = nextLt === -1 ? nextBrace : nextBrace === -1 ? nextLt : Math.min(nextLt, nextBrace);
      if (nextSpecial === -1) {
        out += template.slice(i);
        break;
      }
      out += template.slice(i, nextSpecial);
      i = nextSpecial;
      continue;
    }

    // 2. HTML comment `<!-- ... -->`
    if (template.startsWith("<!--", i)) {
      const commentEnd = findCommentEnd(template, i);
      const slice = template.slice(i, commentEnd);
      if (!hasBindingToken(slice)) {
        out += slice;
      } else {
        // Keep the opening `<!--` and closing `-->`/`--!>` delimiters intact; neutralize inner bindings.
        const closeLen = slice.endsWith("--!>") ? 4 : slice.endsWith("-->") ? 3 : 0;
        const inner = slice.slice(4, slice.length - closeLen);
        BINDING_REGEX.lastIndex = 0;
        const safeInner = inner.replace(BINDING_REGEX, (m) => sanitizeCommentBinding(resolveMatch(m)));
        out += `<!--${safeInner}${closeLen ? slice.slice(slice.length - closeLen) : ""}`;
      }
      i = commentEnd;
      continue;
    }

    // 3. CDATA section `<![CDATA[ ... ]]>`
    if (template.startsWith("<![CDATA[", i)) {
      const cdataEndIdx = template.indexOf("]]>", i + 9);
      const end = cdataEndIdx === -1 ? len : cdataEndIdx + 3;
      const slice = template.slice(i, end);
      if (!hasBindingToken(slice)) {
        out += slice;
      } else {
        const innerEnd = cdataEndIdx === -1 ? len : cdataEndIdx;
        const inner = template.slice(i + 9, innerEnd);
        BINDING_REGEX.lastIndex = 0;
        const safeInner = inner.replace(BINDING_REGEX, (m) =>
          escapeAngleBrackets(resolveMatch(m)).replace(/\]\]>/g, "]]&gt;"),
        );
        out += `<![CDATA[${safeInner}${cdataEndIdx === -1 ? "" : "]]>"}`;
      }
      i = end;
      continue;
    }

    // 4. DOCTYPE, declaration, or processing instruction (`<!...>` or `<?...>`)
    if (template[i + 1] === "!" || template[i + 1] === "?") {
      const gt = template.indexOf(">", i + 2);
      const end = gt === -1 ? len : gt + 1;
      const slice = template.slice(i, end);
      if (!hasBindingToken(slice)) {
        out += slice;
      } else {
        BINDING_REGEX.lastIndex = 0;
        out += slice.replace(BINDING_REGEX, "");
      }
      i = end;
      continue;
    }

    // 5. Closing tag `</...>`
    if (template[i + 1] === "/") {
      const gt = template.indexOf(">", i + 2);
      const end = gt === -1 ? len : gt + 1;
      const slice = template.slice(i, end);
      if (!hasBindingToken(slice)) {
        out += slice;
      } else {
        BINDING_REGEX.lastIndex = 0;
        out += slice.replace(BINDING_REGEX, "");
      }
      i = end;
      continue;
    }

    // 6. Opening tag (`<letter...` or `<{{...`)
    const nextChar = template[i + 1];
    const startsTagWithBinding = nextChar === "{" && matchBindingAt(template, i + 1) !== -1;
    if (!isAsciiAlpha(nextChar) && !startsTagWithBinding) {
      // Bare `<` in text (e.g. `a < b`).
      out += template[i++];
      continue;
    }

    const parsed = parseOpenTag(template, i);
    const rawTagSlice = template.slice(i, parsed.end);

    if (!hasBindingToken(rawTagSlice)) {
      out += rawTagSlice;
    } else {
      BINDING_REGEX.lastIndex = 0;
      const safeTagName = hasBindingToken(parsed.rawTagName)
        ? parsed.rawTagName.replace(BINDING_REGEX, "")
        : parsed.rawTagName;
      const lowerTag = safeTagName.toLowerCase();

      const serializedAttrs: string[] = [];
      for (const attr of parsed.attrs) {
        const rawName = template.slice(attr.nameStart, attr.nameEnd);
        // Never allow untrusted data in attribute-name position or standalone tag body.
        if (hasBindingToken(rawName)) continue;

        if (!attr.hasValue) {
          serializedAttrs.push(rawName);
          continue;
        }

        const rawVal = template.slice(attr.valueStart, attr.valueEnd);
        if (!hasBindingToken(rawVal)) {
          serializedAttrs.push(template.slice(attr.nameStart, attr.rawEnd));
          continue;
        }

        const sanitizedAttr = sanitizeBoundAttribute(lowerTag, rawName, rawVal, attr.quote, resolveMatch, cssFilter);
        if (sanitizedAttr !== null) {
          serializedAttrs.push(sanitizedAttr);
        }
      }

      const attrsPart = serializedAttrs.length > 0 ? ` ${serializedAttrs.join(" ")}` : "";
      const closePart = parsed.closed ? (parsed.selfClosing ? " />" : ">") : "";
      out += `<${safeTagName}${attrsPart}${closePart}`;
    }

    i = parsed.end;

    // 7. Raw-text / RCDATA element body handling after emitting the opening tag.
    if (!parsed.closed) continue;

    const effectiveTag = hasBindingToken(parsed.rawTagName)
      ? parsed.rawTagName.replace(BINDING_REGEX, "").toLowerCase()
      : parsed.lowerTagName;

    if (effectiveTag === "plaintext") {
      const body = template.slice(i);
      if (!hasBindingToken(body)) {
        out += body;
      } else {
        BINDING_REGEX.lastIndex = 0;
        out += body.replace(BINDING_REGEX, (m) => escapeAttrText(resolveMatch(m)));
      }
      i = len;
      continue;
    }

    const isScriptOrStyle = SCRIPT_OR_STYLE_TAGS.has(effectiveTag);
    const isRcdata = RCDATA_TAGS.has(effectiveTag);
    const isRawtext = RAWTEXT_TAGS.has(effectiveTag);

    if (isScriptOrStyle || isRcdata || isRawtext) {
      const closeStart = findClosingTagStart(template, i, effectiveTag);
      // In SVG/XML a self-closing `<script/>` has no matching closing tag; do not swallow following HTML.
      if (parsed.selfClosing && closeStart === -1) continue;

      const bodyEnd = closeStart === -1 ? len : closeStart;
      const body = template.slice(i, bodyEnd);

      if (!hasBindingToken(body)) {
        out += body;
      } else if (isScriptOrStyle) {
        // Untrusted data cannot be safely spliced into arbitrary JS or CSS rawtext.
        BINDING_REGEX.lastIndex = 0;
        out += body.replace(BINDING_REGEX, "");
      } else if (isRcdata) {
        BINDING_REGEX.lastIndex = 0;
        out += body.replace(BINDING_REGEX, (m) => escapeAttrText(resolveMatch(m)));
      } else {
        BINDING_REGEX.lastIndex = 0;
        out += body.replace(BINDING_REGEX, (m) => escapeAngleBrackets(resolveMatch(m)));
      }

      i = bodyEnd;
    }
  }

  return out;
};
