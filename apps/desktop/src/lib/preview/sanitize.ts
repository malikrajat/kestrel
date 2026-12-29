// Phase 7 preview sanitization (items 7.02/7.08): strict HTML/SVG allowlist
// sanitizers plus the sandboxed iframe document wrapper. All previews render
// with scripts disabled, remote resources blocked and no event handlers.

const HTML_ALLOWED_TAGS = new Set([
  "p",
  "div",
  "span",
  "br",
  "hr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "del",
  "ins",
  "blockquote",
  "pre",
  "code",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "caption",
  "a",
  "img",
  "figure",
  "figcaption",
  "dl",
  "dt",
  "dd",
  "sup",
  "sub",
  "kbd",
  "samp",
  "mark",
  "small",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "aside",
  "nav",
  "details",
  "summary",
]);

const HTML_DROPPED_CONTENT_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "svg",
  "math",
  "template",
  "noscript",
  "form",
  "textarea",
  "select",
  "button",
  "link",
  "meta",
  "base",
  "audio",
  "video",
  "canvas",
  "applet",
  "frame",
  "frameset",
]);

const HTML_GLOBAL_ATTRS = new Set(["title", "lang", "dir", "role", "aria-label"]);
const HTML_TAG_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href"]),
  img: new Set(["src", "alt", "width", "height"]),
  td: new Set(["colspan", "rowspan"]),
  th: new Set(["colspan", "rowspan", "scope"]),
  ol: new Set(["start", "type"]),
  li: new Set(["value"]),
  details: new Set(["open"]),
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function normalizeUrl(value: string): string {
  // Strip ASCII control characters and surrounding whitespace used to smuggle
  // `java\tscript:` / ` javascript:` payloads.
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f) continue;
    out += ch;
  }
  return out.trim();
}

function isSafeLinkUrl(value: string, allowExternalLinks: boolean): boolean {
  const normalized = normalizeUrl(value).toLowerCase();
  if (!normalized) return false;
  if (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("data:") ||
    normalized.startsWith("file:") ||
    normalized.startsWith("vbscript:")
  ) {
    return false;
  }
  if (!allowExternalLinks) {
    return normalized.startsWith("#");
  }
  if (normalized.startsWith("#")) return true;
  if (normalized.startsWith("mailto:")) return true;
  return /^https?:\/\/[^\s]+$/i.test(normalized);
}

function isSafeImageSrc(value: string): boolean {
  const normalized = normalizeUrl(value).toLowerCase();
  return /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,[a-z0-9+/=]+$/.test(normalized);
}

function serializeHtmlNode(node: Node, allowExternalLinks: boolean): string {
  if (node.nodeType === 3) {
    return escapeHtml(node.textContent ?? "");
  }
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const tag = element.tagName.toLowerCase();
  if (HTML_DROPPED_CONTENT_TAGS.has(tag)) return "";
  const children = Array.from(element.childNodes)
    .map((child) => serializeHtmlNode(child, allowExternalLinks))
    .join("");
  if (!HTML_ALLOWED_TAGS.has(tag)) {
    return children;
  }
  const allowed = HTML_TAG_ATTRS[tag];
  const attrs: string[] = [];
  for (const attr of Array.from(element.attributes)) {
    const name = attr.name.toLowerCase();
    if (name.startsWith("on") || name === "style" || name === "srcset" || name === "formaction") {
      continue;
    }
    const permitted = HTML_GLOBAL_ATTRS.has(name) || (allowed ? allowed.has(name) : false);
    if (!permitted) continue;
    if (name === "href") {
      if (!isSafeLinkUrl(attr.value, allowExternalLinks)) continue;
      attrs.push(`href="${escapeHtml(normalizeUrl(attr.value))}"`);
      attrs.push('rel="noopener noreferrer nofollow"');
      continue;
    }
    if (name === "src") {
      if (!isSafeImageSrc(attr.value)) continue;
      attrs.push(`src="${escapeHtml(normalizeUrl(attr.value))}"`);
      continue;
    }
    attrs.push(`${name}="${escapeHtml(attr.value)}"`);
  }
  const attrText = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  if (tag === "br" || tag === "hr" || tag === "img") {
    return `<${tag}${attrText}>`;
  }
  return `<${tag}${attrText}>${children}</${tag}>`;
}

export interface SanitizeHtmlOptions {
  /** Allow http/https/mailto links (used for Markdown; clicks are intercepted in the UI). */
  allowExternalLinks?: boolean;
}

/** Sanitizes untrusted HTML into a strict allowlist subset. */
export function sanitizeHtml(input: string, options: SanitizeHtmlOptions = {}): string {
  if (!input) return "";
  const allowExternalLinks = options.allowExternalLinks === true;
  const parser = new DOMParser();
  const document = parser.parseFromString(`<!doctype html><body>${input}</body>`, "text/html");
  const body = document.body;
  if (!body) return "";
  return Array.from(body.childNodes)
    .map((child) => serializeHtmlNode(child, allowExternalLinks))
    .join("");
}

const SVG_ALLOWED_TAGS = new Set([
  "svg",
  "g",
  "defs",
  "title",
  "desc",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "lineargradient",
  "radialgradient",
  "stop",
  "clippath",
  "mask",
  "pattern",
  "symbol",
  "use",
  "marker",
]);
const SVG_ALLOWED_ATTRS = new Set([
  "id",
  "class",
  "width",
  "height",
  "viewbox",
  "preserveaspectratio",
  "version",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "dx",
  "dy",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "opacity",
  "transform",
  "text-anchor",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "offset",
  "stop-color",
  "stop-opacity",
  "gradientunits",
  "gradienttransform",
  "patternunits",
  "clip-path",
  "mask",
  "href",
  "xlink:href",
  "role",
  "aria-label",
]);
const SVG_CANONICAL: Record<string, string> = {
  lineargradient: "linearGradient",
  radialgradient: "radialGradient",
  clippath: "clipPath",
};
const SVG_ATTR_CANONICAL: Record<string, string> = {
  viewbox: "viewBox",
  preserveaspectratio: "preserveAspectRatio",
  gradientunits: "gradientUnits",
  gradienttransform: "gradientTransform",
  patternunits: "patternUnits",
};
const SVG_DROPPED_CONTENT = new Set([
  "script",
  "foreignobject",
  "style",
  "iframe",
  "object",
  "embed",
  "audio",
  "video",
  "image",
  "animate",
  "animatemotion",
  "animatetransform",
  "set",
]);

function isSafeSvgValue(name: string, value: string): boolean {
  const lowerName = name.toLowerCase();
  if (lowerName.startsWith("on") || lowerName === "style") return false;
  if (lowerName === "href" || lowerName === "xlink:href") {
    return /^#[A-Za-z0-9_.:-]+$/.test(value.trim());
  }
  const lower = value.toLowerCase();
  if (
    lower.includes("javascript:") ||
    lower.includes("vbscript:") ||
    lower.includes("data:") ||
    lower.includes("file:") ||
    lower.includes("http:") ||
    lower.includes("https:") ||
    lower.includes("//") ||
    lower.includes("@import") ||
    lower.includes("expression(")
  ) {
    return false;
  }
  const urlPattern = /url\(([^)]*)\)/g;
  let match = urlPattern.exec(lower);
  while (match) {
    const target = (match[1] ?? "").trim().replace(/^['"]|['"]$/g, "");
    if (!target.startsWith("#")) return false;
    match = urlPattern.exec(lower);
  }
  return true;
}

function serializeSvgNode(node: Node): string {
  if (node.nodeType === 3) return escapeHtml(node.textContent ?? "");
  if (node.nodeType !== 1) return "";
  const element = node as Element;
  const rawName = element.tagName.toLowerCase();
  if (SVG_DROPPED_CONTENT.has(rawName)) return "";
  const children = Array.from(element.childNodes).map(serializeSvgNode).join("");
  if (!SVG_ALLOWED_TAGS.has(rawName)) return children;
  const tag = SVG_CANONICAL[rawName] ?? rawName;
  const attrs: string[] = [];
  for (const attr of Array.from(element.attributes)) {
    const lower = attr.name.toLowerCase();
    if (!SVG_ALLOWED_ATTRS.has(lower)) continue;
    if (!isSafeSvgValue(lower, attr.value)) continue;
    attrs.push(`${SVG_ATTR_CANONICAL[lower] ?? lower}="${escapeHtml(attr.value)}"`);
  }
  if (rawName === "svg") {
    attrs.unshift('xmlns="http://www.w3.org/2000/svg"');
  }
  const attrText = attrs.length > 0 ? ` ${attrs.join(" ")}` : "";
  return `<${tag}${attrText}>${children}</${tag}>`;
}

/** Sanitizes an SVG document via XML parsing and a strict element allowlist. */
export function sanitizeSvg(input: string): string {
  if (!input || input.length > 2 * 1024 * 1024) return "";
  const parser = new DOMParser();
  const document = parser.parseFromString(input, "image/svg+xml");
  if (document.getElementsByTagName("parsererror").length > 0) return "";
  const root = document.documentElement;
  if (root?.tagName.toLowerCase() !== "svg") return "";
  return serializeSvgNode(root);
}

export function svgDataUrl(sanitizedSvg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sanitizedSvg)}`;
}

/** Wraps sanitized HTML in a sandbox-ready document with a strict CSP. */
export function sandboxedHtmlDocument(sanitized: string): string {
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'none'; object-src 'none'; img-src data:; media-src 'none'; frame-src 'none'; connect-src 'none'; font-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">",
    "<style>",
    "html,body{margin:0;padding:0;max-width:100%;overflow-x:hidden;background:transparent;color:#1f2937;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:14px;line-height:1.5;word-wrap:break-word;overflow-wrap:anywhere;scrollbar-width:none;-ms-overflow-style:none}",
    "html::-webkit-scrollbar,body::-webkit-scrollbar{width:0;height:0;display:none}",
    "body{padding:4px 6px}",
    "*{max-width:100%;box-sizing:border-box}",
    "pre{white-space:pre-wrap;overflow-x:hidden;overflow-wrap:anywhere;word-break:break-word;font-family:ui-monospace,Consolas,monospace}",
    "code{overflow-wrap:anywhere;word-break:break-word}",
    "img{max-width:100%;height:auto}",
    "table{width:100%;table-layout:fixed;border-collapse:collapse}",
    "td,th{border:1px solid #cbd5e1;padding:4px 8px;overflow-wrap:anywhere;word-break:break-word}",
    "</style>",
    "</head><body>",
    sanitized,
    "</body></html>",
  ].join("");
}
