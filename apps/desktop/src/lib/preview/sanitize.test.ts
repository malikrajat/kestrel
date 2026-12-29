import { describe, expect, it } from "vitest";
import { renderMarkdown } from "@/lib/preview/markdown";
import {
  sandboxedHtmlDocument,
  sanitizeHtml,
  sanitizeSvg,
  svgDataUrl,
} from "@/lib/preview/sanitize";

describe("Phase 7 preview sanitization (items 7.02/7.08)", () => {
  it("strips scripts, styles, frames, forms and event handlers from HTML", () => {
    const html = sanitizeHtml(`
      <h1 onclick="steal()">Title</h1>
      <script>alert(1)</script>
      <style>@import url(https://evil.example/x.css);</style>
      <iframe src="https://evil.example"></iframe>
      <object data="javascript:alert(1)"></object>
      <form action="https://evil.example"><input value="x" /><button>Go</button></form>
      <p onmouseover="x()">Safe <strong>bold</strong> <em>em</em></p>
      <a href="javascript:alert(1)">bad link</a>
      <a href="file:///etc/passwd">file link</a>
      <a href="https://rajatmalik.dev">external link</a>
      <a href="#section">anchor</a>
      <img src="https://evil.example/pixel.png" alt="remote" />
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="inline" />
      <svg><script>alert(1)</script></svg>
    `);
    const lower = html.toLowerCase();
    for (const forbidden of [
      "<script",
      "alert(1)",
      "<style",
      "@import",
      "<iframe",
      "<object",
      "<form",
      "<input",
      "<button",
      "onclick",
      "onmouseover",
      "javascript:",
      "file://",
      "https://evil.example",
      "https://rajatmalik.dev",
      "<svg",
    ]) {
      expect(lower).not.toContain(forbidden);
    }
    expect(html).toContain("<h1>Title</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain('<a href="#section"');
    expect(html).toContain('alt="remote"');
    expect(html).not.toContain('src="https://evil.example');
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  it("allows safe external links only when explicitly enabled (Markdown flow)", () => {
    const source = `<a href="https://example.com/page">ok</a><a href="java\tscript:alert(1)">bad</a><a href="//evil.example/x">proto</a>`;
    const defaultHtml = sanitizeHtml(source);
    expect(defaultHtml).not.toContain("https://example.com");
    expect(defaultHtml).not.toContain("java");
    const markdownHtml = sanitizeHtml(source, { allowExternalLinks: true });
    expect(markdownHtml).toContain('href="https://example.com/page"');
    expect(markdownHtml).toContain('rel="noopener noreferrer nofollow"');
    expect(markdownHtml.toLowerCase()).not.toContain("javascript");
    expect(markdownHtml).not.toContain("evil.example");
  });

  it("wraps sanitized HTML in a sandboxed document with a strict CSP", () => {
    const documentHtml = sandboxedHtmlDocument(
      sanitizeHtml("<p>Hello</p><script>alert(1)</script>"),
    );
    expect(documentHtml).toContain("Content-Security-Policy");
    expect(documentHtml).toContain("default-src 'none'");
    expect(documentHtml).toContain("script-src 'none'");
    expect(documentHtml).toContain("connect-src 'none'");
    expect(documentHtml).toContain("frame-src 'none'");
    expect(documentHtml).toContain("scrollbar-width:none");
    expect(documentHtml).toContain("overflow-x:hidden");
    expect(documentHtml).toContain("<p>Hello</p>");
    expect(documentHtml).not.toContain("<script>alert(1)");
  });

  it("sanitizes SVG markup and rejects non-SVG input", () => {
    const svg = `<?xml version="1.0"?>
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="60" onload="alert(1)">
        <script>alert(2)</script>
        <foreignObject><iframe src="https://evil.example"></iframe></foreignObject>
        <style>@import url(https://evil.example/x.css);</style>
        <defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs>
        <rect onclick="x()" fill="url(#g)" style="fill:url(https://evil.example/f.svg#x)" width="100" height="60"/>
        <path d="M0 0L10 10" stroke="url(http://evil.example/x)"/>
        <use xlink:href="#shape"/>
        <use href="https://evil.example/a.svg#x"/>
        <image href="https://evil.example/pixel.png"/>
        <text x="10" y="20">Safe label</text>
      </svg>`;
    const clean = sanitizeSvg(svg);
    expect(clean).toContain("<svg");
    expect(clean).toContain("linearGradient");
    expect(clean).toContain("url(#g)");
    expect(clean).toContain("Safe label");
    expect(clean).toContain('href="#shape"');
    const lower = clean.toLowerCase();
    for (const forbidden of [
      "<script",
      "alert(",
      "onload",
      "onclick",
      "foreignobject",
      "evil.example",
      "http://evil",
      "style=",
      "<image",
      "<iframe",
      "@import",
      "javascript:",
    ]) {
      expect(lower).not.toContain(forbidden);
    }
    expect(sanitizeSvg("<html><body>nope</body></html>")).toBe("");
    expect(sanitizeSvg("<svg><rect>")).toBe("");
    const encoded = svgDataUrl(clean);
    expect(encoded.startsWith("data:image/svg+xml")).toBe(true);
    expect(decodeURIComponent(encoded)).toContain("Safe label");
  });

  it("preserves canonical SVG attribute casing", () => {
    const clean = sanitizeSvg(
      '<svg viewBox="0 0 10 10" preserveAspectRatio="xMidYMid meet"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse"><stop offset="0"/></linearGradient></defs><rect width="1" height="1"/></svg>',
    );
    expect(clean).toContain('viewBox="0 0 10 10"');
    expect(clean).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(clean).toContain('gradientUnits="userSpaceOnUse"');
  });

  it("renders Markdown safely: raw HTML escaped, remote images inert, dangerous links stripped", () => {
    const markdown = [
      "# Heading",
      "",
      "Paragraph with **bold**, *italic*, `code`, and <script>alert('x')</script> raw HTML.",
      "",
      "- item one",
      "- item two",
      "",
      "```js",
      "const x = 1 < 2;",
      "```",
      "",
      "[safe](https://rajatmalik.dev/docs)",
      "[danger](javascript:alert(1))",
      "![remote](https://evil.example/tracker.png)",
    ].join("\n");
    const html = renderMarkdown(markdown);
    expect(html).toContain("<h1>Heading</h1>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).toContain("<em>italic</em>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<li>item one</li>");
    expect(html).toContain("const x = 1 &lt; 2;");
    expect(html).toContain('href="https://rajatmalik.dev/docs"');
    expect(html).toContain("[Image: remote]");
    const lower = html.toLowerCase();
    expect(lower).not.toContain("<script");
    expect(lower).not.toContain("<img");
    expect(lower).not.toContain("evil.example");
    expect(lower).not.toContain("javascript:");
    // Raw HTML appears escaped as text, not as markup.
    expect(html).toContain("&lt;script&gt;");
  });
});
