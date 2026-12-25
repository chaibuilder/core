// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { applyBindingToBlockProps } from "./apply-binding";
import { resolveStringBinding, sanitizeRawBindingValue } from "./binding-engine";
import { isSafeUrl } from "./raw-html-binding";

const parseHtml = (html: string): HTMLDivElement => {
  const container = document.createElement("div");
  container.innerHTML = html;
  return container;
};

const resolveRaw = (template: string, data: Record<string, any>, prop = "htmlCode"): string =>
  resolveStringBinding(template, data, -1, "", prop);

describe("GHSA-hcxq-rgg4-6455: context-aware raw-HTML binding sanitization", () => {
  describe("advisory PoCs and attribute breakout neutralization", () => {
    it("neutralizes double-quoted attribute breakout in <img src> across all raw-HTML props", () => {
      const payload = 'x" onerror="alert(document.cookie)';
      for (const prop of ["content", "htmlCode", "icon", "scripts"]) {
        const html = resolveRaw('<img src="{{ item.image }}">', { item: { image: payload } }, prop);
        const root = parseHtml(html);
        const img = root.querySelector("img");
        expect(img, `prop=${prop}`).not.toBeNull();
        expect(img?.getAttribute("onerror"), `prop=${prop}`).toBeNull();
        expect(img?.getAttribute("src"), `prop=${prop}`).toBe(payload);
        expect(img?.attributes.length, `prop=${prop}`).toBe(1);
      }
    });

    it("neutralizes single-quoted attribute breakout", () => {
      const payload = "x' onerror='alert(1)";
      const html = resolveRaw("<img src='{{ item.image }}'>", { item: { image: payload } });
      const img = parseHtml(html).querySelector("img");
      expect(img).not.toBeNull();
      expect(img?.getAttribute("onerror")).toBeNull();
      expect(img?.getAttribute("src")).toBe(payload);
      expect(img?.attributes.length).toBe(1);
    });

    it("quotes and neutralizes unquoted attribute breakout (spaces, tabs, slashes, angle brackets)", () => {
      const payloads = [
        "x onerror=alert(1)",
        "x\tonerror=alert(1)",
        "x\nonerror=alert(1)",
        "x/onerror=alert(1)",
        "x><script>alert(1)</script>",
        "x`onerror=alert(1)",
      ];
      for (const payload of payloads) {
        const html = resolveRaw("<img src={{ item.image }}>", { item: { image: payload } });
        const root = parseHtml(html);
        const img = root.querySelector("img");
        expect(img).not.toBeNull();
        expect(img?.getAttribute("onerror")).toBeNull();
        expect(root.querySelector("script")).toBeNull();
        expect(img?.attributes.length).toBe(1);
      }
    });

    it("neutralizes tag-closing breakout from inside a quoted attribute", () => {
      const payload = 'https://example.com/a"><script>alert(1)</script><img src="x';
      const html = resolveRaw('<a href="{{ item.url }}">Click</a>', { item: { url: payload } });
      const root = parseHtml(html);
      expect(root.querySelector("script")).toBeNull();
      expect(root.querySelector("img")).toBeNull();
      const link = root.querySelector("a");
      expect(link?.getAttribute("href")).toBe(payload);
    });

    it("neutralizes attribute breakout in non-URL attributes (title, alt, class, data-*)", () => {
      const payload = '" onmouseover="alert(1)" data-pwn="1';
      const html = resolveRaw('<div title="{{ item.title }}" data-id="{{ item.title }}">hi</div>', {
        item: { title: payload },
      });
      const div = parseHtml(html).querySelector("div");
      expect(div?.getAttribute("onmouseover")).toBeNull();
      expect(div?.getAttribute("data-pwn")).toBeNull();
      expect(div?.getAttribute("title")).toBe(payload);
      expect(div?.getAttribute("data-id")).toBe(payload);
    });

    it("handles > inside preceding static attributes without losing attribute context", () => {
      const html = resolveRaw('<div data-expr="a > b" title="{{ item.title }}">ok</div>', {
        item: { title: '" onclick="alert(1)' },
      });
      const div = parseHtml(html).querySelector("div");
      expect(div?.getAttribute("data-expr")).toBe("a > b");
      expect(div?.getAttribute("onclick")).toBeNull();
      expect(div?.getAttribute("title")).toBe('" onclick="alert(1)');
    });

    it("handles slash-separated attributes like <img/src=...> per HTML5", () => {
      const html = resolveRaw('<img/src="{{ item.image }}">', {
        item: { image: 'x" onerror="alert(1)' },
      });
      const img = parseHtml(html).querySelector("img");
      expect(img?.getAttribute("onerror")).toBeNull();
      expect(img?.getAttribute("src")).toBe('x" onerror="alert(1)');
    });
  });

  describe("URL scheme filtering across attributes and obfuscations", () => {
    const dangerousUrls = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "  javascript:alert(1)",
      "\t\n\rjavascript:alert(1)",
      "java\tscript:alert(1)",
      "java\nscript:alert(1)",
      "java\rscript:alert(1)",
      "\u0001javascript:alert(1)",
      "\u0000javascript:alert(1)",
      "&#106;avascript:alert(1)",
      "&#0000106;avascript:alert(1)",
      "&#106avascript:alert(1)",
      "&#x6a;avascript:alert(1)",
      "&#x6Aavascript:alert(1)",
      "java&#x09;script:alert(1)",
      "javascript&colon;alert(1)",
      "java&Tab;script:alert(1)",
      "java&NewLine;script:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+",
      "blob:https://example.com/1234",
      "file:///etc/passwd",
    ];

    it.each(dangerousUrls)("blocks dangerous URL %j in <a href>", (url) => {
      const html = resolveRaw('<a href="{{ item.url }}">Click</a>', { item: { url } });
      const link = parseHtml(html).querySelector("a");
      expect(link).not.toBeNull();
      expect(link?.getAttribute("href")).toBe("");
    });

    it("blocks split-scheme payloads across static text and multiple bindings", () => {
      expect(
        parseHtml(resolveRaw('<a href="java{{ item.rest }}">x</a>', { item: { rest: "script:alert(1)" } }))
          .querySelector("a")
          ?.getAttribute("href"),
      ).toBe("");

      expect(
        parseHtml(resolveRaw('<a href="{{ item.a }}{{ item.b }}">x</a>', { item: { a: "java", b: "script:alert(1)" } }))
          .querySelector("a")
          ?.getAttribute("href"),
      ).toBe("");

      expect(
        parseHtml(resolveRaw('<a href="&#106;{{ item.rest }}">x</a>', { item: { rest: "avascript:alert(1)" } }))
          .querySelector("a")
          ?.getAttribute("href"),
      ).toBe("");

      expect(
        parseHtml(resolveRaw('<a href="   {{ item.url }}">x</a>', { item: { url: "javascript:alert(1)" } }))
          .querySelector("a")
          ?.getAttribute("href"),
      ).toBe("");
    });

    it("blocks dangerous schemes in src, action, formaction, poster, data, xlink:href, srcset, ping, and meta refresh", () => {
      const cases = [
        { tmpl: '<img src="{{ u }}">', sel: "img", attr: "src" },
        { tmpl: '<iframe src="{{ u }}"></iframe>', sel: "iframe", attr: "src" },
        { tmpl: '<form action="{{ u }}"></form>', sel: "form", attr: "action" },
        { tmpl: '<button formaction="{{ u }}">Go</button>', sel: "button", attr: "formaction" },
        { tmpl: '<video poster="{{ u }}"></video>', sel: "video", attr: "poster" },
        { tmpl: '<object data="{{ u }}"></object>', sel: "object", attr: "data" },
        { tmpl: '<svg><a xlink:href="{{ u }}">x</a></svg>', sel: "a", attr: "xlink:href" },
        { tmpl: '<a ping="{{ u }}">x</a>', sel: "a", attr: "ping" },
        { tmpl: '<meta http-equiv="refresh" content="0;url={{ u }}">', sel: "meta", attr: "content" },
      ];
      for (const { tmpl, sel, attr } of cases) {
        const html = resolveRaw(tmpl, { u: "javascript:alert(1)" });
        const el = parseHtml(html).querySelector(sel);
        expect(el?.getAttribute(attr), `${tmpl}`).toBe("");
      }
    });

    it("filters unsafe candidates out of srcset while preserving safe ones", () => {
      const html = resolveRaw('<img srcset="{{ a }} 1x, {{ b }} 2x">', {
        a: "javascript:alert(1)",
        b: "https://cdn.example.com/photo@2x.jpg",
      });
      const img = parseHtml(html).querySelector("img");
      expect(img?.getAttribute("srcset")).toBe("https://cdn.example.com/photo@2x.jpg 2x");

      const dataHtml = resolveRaw('<img srcset="{{ a }} 1x, {{ b }} 2x">', {
        a: "data:image/png;base64,iVBORw0KGgo=",
        b: "data:image/svg+xml;base64,PHN2Zy8+",
      });
      expect(parseHtml(dataHtml).querySelector("img")?.getAttribute("srcset")).toBe(
        "data:image/png;base64,iVBORw0KGgo= 1x",
      );
    });

    it("preserves safe absolute, relative, mailto, tel, and raster data URLs without double-encoding", () => {
      const safeUrls = [
        "https://example.com/path?a=1&b=2",
        "HTTPS://EXAMPLE.COM/photo.jpg",
        "http://example.com/a",
        "mailto:hello@example.com",
        "tel:+1-555-0100",
        "/images/hero.webp",
        "./local.png",
        "../parent.png",
        "#section-2",
        "?tab=reviews&page=2",
        "images/cat.jpg",
        "data:image/png;base64,iVBORw0KGgo=",
        "data:image/webp;base64,UklGRh4=",
      ];
      for (const url of safeUrls) {
        expect(isSafeUrl(url)).toBe(true);
        const html = resolveRaw('<a href="{{ u }}">link</a>', { u: url });
        expect(parseHtml(html).querySelector("a")?.getAttribute("href")).toBe(url);
      }

      // Existing entities in static parts are not double-encoded.
      const mixed = resolveRaw('<a href="https://example.com/s?a=1&amp;b={{ b }}">link</a>', { b: "2&c=3" });
      expect(parseHtml(mixed).querySelector("a")?.getAttribute("href")).toBe("https://example.com/s?a=1&b=2&c=3");
    });
  });

  describe("executable attributes, styles, tag/attr names, scripts, and comments", () => {
    it("drops inline event handlers (on*) and srcdoc when they contain bindings", () => {
      const btnHtml = resolveRaw(`<button onclick="track('{{ item.id }}')">Save</button>`, {
        item: { id: "');alert(1)//" },
      });
      const btn = parseHtml(btnHtml).querySelector("button");
      expect(btn).not.toBeNull();
      expect(btn?.getAttribute("onclick")).toBeNull();
      expect(btn?.textContent).toBe("Save");

      const iframeHtml = resolveRaw('<iframe srcdoc="{{ item.html }}"></iframe>', {
        item: { html: "<script>alert(1)</script>" },
      });
      const iframe = parseHtml(iframeHtml).querySelector("iframe");
      expect(iframe?.getAttribute("srcdoc")).toBeNull();
    });

    it("drops bound src on <script>, bound href on <base>, and bound SVG animation targets", () => {
      const scriptHtml = resolveRaw('<script src="{{ item.src }}"></script>', {
        item: { src: "https://evil.com/pwn.js" },
      });
      expect(scriptHtml).toBe("<script></script>");

      const baseHtml = resolveRaw('<base href="{{ item.base }}">', {
        item: { base: "https://evil.com/" },
      });
      expect(baseHtml).toBe("<base>");

      const svgAnimHtml = resolveRaw(
        '<svg><a href="#"><set attributeName="href" to="{{ item.url }}"></set></a></svg>',
        { item: { url: "javascript:alert(1)" } },
      );
      expect(parseHtml(svgAnimHtml).querySelector("set")?.getAttribute("to")).toBeNull();
    });

    it("sanitizes bound style attributes and blocks CSS escape / expression / unsafe url() attacks", () => {
      const safe = resolveRaw('<div style="color: {{ c }}; background-image: url(&quot;{{ bg }}&quot;)">x</div>', {
        c: "#ff0000",
        bg: "https://cdn.example.com/photo(1).png",
      });
      const safeDiv = parseHtml(safe).querySelector("div");
      expect(safeDiv?.getAttribute("style")).toContain("color:#ff0000");
      expect(safeDiv?.getAttribute("style")).toContain("https://cdn.example.com/photo(1).png");

      const dangerousStyles = [
        "background: url(javascript:alert(1))",
        "background-image: url(\\6a avascript:alert(1))",
        "background-image: url(data:text/html,<script>alert(1)</script>)",
        "width: expression(alert(1))",
        "behavior: url(xss.htc)",
        "-moz-binding: url(https://evil.com/x.xml#xss)",
      ];
      for (const s of dangerousStyles) {
        const html = resolveRaw('<div style="{{ s }}">x</div>', { s });
        expect(parseHtml(html).querySelector("div")?.getAttribute("style"), s).toBe("");
      }

      // Quote breakout in style attribute cannot add event handlers.
      const breakout = resolveRaw('<div style="color: {{ c }}">x</div>', { c: 'red" onmouseover="alert(1)' });
      const div = parseHtml(breakout).querySelector("div");
      expect(div?.getAttribute("onmouseover")).toBeNull();
    });

    it("neutralizes bindings in tag names and attribute names", () => {
      const tagHtml = resolveRaw("<{{ tag }}>alert(1)</{{ tag }}>", { tag: "script" });
      expect(parseHtml(tagHtml).querySelector("script")).toBeNull();

      const attrHtml = resolveRaw("<div {{ attr }}>hi</div>", { attr: 'onclick="alert(1)"' });
      const div = parseHtml(attrHtml).querySelector("div");
      expect(div?.getAttribute("onclick")).toBeNull();
      expect(div?.textContent).toBe("hi");

      const splitAttrHtml = resolveRaw('<div on{{ ev }}="alert(1)">hi</div>', { ev: "click" });
      expect(parseHtml(splitAttrHtml).querySelector("div")?.getAttribute("onclick")).toBeNull();
    });

    it("neutralizes bindings inside <script> and <style> bodies while leaving static scripts/styles untouched", () => {
      const scriptWithBinding = resolveRaw('<script>const id = "{{ id }}";</script>', {
        id: '"; alert(1); //',
      });
      expect(scriptWithBinding).toBe('<script>const id = "";</script>');

      const scriptBreakout = resolveRaw('<script>const id = "{{ id }}";</script>', {
        id: "</script><img src=x onerror=alert(1)>",
      });
      expect(scriptBreakout).toBe('<script>const id = "";</script>');

      const styleBreakout = resolveRaw("<style>.x { color: {{ c }}; }</style>", {
        c: "</style><script>alert(1)</script>",
      });
      expect(styleBreakout).toBe("<style>.x { color: ; }</style>");

      // Static <script> and <style> without bindings remain verbatim.
      const staticScript = resolveRaw(
        '<script src="https://cdn.example.com/lib.js"></script><script>window.ok = true;</script><p>{{ name }}</p>',
        { name: "Ada" },
        "scripts",
      );
      expect(staticScript).toBe(
        '<script src="https://cdn.example.com/lib.js"></script><script>window.ok = true;</script><p>Ada</p>',
      );
    });

    it("neutralizes bindings inside HTML comments and RCDATA (<textarea>, <title>)", () => {
      const comment = resolveRaw("<!-- note: {{ note }} --><p>ok</p>", {
        note: "--><script>alert(1)</script><!--",
      });
      expect(parseHtml(comment).querySelector("script")).toBeNull();
      expect(parseHtml(comment).querySelector("p")?.textContent).toBe("ok");

      const bangComment = resolveRaw("<!-- {{ note }} -->", {
        note: "--!><img src=x onerror=alert(1)>",
      });
      expect(parseHtml(bangComment).querySelector("img")).toBeNull();

      const textarea = resolveRaw("<textarea>{{ bio }}</textarea>", {
        bio: "</textarea><script>alert(1)</script>",
      });
      const taRoot = parseHtml(textarea);
      expect(taRoot.querySelector("script")).toBeNull();
      expect(taRoot.querySelector("textarea")?.value).toBe("</textarea><script>alert(1)</script>");

      const title = resolveRaw("<title>{{ t }}</title>", {
        t: "</title><script>alert(1)</script>",
      });
      expect(parseHtml(title).querySelector("script")).toBeNull();
    });

    it("hardens sanitizeRawBindingValue against SVG data URIs and CSS escape URLs", () => {
      expect(sanitizeRawBindingValue('<a href="data:image/svg+xml,<svg onload=alert(1)>">x</a>')).not.toContain(
        "data:image/svg+xml",
      );
      expect(
        sanitizeRawBindingValue('<span style="background-image: url(\\6a avascript:alert(1))">x</span>'),
      ).not.toContain("avascript");
    });

    it("keeps safe text/rich-text bindings working alongside bound attributes on the same element", () => {
      const html = resolveRaw(
        '<a href="{{ item.url }}" title="{{ item.title }}" class="btn">{{ item.label }}</a>',
        {
          item: {
            url: "https://example.com/post?a=1&b=2",
            title: 'Read "Post" & More',
            label: "<strong>Read now</strong><script>alert(1)</script>",
          },
        },
        "content",
      );
      const root = parseHtml(html);
      const a = root.querySelector("a");
      expect(a?.getAttribute("href")).toBe("https://example.com/post?a=1&b=2");
      expect(a?.getAttribute("title")).toBe('Read "Post" & More');
      expect(a?.getAttribute("class")).toBe("btn");
      expect(a?.querySelector("strong")?.textContent).toBe("Read now");
      expect(root.querySelector("script")).toBeNull();
    });

    it("neutralizes unclosed tags/quotes, iframe rawtext breakouts, and second-order bindings", () => {
      const unclosedTag = resolveRaw('<img src="{{ item.image }}"', {
        item: { image: 'x" onerror="alert(1)' },
      });
      expect(unclosedTag).toBe('<img src="x&quot; onerror=&quot;alert(1)"');

      const unclosedQuote = resolveRaw('<img src="{{ item.image }}', {
        item: { image: 'x" onerror="alert(1)' },
      });
      expect(unclosedQuote).toBe('<img src="x&quot; onerror=&quot;alert(1)"');

      const iframeRawtext = resolveRaw("<iframe>{{ item.fallback }}</iframe>", {
        item: { fallback: "</iframe><script>alert(1)</script>" },
      });
      expect(parseHtml(iframeRawtext).querySelector("script")).toBeNull();

      const secondOrder = resolveRaw('<a href="{{ item.a }}">x</a>', {
        item: { a: "{{ item.b }}", b: "javascript:alert(1)" },
      });
      expect(parseHtml(secondOrder).querySelector("a")?.getAttribute("href")).toBe("{{ item.b }}");

      const safeRefresh = resolveRaw('<meta http-equiv="refresh" content="0;url=https://example.com/{{ slug }}">', {
        slug: "welcome",
      });
      expect(parseHtml(safeRefresh).querySelector("meta")?.getAttribute("content")).toBe(
        "0;url=https://example.com/welcome",
      );
    });

    it("preserves author static attributes untouched when bindings only appear in sibling attributes", () => {
      const html = resolveRaw('<button onclick="window.save()" data-label="{{ item.label }}">Go</button>', {
        item: { label: 'A "B" <C>' },
      });
      const btn = parseHtml(html).querySelector("button");
      expect(btn?.getAttribute("onclick")).toBe("window.save()");
      expect(btn?.getAttribute("data-label")).toBe('A "B" <C>');
    });

    it("protects RichText and CustomHTML blocks end-to-end via applyBindingToBlockProps", () => {
      const richText = applyBindingToBlockProps(
        {
          _id: "rt-1",
          _type: "RichText",
          content: '<p><a href="{{ item.url }}">Link</a><img src="{{ item.image }}"></p>',
        },
        {
          item: {
            url: "javascript:alert(1)",
            image: 'x" onerror="alert(document.cookie)',
          },
        },
        { index: -1, key: "" },
      );
      const rtRoot = parseHtml(richText.content);
      expect(rtRoot.querySelector("a")?.getAttribute("href")).toBe("");
      expect(rtRoot.querySelector("img")?.getAttribute("onerror")).toBeNull();

      const customHtml = applyBindingToBlockProps(
        {
          _id: "ch-1",
          _type: "CustomHTML",
          htmlCode: '<img src="{{ item.image }}" alt="{{ item.alt }}">',
        },
        {
          item: {
            image: 'x" onerror="alert(document.cookie)',
            alt: 'A "quote" & <tag>',
          },
        },
        { index: -1, key: "" },
      );
      const chRoot = parseHtml(customHtml.htmlCode);
      expect(chRoot.querySelector("img")?.getAttribute("onerror")).toBeNull();
      expect(chRoot.querySelector("img")?.getAttribute("alt")).toBe('A "quote" & <tag>');
    });
  });
});
