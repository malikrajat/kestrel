//! Defensive SVG sanitization for previews (item 7.02/7.08).
//!
//! SVG is rendered inside `<img>` / sandboxed contexts on the frontend, but we
//! still strip scripts, event handlers, foreignObject, animation elements,
//! external references and dangerous URLs before the document ever leaves the
//! backend. The sanitizer is a bounded tokenizer (no XML entity expansion, no
//! network access, no script execution).

const MAX_SVG_BYTES: usize = 2 * 1024 * 1024;

const ALLOWED_TAGS: &[&str] = &[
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
];

const DROPPED_CONTENT_TAGS: &[&str] = &[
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
    "handler",
    "listener",
];

const ALLOWED_ATTRS: &[&str] = &[
    "id",
    "class",
    "width",
    "height",
    "viewbox",
    "preserveaspectratio",
    "version",
    "xmlns",
    "xmlns:xlink",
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
    "stroke-dashoffset",
    "stroke-miterlimit",
    "opacity",
    "transform",
    "text-anchor",
    "dominant-baseline",
    "font-family",
    "font-size",
    "font-weight",
    "font-style",
    "letter-spacing",
    "text-decoration",
    "offset",
    "stop-color",
    "stop-opacity",
    "gradientunits",
    "gradienttransform",
    "patternunits",
    "patterntransform",
    "clip-path",
    "clip-rule",
    "mask",
    "marker-start",
    "marker-mid",
    "marker-end",
    "markerwidth",
    "markerheight",
    "refx",
    "refy",
    "orient",
    "href",
    "xlink:href",
    "role",
    "aria-label",
];

fn canonical_tag(name: &str) -> Option<String> {
    let lower = name.to_ascii_lowercase();
    if !ALLOWED_TAGS.contains(&lower.as_str()) {
        return None;
    }
    Some(match lower.as_str() {
        "lineargradient" => "linearGradient".to_string(),
        "radialgradient" => "radialGradient".to_string(),
        "clippath" => "clipPath".to_string(),
        "foreignobject" => "foreignObject".to_string(),
        other => other.to_string(),
    })
}

fn escape_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn is_safe_href(value: &str) -> bool {
    let trimmed = value.trim();
    trimmed.starts_with('#')
        && trimmed.len() > 1
        && trimmed[1..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

fn is_safe_url_value(value: &str) -> bool {
    let lower = value.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    if lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("data:")
        || lower.contains("file:")
        || lower.contains("expression(")
        || lower.contains("@import")
        || lower.contains("http:")
        || lower.contains("https:")
        || lower.contains("//")
    {
        return false;
    }
    // Allow `url(#local-id)` only; reject any other url(...) reference.
    let mut rest = lower.as_str();
    while let Some(index) = rest.find("url(") {
        let after = &rest[index + 4..];
        let Some(end) = after.find(')') else {
            return false;
        };
        let target = after[..end].trim().trim_matches(|c| c == '\'' || c == '"');
        if !target.starts_with('#') {
            return false;
        }
        rest = &after[end + 1..];
    }
    true
}

fn is_safe_attr(name: &str, value: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("on") {
        return false;
    }
    if lower == "href" || lower == "xlink:href" {
        return is_safe_href(value);
    }
    if lower == "xmlns" || lower == "xmlns:xlink" {
        return value.trim().starts_with("http://www.w3.org/");
    }
    if lower == "style" {
        return false;
    }
    if ALLOWED_ATTRS.contains(&lower.as_str()) {
        return is_safe_url_value(value);
    }
    false
}

fn find_tag_end(bytes: &[u8], start: usize) -> Option<usize> {
    let mut quote: Option<u8> = None;
    let mut index = start;
    while index < bytes.len() {
        let byte = bytes[index];
        match quote {
            Some(q) if byte == q => quote = None,
            Some(_) => {}
            None if byte == b'"' || byte == b'\'' => quote = Some(byte),
            None if byte == b'>' => return Some(index),
            _ => {}
        }
        index += 1;
    }
    None
}

fn skip_dropped_block(input: &str, tag_lower: &str, after_tag: usize, self_closing: bool) -> usize {
    if self_closing {
        return after_tag;
    }
    // Find the matching closing tag (case-insensitive). Nested blocks of the
    // same name are rare; a simple depth counter handles them safely.
    let lower = input.to_ascii_lowercase();
    let open = format!("<{tag_lower}");
    let close = format!("</{tag_lower}");
    let mut depth = 1usize;
    let mut cursor = after_tag;
    while cursor < lower.len() {
        let next_open = lower[cursor..].find(&open).map(|p| cursor + p);
        let next_close = lower[cursor..].find(&close).map(|p| cursor + p);
        match (next_open, next_close) {
            (_, None) => return input.len(),
            (Some(o), Some(c)) if o < c => {
                if let Some(end) = find_tag_end(lower.as_bytes(), o + 1) {
                    let is_self = lower[..end].trim_end().ends_with('/');
                    if !is_self {
                        depth += 1;
                    }
                    cursor = end + 1;
                } else {
                    return input.len();
                }
            }
            (_, Some(c)) => {
                if let Some(end) = find_tag_end(lower.as_bytes(), c + 1) {
                    depth = depth.saturating_sub(1);
                    cursor = end + 1;
                    if depth == 0 {
                        return cursor;
                    }
                } else {
                    return input.len();
                }
            }
        }
    }
    input.len()
}

fn parse_attrs(raw: &str) -> Vec<(String, Option<String>)> {
    let mut attrs = Vec::new();
    let bytes = raw.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() {
            break;
        }
        if bytes[index] == b'/' {
            index += 1;
            continue;
        }
        let name_start = index;
        while index < bytes.len()
            && !bytes[index].is_ascii_whitespace()
            && bytes[index] != b'='
            && bytes[index] != b'/'
            && bytes[index] != b'>'
        {
            index += 1;
        }
        if index == name_start {
            index += 1;
            continue;
        }
        let name = raw[name_start..index].to_string();
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        let mut value: Option<String> = None;
        if index < bytes.len() && bytes[index] == b'=' {
            index += 1;
            while index < bytes.len() && bytes[index].is_ascii_whitespace() {
                index += 1;
            }
            if index < bytes.len() && (bytes[index] == b'"' || bytes[index] == b'\'') {
                let quote = bytes[index];
                index += 1;
                let value_start = index;
                while index < bytes.len() && bytes[index] != quote {
                    index += 1;
                }
                value = Some(raw[value_start..index].to_string());
                if index < bytes.len() {
                    index += 1;
                }
            } else {
                let value_start = index;
                while index < bytes.len()
                    && !bytes[index].is_ascii_whitespace()
                    && bytes[index] != b'>'
                {
                    index += 1;
                }
                value = Some(raw[value_start..index].to_string());
            }
        }
        attrs.push((name, value));
    }
    attrs
}

/// Sanitizes SVG markup. Returns an empty string when the input is not an SVG
/// document or exceeds the bounded input limit.
pub fn sanitize_svg(input: &str) -> String {
    if input.len() > MAX_SVG_BYTES {
        return String::new();
    }
    let trimmed = input.trim_start_matches('\u{feff}').trim_start();
    let mut out = String::with_capacity(input.len().min(MAX_SVG_BYTES));
    let bytes = trimmed.as_bytes();
    let mut index = 0usize;
    let mut root_seen = false;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            let next = trimmed[index..]
                .find('<')
                .map(|p| index + p)
                .unwrap_or(trimmed.len());
            if root_seen {
                out.push_str(&trimmed[index..next]);
            }
            index = next;
            continue;
        }
        if trimmed[index..].starts_with("<!--") {
            index = trimmed[index + 4..]
                .find("-->")
                .map(|p| index + 4 + p + 3)
                .unwrap_or(trimmed.len());
            continue;
        }
        if trimmed[index..].starts_with("<![CDATA[") {
            let end = trimmed[index + 9..]
                .find("]]>")
                .map(|p| index + 9 + p + 3)
                .unwrap_or(trimmed.len());
            if root_seen {
                out.push_str(&trimmed[index..end]);
            }
            index = end;
            continue;
        }
        if trimmed[index..].starts_with("<?") {
            index = trimmed[index + 2..]
                .find("?>")
                .map(|p| index + 2 + p + 2)
                .unwrap_or(trimmed.len());
            continue;
        }
        if trimmed[index..].starts_with("<!") {
            index = find_tag_end(bytes, index + 1)
                .map(|end| end + 1)
                .unwrap_or(trimmed.len());
            continue;
        }
        let Some(end) = find_tag_end(bytes, index + 1) else {
            break;
        };
        let tag_inner = &trimmed[index + 1..end];
        let trimmed_inner = tag_inner.trim();
        if trimmed_inner.is_empty() {
            index = end + 1;
            continue;
        }
        let closing = trimmed_inner.starts_with('/');
        let body = if closing {
            trimmed_inner[1..].trim_start()
        } else {
            trimmed_inner
        };
        let name_len = body
            .bytes()
            .take_while(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
            .count();
        let raw_name = &body[..name_len];
        let lower_name = raw_name.to_ascii_lowercase();
        let rest = &body[name_len..];
        let self_closing = !closing && rest.trim_end().ends_with('/');
        if DROPPED_CONTENT_TAGS.contains(&lower_name.as_str()) {
            let after = end + 1;
            index = if closing {
                after
            } else {
                skip_dropped_block(trimmed, &lower_name, after, self_closing)
            };
            continue;
        }
        let Some(canonical) = canonical_tag(raw_name) else {
            index = end + 1;
            continue;
        };
        if closing {
            if root_seen {
                out.push_str("</");
                out.push_str(&canonical);
                out.push('>');
            }
            index = end + 1;
            continue;
        }
        if lower_name == "svg" {
            root_seen = true;
        }
        if !root_seen {
            index = end + 1;
            continue;
        }
        let attrs = parse_attrs(rest);
        out.push('<');
        out.push_str(&canonical);
        for (name, value) in attrs {
            let Some(value) = value else {
                continue;
            };
            if !is_safe_attr(&name, &value) {
                continue;
            }
            out.push(' ');
            out.push_str(&name);
            out.push_str("=\"");
            out.push_str(&escape_attr(&value));
            out.push('"');
        }
        if self_closing {
            out.push_str("/>");
        } else {
            out.push('>');
        }
        index = end + 1;
    }
    if !root_seen {
        return String::new();
    }
    out
}

/// Extracts width/height attributes from raw SVG text (best-effort) for layout
/// sizing even when scripts/other elements were stripped.
pub fn svg_dimensions(input: &str) -> (Option<u32>, Option<u32>) {
    let mut end = input.len().min(4096);
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    let head = &input[..end];
    let read = |name: &str| -> Option<u32> {
        let lower = head.to_ascii_lowercase();
        let pattern = format!("{name}=\"");
        let start = lower.find(&pattern)? + pattern.len();
        let rest = &head[start..];
        let end = rest.find('"')?;
        rest[..end]
            .trim()
            .trim_end_matches("px")
            .parse::<f64>()
            .ok()
            .filter(|v| *v > 0.0)
            .map(|v| v.round() as u32)
    };
    (read("width"), read("height"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_event_handlers_and_foreign_objects() {
        let input = r#"<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50" onload="alert(1)">
            <script>alert(1)</script>
            <foreignObject><iframe src="https://evil.example"></iframe></foreignObject>
            <rect x="0" y="0" width="100" height="50" fill="red" onclick="steal()"/>
            <a href="javascript:alert(1)"><text x="10" y="20">safe</text></a>
        </svg>"#;
        let clean = sanitize_svg(input);
        assert!(clean.contains("<svg"));
        assert!(clean.contains("<rect"));
        assert!(clean.contains("safe"));
        for forbidden in [
            "script",
            "onload",
            "onclick",
            "foreignObject",
            "foreignobject",
            "javascript:",
            "iframe",
            "alert",
        ] {
            assert!(
                !clean.to_lowercase().contains(&forbidden.to_lowercase()),
                "{forbidden} remained: {clean}"
            );
        }
        assert!(clean.contains("xmlns=\"http://www.w3.org/2000/svg\""));
    }

    #[test]
    fn blocks_external_urls_style_and_remote_images() {
        let input = r##"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
            <style>@import url("https://evil.example/x.css");</style>
            <image href="https://evil.example/pixel.png" width="10" height="10"/>
            <use xlink:href="https://evil.example/a.svg#x"/>
            <use href="#localShape"/>
            <rect style="fill:url(https://evil.example/f.svg#g)" fill="url(#grad1)" width="5" height="5"/>
            <path d="M0 0 L10 10" stroke="url(http://evil.example/x)"/>
        </svg>"##;
        let clean = sanitize_svg(input);
        let lower = clean.to_lowercase();
        for forbidden in ["evil.example", "@import", "style=", "http://evil", "image"] {
            assert!(!lower.contains(forbidden), "{forbidden} remained: {clean}");
        }
        assert!(clean.contains("href=\"#localShape\""));
        assert!(clean.contains("url(#grad1)"));
        assert!(clean.contains("url(#grad1)"));
    }

    #[test]
    fn rejects_non_svg_and_oversized_input() {
        assert_eq!(sanitize_svg("<html><body>hi</body></html>"), "");
        let huge = format!("<svg>{}</svg>", "a".repeat(MAX_SVG_BYTES));
        assert_eq!(sanitize_svg(&huge), "");
    }

    #[test]
    fn svg_dimensions_handles_multibyte_boundary_at_prefix_limit() {
        // A multi-byte character straddling the 4096-byte inspection prefix
        // must not cause a non-char-boundary slice panic.
        let mut input = String::from("<svg width=\"120\" height=\"80\">");
        input.push_str(&"é".repeat(2100));
        input.push_str("</svg>");
        let (width, height) = svg_dimensions(&input);
        assert_eq!(width, Some(120));
        assert_eq!(height, Some(80));
        // Even an attribute split by the prefix must not panic.
        assert_eq!(svg_dimensions(&"é".repeat(5000)), (None, None));
    }

    #[test]
    fn handles_case_insensitive_tags_and_self_closing_marks() {
        let input = r#"<svg viewBox="0 0 10 10"><LINEARGRADIENT id="g"><STOP offset="0"/></LINEARGRADIENT><rect fill="url(#g)"/></svg>"#;
        let clean = sanitize_svg(input);
        assert!(clean.contains("<linearGradient"));
        assert!(clean.contains("<stop"));
        assert!(clean.contains("viewBox"));
    }
}
