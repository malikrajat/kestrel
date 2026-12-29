//! Search query tokenizer/parser and typed filters (plan item 8.05).
//!
//! Grammar (case-insensitive keywords):
//!   expr    := or
//!   or      := and ( "OR" and )*
//!   and     := not ( "AND"? not )*      // "AND" explicit, otherwise default op
//!   not     := ("NOT" | "-") not | primary
//!   primary := "(" expr ")" | filter
//!
//! `parse_query` supports both AND (All) and OR (Any) default combination so
//! the UI's All/Any mode and Smart Folders share one parser. Structured
//! tokens: kind:, ext:/type:, name:, tag:, size:, modified:, created:,
//! folder:/path:, content:, comment:, hidden:, system:.

use serde::{Deserialize, Serialize};
use std::fmt;

/// Maximum accepted query length (characters) and nesting depth. Bounds the
/// recursive-descent parser so hostile input cannot overflow the stack.
pub const MAX_QUERY_CHARS: usize = 2048;
pub const MAX_QUERY_DEPTH: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryError {
    pub message: String,
    pub position: usize,
}

impl fmt::Display for QueryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} (at position {})", self.message, self.position)
    }
}

impl std::error::Error for QueryError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DefaultOp {
    And,
    Or,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Filter {
    Text(String),
    Phrase(String),
    Kind(Vec<String>),
    Ext(Vec<String>),
    Name(String),
    Tag(String),
    Size(SizeComparison),
    Modified(DateRange),
    Created(DateRange),
    Folder(String),
    Path(String),
    Content(String),
    Comment(String),
    Hidden(bool),
    System(bool),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Expr {
    And(Vec<Expr>),
    Or(Vec<Expr>),
    Not(Box<Expr>),
    Filter(Filter),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SizeOp {
    Lt,
    Le,
    Eq,
    Ge,
    Gt,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SizeComparison {
    Simple { op: SizeOp, bytes: u64 },
    Range { min: u64, max: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DatePreset {
    Today,
    Yesterday,
    Last7Days,
    Last30Days,
    ThisYear,
    ThisWeek,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DateRange {
    /// Milliseconds since epoch (local day boundaries inclusive/exclusive).
    Absolute {
        start_ms: Option<i64>,
        end_ms: Option<i64>,
    },
    Preset(DatePreset),
    /// Inclusive local calendar date range [from, to] (YYYY-MM-DD).
    Calendar {
        from: Option<(i32, u8, u8)>,
        to: Option<(i32, u8, u8)>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    LParen(usize),
    RParen(usize),
    Or(usize),
    And(usize),
    Not(usize),
    Field {
        name: String,
        value: String,
        quoted: bool,
        position: usize,
    },
    Quoted(String, usize),
    Word(String, usize),
}

fn is_ident_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

fn read_quoted(input: &str, start: usize) -> Result<(String, usize), QueryError> {
    let bytes = input.as_bytes();
    // start points at the opening quote.
    let mut i = start + 1;
    let mut out = String::new();
    while i < bytes.len() {
        let ch = input[i..].chars().next().unwrap_or('\0');
        if ch == '\\' {
            let next_index = i + ch.len_utf8();
            let next = input[next_index..].chars().next();
            match next {
                Some('n') => out.push('\n'),
                Some('t') => out.push('\t'),
                Some('r') => out.push('\r'),
                Some(other) => out.push(other),
                None => {
                    return Err(QueryError {
                        message: "Query ends with an incomplete escape.".into(),
                        position: i,
                    })
                }
            }
            i = next_index + next.map(|c| c.len_utf8()).unwrap_or(0);
            continue;
        }
        if ch == '"' {
            return Ok((out, i + 1));
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    Err(QueryError {
        message: "Unterminated quote in query.".into(),
        position: start,
    })
}

fn tokenize(input: &str) -> Result<Vec<Token>, QueryError> {
    let mut tokens = Vec::new();
    let mut chars = input.char_indices().peekable();
    while let Some(&(i, ch)) = chars.peek() {
        if ch.is_whitespace() {
            chars.next();
            continue;
        }
        if ch == '(' {
            chars.next();
            tokens.push(Token::LParen(i));
            continue;
        }
        if ch == ')' {
            chars.next();
            tokens.push(Token::RParen(i));
            continue;
        }
        if ch == '"' {
            let (value, next) = read_quoted(input, i)?;
            // advance iterator to `next`
            while let Some(&(idx, _)) = chars.peek() {
                if idx < next {
                    chars.next();
                } else {
                    break;
                }
            }
            tokens.push(Token::Quoted(value, i));
            continue;
        }
        // Read a raw word (possibly escaped, possibly a field:value token).
        let start = i;
        let mut word = String::new();
        let mut escaped = Vec::new();
        let mut quote_after_colon: Option<(String, bool)> = None;
        while let Some(&(idx, c)) = chars.peek() {
            if c.is_whitespace() || c == '(' || c == ')' {
                break;
            }
            if c == '\\' {
                chars.next();
                if let Some(&(_, next)) = chars.peek() {
                    word.push(next);
                    escaped.push(word.len());
                    chars.next();
                } else {
                    return Err(QueryError {
                        message: "Query ends with an incomplete escape.".into(),
                        position: idx,
                    });
                }
                continue;
            }
            if c == '"' {
                // Quoted value immediately after `field:` (e.g. name:"my file").
                let bytes_before = &word;
                if let Some(prefix) = bytes_before.strip_suffix(':') {
                    if !prefix.is_empty()
                        && prefix.chars().all(is_ident_char)
                        && !escaped.contains(&word.len())
                    {
                        chars.next();
                        let (value, next) = read_quoted(input, idx)?;
                        while let Some(&(nidx, _)) = chars.peek() {
                            if nidx < next {
                                chars.next();
                            } else {
                                break;
                            }
                        }
                        let quoted_amp = true;
                        // Consume nothing else; done with this token unless
                        // trailing chars directly follow the closing quote.
                        let mut trailing = String::new();
                        while let Some(&(tidx, tc)) = chars.peek() {
                            if tc.is_whitespace() || tc == '(' || tc == ')' {
                                break;
                            }
                            if tc == '\\' {
                                chars.next();
                                if let Some(&(_, nc)) = chars.peek() {
                                    trailing.push(nc);
                                    chars.next();
                                }
                            } else {
                                trailing.push(tc);
                                chars.next();
                            }
                            let _ = tidx;
                        }
                        if !trailing.is_empty() {
                            return Err(QueryError {
                                message: "Unexpected characters after quoted value.".into(),
                                position: idx,
                            });
                        }
                        quote_after_colon = Some((prefix.to_string(), quoted_amp));
                        word = value;
                        break;
                    }
                }
                // A bare quote inside a word is treated literally.
                word.push(c);
                chars.next();
                continue;
            }
            word.push(c);
            chars.next();
        }
        if let Some((field, _)) = quote_after_colon {
            tokens.push(Token::Field {
                name: field.to_ascii_lowercase(),
                value: word,
                quoted: true,
                position: start,
            });
            continue;
        }
        // Field token check (unescaped colon).
        if let Some(colon) = word.find(':') {
            let escaped_colon = escaped.iter().any(|&pos| pos == colon + 1);
            if !escaped_colon && colon > 0 {
                let name = &word[..colon];
                if name.chars().all(|ch| ch.is_ascii_alphabetic()) {
                    let value = &word[colon + 1..];
                    tokens.push(Token::Field {
                        name: name.to_ascii_lowercase(),
                        value: value.to_string(),
                        quoted: false,
                        position: start,
                    });
                    continue;
                }
            }
        }
        let lower = word.to_ascii_lowercase();
        if lower == "or" && !escaped.contains(&word.len()) {
            tokens.push(Token::Or(start));
        } else if lower == "and" && !escaped.contains(&word.len()) {
            tokens.push(Token::And(start));
        } else if lower == "not" && !escaped.contains(&word.len()) {
            tokens.push(Token::Not(start));
        } else {
            // Leading `-` is handled by the parser (including `-field:value`).
            tokens.push(Token::Word(word, start));
        }
    }
    Ok(tokens)
}

pub fn parse_query(input: &str, default_op: DefaultOp) -> Result<Option<Expr>, QueryError> {
    if input.chars().count() > MAX_QUERY_CHARS {
        return Err(QueryError {
            message: format!("The search query is too long (limit {MAX_QUERY_CHARS} characters)."),
            position: MAX_QUERY_CHARS,
        });
    }
    let tokens = tokenize(input)?;
    if tokens.is_empty() {
        return Ok(None);
    }
    let mut parser = Parser {
        tokens,
        position: 0,
        default_op,
        depth: 0,
    };
    let expr = parser.parse_or()?;
    if let Some(token) = parser.peek() {
        return Err(match token {
            Token::RParen(pos) => QueryError {
                message: "Unexpected closing parenthesis.".into(),
                position: *pos,
            },
            Token::LParen(pos) => QueryError {
                message: "Unexpected opening parenthesis.".into(),
                position: *pos,
            },
            Token::Or(pos) => QueryError {
                message: "OR needs a term before and after it.".into(),
                position: *pos,
            },
            Token::And(pos) => QueryError {
                message: "AND needs a term before and after it.".into(),
                position: *pos,
            },
            Token::Not(pos) => QueryError {
                message: "NOT needs a term after it.".into(),
                position: *pos,
            },
            Token::Field { position, .. }
            | Token::Word(_, position)
            | Token::Quoted(_, position) => QueryError {
                message: "Could not parse the query near this term.".into(),
                position: *position,
            },
        });
    }
    Ok(Some(expr))
}

struct Parser {
    tokens: Vec<Token>,
    position: usize,
    default_op: DefaultOp,
    depth: usize,
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.position)
    }

    fn next(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.position).cloned();
        if token.is_some() {
            self.position += 1;
        }
        token
    }

    fn starts_operand(&self) -> bool {
        matches!(
            self.peek(),
            Some(Token::Word(..))
                | Some(Token::Quoted(..))
                | Some(Token::Field { .. })
                | Some(Token::LParen(_))
                | Some(Token::Not(_))
        )
    }

    fn parse_or(&mut self) -> Result<Expr, QueryError> {
        let mut parts = vec![self.parse_and()?];
        loop {
            match self.peek() {
                Some(Token::Or(_)) => {
                    self.next();
                    if !self.starts_operand() {
                        let pos = self.position_of_prev();
                        return Err(QueryError {
                            message: "OR needs a term after it.".into(),
                            position: pos,
                        });
                    }
                    parts.push(self.parse_and()?);
                }
                Some(_) if self.default_op == DefaultOp::Or && self.starts_operand() => {
                    // Any-mode: adjacent terms are OR-ed.
                    parts.push(self.parse_and()?);
                }
                _ => break,
            }
        }
        Ok(if parts.len() == 1 {
            parts.remove(0)
        } else {
            Expr::Or(parts)
        })
    }

    fn position_of_prev(&self) -> usize {
        self.tokens
            .get(self.position.saturating_sub(1))
            .map(token_position)
            .unwrap_or(0)
    }

    fn parse_and(&mut self) -> Result<Expr, QueryError> {
        let mut parts = vec![self.parse_not()?];
        loop {
            match self.peek() {
                Some(Token::And(_)) => {
                    self.next();
                    if !self.starts_operand() {
                        let pos = self.position_of_prev();
                        return Err(QueryError {
                            message: "AND needs a term after it.".into(),
                            position: pos,
                        });
                    }
                    parts.push(self.parse_not()?);
                }
                Some(_) if self.default_op == DefaultOp::And && self.starts_operand() => {
                    parts.push(self.parse_not()?);
                }
                _ => break,
            }
        }
        if parts.len() == 1 {
            Ok(parts.remove(0))
        } else {
            Ok(Expr::And(parts))
        }
    }

    fn parse_not(&mut self) -> Result<Expr, QueryError> {
        if let Some(Token::Not(_)) = self.peek() {
            let pos = token_position(self.peek().unwrap());
            self.next();
            if matches!(self.peek(), None | Some(Token::RParen(_))) {
                return Err(QueryError {
                    message: "NOT needs a term after it.".into(),
                    position: pos,
                });
            }
            let inner = self.parse_nested(pos, Parser::parse_not)?;
            return Ok(Expr::Not(Box::new(inner)));
        }
        if let Some(Token::Word(word, pos)) = self.peek() {
            if let Some(rest) = word.strip_prefix('-') {
                if !rest.is_empty() {
                    let pos = *pos;
                    let rest = rest.to_string();
                    self.next();
                    let inner = self.parse_after_negated_word(rest, pos)?;
                    return Ok(Expr::Not(Box::new(inner)));
                }
            }
        }
        self.parse_primary()
    }

    fn parse_after_negated_word(&mut self, word: String, pos: usize) -> Result<Expr, QueryError> {
        // Support -field:value shorthand where tokenizer split only on leading '-'.
        if let Some((name, value)) = word.split_once(':') {
            if !name.is_empty() && name.chars().all(|ch| ch.is_ascii_alphabetic()) {
                return build_field(name, value, false, pos).map(Expr::Filter);
            }
        }
        Ok(Expr::Filter(Filter::Text(word)))
    }

    /// Runs a recursive parse step with a hard nesting limit so crafted input
    /// (e.g. thousands of `(` or `NOT`) cannot overflow the stack.
    fn parse_nested(
        &mut self,
        position: usize,
        parse: fn(&mut Self) -> Result<Expr, QueryError>,
    ) -> Result<Expr, QueryError> {
        if self.depth >= MAX_QUERY_DEPTH {
            return Err(QueryError {
                message: format!(
                    "The search query is nested too deeply (limit {MAX_QUERY_DEPTH})."
                ),
                position,
            });
        }
        self.depth += 1;
        let result = parse(self);
        self.depth -= 1;
        result
    }

    fn parse_primary(&mut self) -> Result<Expr, QueryError> {
        let token = self.next().ok_or_else(|| QueryError {
            message: "Expected a search term.".into(),
            position: 0,
        })?;
        match token {
            Token::LParen(pos) => {
                if matches!(self.peek(), Some(Token::RParen(_))) {
                    return Err(QueryError {
                        message: "Empty parentheses in query.".into(),
                        position: pos,
                    });
                }
                let inner = self.parse_nested(pos, Parser::parse_or)?;
                match self.next() {
                    Some(Token::RParen(_)) => Ok(inner),
                    _ => Err(QueryError {
                        message: "Missing closing parenthesis.".into(),
                        position: pos,
                    }),
                }
            }
            Token::Quoted(value, pos) => {
                if value.is_empty() {
                    return Err(QueryError {
                        message: "Empty phrase in query.".into(),
                        position: pos,
                    });
                }
                Ok(Expr::Filter(Filter::Phrase(value)))
            }
            Token::Word(value, pos) => {
                if value.is_empty() {
                    return Err(QueryError {
                        message: "Empty term in query.".into(),
                        position: pos,
                    });
                }
                Ok(Expr::Filter(Filter::Text(value)))
            }
            Token::Field {
                name,
                value,
                quoted,
                position,
            } => build_field(&name, &value, quoted, position).map(Expr::Filter),
            Token::RParen(pos) => Err(QueryError {
                message: "Unexpected closing parenthesis.".into(),
                position: pos,
            }),
            Token::Or(pos) | Token::And(pos) => Err(QueryError {
                message: "Operator needs a term before it.".into(),
                position: pos,
            }),
            Token::Not(pos) => Err(QueryError {
                message: "NOT needs a term after it.".into(),
                position: pos,
            }),
        }
    }
}

fn token_position(token: &Token) -> usize {
    match token {
        Token::LParen(pos)
        | Token::RParen(pos)
        | Token::Or(pos)
        | Token::And(pos)
        | Token::Not(pos)
        | Token::Field { position: pos, .. }
        | Token::Quoted(_, pos)
        | Token::Word(_, pos) => *pos,
    }
}

fn build_field(
    name: &str,
    value: &str,
    quoted: bool,
    position: usize,
) -> Result<Filter, QueryError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(QueryError {
            message: format!("Filter \"{name}:\" needs a value."),
            position,
        });
    }
    match name {
        "kind" => {
            let mut kinds = Vec::new();
            for part in trimmed.split(',') {
                let normalized = normalize_kind(part.trim());
                let Some(kind) = normalized else {
                    return Err(QueryError {
                        message: format!("Unknown kind \"{}\".", part.trim()),
                        position,
                    });
                };
                kinds.push(kind);
            }
            if kinds.is_empty() {
                return Err(QueryError {
                    message: "kind: needs at least one kind.".into(),
                    position,
                });
            }
            Ok(Filter::Kind(kinds))
        }
        "ext" | "type" => {
            // "type:pdf" is treated like ext: unless the value is a known
            // category word (image, document, audio, video, ...).
            if name == "type" {
                let parts: Vec<&str> = trimmed.split(',').map(str::trim).collect();
                if parts.iter().all(|part| normalize_kind(part).is_some()) {
                    return Ok(Filter::Kind(
                        parts
                            .iter()
                            .filter_map(|part| normalize_kind(part))
                            .collect(),
                    ));
                }
            }
            let mut exts = Vec::new();
            for part in trimmed.split(',') {
                let ext = part.trim().trim_start_matches('.').to_ascii_lowercase();
                if ext.is_empty()
                    || !ext
                        .chars()
                        .all(|ch| ch.is_ascii_alphanumeric() || ch == '+' || ch == '_' || ch == '-')
                {
                    return Err(QueryError {
                        message: format!("Invalid extension \"{}\".", part.trim()),
                        position,
                    });
                }
                exts.push(ext);
            }
            Ok(Filter::Ext(exts))
        }
        "name" => Ok(Filter::Name(trimmed.to_string())),
        "tag" => Ok(Filter::Tag(trimmed.to_string())),
        "size" => parse_size_comparison(trimmed, position).map(Filter::Size),
        "modified" => parse_date_range(trimmed, position).map(Filter::Modified),
        "created" => parse_date_range(trimmed, position).map(Filter::Created),
        "folder" | "path" => {
            let normalized = if name == "path" && trimmed == "/" {
                "/".to_string()
            } else {
                trimmed.trim_end_matches(['/', '\\']).to_string()
            };
            Ok(if name == "folder" {
                Filter::Folder(if normalized.is_empty() {
                    trimmed.to_string()
                } else {
                    normalized
                })
            } else {
                Filter::Path(normalized)
            })
        }
        "content" => Ok(Filter::Content(trimmed.to_string())),
        "comment" => Ok(Filter::Comment(trimmed.to_string())),
        "hidden" => parse_bool_filter(trimmed, position).map(Filter::Hidden),
        "system" => parse_bool_filter(trimmed, position).map(Filter::System),
        other => Err(QueryError {
            message: if quoted {
                format!("Unknown filter \"{other}:\".")
            } else {
                format!("Unknown filter \"{other}:\". Use quotes to search for literal text containing a colon.")
            },
            position,
        }),
    }
}

fn parse_bool_filter(value: &str, position: usize) -> Result<bool, QueryError> {
    match value.to_ascii_lowercase().as_str() {
        "true" | "yes" | "1" | "include" | "only" => Ok(true),
        "false" | "no" | "0" | "exclude" => Ok(false),
        _ => Err(QueryError {
            message: format!("Expected true/false for filter value (got \"{value}\")."),
            position,
        }),
    }
}

/// Canonical searchable kind for an extension/mime/folder flag.
pub fn classify_kind(name: &str, mime: Option<&str>, is_folder: bool) -> &'static str {
    if is_folder {
        return "folder";
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg" | "tif" | "tiff" | "avif"
        | "heic" | "heif" | "ico" | "raw" | "cr2" | "nef" | "arw" | "dng" => "image",
        "mp3" | "wav" | "flac" | "ogg" | "oga" | "m4a" | "aac" | "wma" | "opus" | "aiff" => "audio",
        "mp4" | "mkv" | "avi" | "mov" | "webm" | "m4v" | "wmv" | "mpg" | "mpeg" | "flv" | "3gp" => {
            "video"
        }
        "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "odt" | "ods" | "odp"
        | "rtf" | "pages" | "numbers" | "key" | "epub" | "tex" => "document",
        "zip" | "7z" | "rar" | "tar" | "gz" | "bz2" | "xz" | "tgz" | "iso" | "cab" => "archive",
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "java" | "kt" | "go" | "c"
        | "h" | "cpp" | "hpp" | "cs" | "rb" | "php" | "swift" | "sh" | "bash" | "zsh" | "ps1"
        | "bat" | "cmd" | "json" | "yaml" | "yml" | "toml" | "xml" | "html" | "htm" | "css"
        | "scss" | "sql" | "lua" | "r" | "vue" | "svelte" | "dart" | "scala" => "code",
        "txt" | "md" | "markdown" | "log" | "csv" | "tsv" | "ini" | "cfg" | "conf" | "rst" => {
            "text"
        }
        "exe" | "msi" | "dll" | "so" | "dylib" | "appimage" | "deb" | "rpm" | "app" | "com" => {
            "executable"
        }
        "ttf" | "otf" | "woff" | "woff2" | "ttc" => "font",
        _ => {
            if let Some(mime) = mime {
                if mime.starts_with("image/") {
                    return "image";
                }
                if mime.starts_with("audio/") {
                    return "audio";
                }
                if mime.starts_with("video/") {
                    return "video";
                }
                if mime.starts_with("text/") {
                    return "text";
                }
            }
            "other"
        }
    }
}

fn normalize_kind(value: &str) -> Option<String> {
    let lower = value.trim().to_ascii_lowercase();
    let kind = match lower.as_str() {
        "image" | "images" | "photo" | "photos" | "picture" | "pictures" => "image",
        "audio" | "music" | "sound" => "audio",
        "video" | "videos" | "movie" | "movies" => "video",
        "document" | "documents" | "doc" | "docs" | "office" => "document",
        "archive" | "archives" | "zip" => "archive",
        "code" | "source" | "script" => "code",
        "text" | "txt" => "text",
        "executable" | "executables" | "app" | "apps" | "application" | "program" => "executable",
        "font" | "fonts" => "font",
        "folder" | "folders" | "directory" | "directories" => "folder",
        "file" | "files" => "file",
        "media" => return Some("media".into()),
        "other" | "unknown" => "other",
        _ => return None,
    };
    Some(kind.to_string())
}

pub fn parse_size_bytes(value: &str) -> Result<u64, QueryError> {
    parse_size_bytes_at(value, 0)
}

fn parse_size_bytes_at(value: &str, position: usize) -> Result<u64, QueryError> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Err(QueryError {
            message: "Size value is empty.".into(),
            position,
        });
    }
    let split = trimmed
        .find(|c: char| !(c.is_ascii_digit() || c == '.' || c == ','))
        .unwrap_or(trimmed.len());
    let number_part = trimmed[..split].replace(',', "");
    let unit_part = trimmed[split..].trim().to_ascii_lowercase();
    let number: f64 = number_part.parse().map_err(|_| QueryError {
        message: format!("Invalid size value \"{value}\"."),
        position,
    })?;
    if !number.is_finite() || number < 0.0 {
        return Err(QueryError {
            message: format!("Invalid size value \"{value}\"."),
            position,
        });
    }
    let multiplier: f64 = match unit_part.as_str() {
        "" | "b" | "byte" | "bytes" => 1.0,
        "k" | "kb" | "kib" => 1024.0,
        "m" | "mb" | "mib" => 1024.0 * 1024.0,
        "g" | "gb" | "gib" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" | "tib" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
        other => {
            return Err(QueryError {
                message: format!("Unknown size unit \"{other}\". Use B, KB, MB, GB or TB."),
                position,
            })
        }
    };
    let bytes = number * multiplier;
    if bytes > u64::MAX as f64 {
        return Err(QueryError {
            message: "Size value is too large.".into(),
            position,
        });
    }
    Ok(bytes.round() as u64)
}

fn parse_size_comparison(value: &str, position: usize) -> Result<SizeComparison, QueryError> {
    if let Some((left, right)) = value.split_once("..") {
        let min = if left.trim().is_empty() {
            0
        } else {
            parse_size_bytes_at(left, position)?
        };
        let max = if right.trim().is_empty() {
            u64::MAX
        } else {
            parse_size_bytes_at(right, position)?
        };
        if min > max {
            return Err(QueryError {
                message: "Size range start must be smaller than its end.".into(),
                position,
            });
        }
        return Ok(SizeComparison::Range { min, max });
    }
    let trimmed = value.trim();
    let (op, rest) = if let Some(rest) = trimmed.strip_prefix(">=") {
        (SizeOp::Ge, rest)
    } else if let Some(rest) = trimmed.strip_prefix("<=") {
        (SizeOp::Le, rest)
    } else if let Some(rest) = trimmed.strip_prefix('>') {
        (SizeOp::Gt, rest)
    } else if let Some(rest) = trimmed.strip_prefix('<') {
        (SizeOp::Lt, rest)
    } else if let Some(rest) = trimmed.strip_prefix('=') {
        (SizeOp::Eq, rest)
    } else if let Some(rest) = trimmed.strip_prefix(':') {
        (SizeOp::Eq, rest)
    } else {
        (SizeOp::Eq, trimmed)
    };
    let bytes = parse_size_bytes_at(rest, position)?;
    Ok(SizeComparison::Simple { op, bytes })
}

pub fn parse_date_range(value: &str, position: usize) -> Result<DateRange, QueryError> {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    let preset = match lower.as_str() {
        "today" => Some(DatePreset::Today),
        "yesterday" => Some(DatePreset::Yesterday),
        "last7days" | "last7" | "last-7-days" | "week" | "lastweek" | "last-week" => {
            Some(DatePreset::Last7Days)
        }
        "last30days" | "last30" | "last-30-days" | "month" | "lastmonth" | "last-month" => {
            Some(DatePreset::Last30Days)
        }
        "thisyear" | "this-year" | "year" => Some(DatePreset::ThisYear),
        "thisweek" | "this-week" => Some(DatePreset::ThisWeek),
        _ => None,
    };
    if let Some(preset) = preset {
        return Ok(DateRange::Preset(preset));
    }
    if let Some((left, right)) = trimmed.split_once("..") {
        let from = if left.trim().is_empty() {
            None
        } else {
            Some(parse_calendar_date(left.trim(), position)?)
        };
        let to = if right.trim().is_empty() {
            None
        } else {
            Some(parse_calendar_date(right.trim(), position)?)
        };
        if let (Some(from), Some(to)) = (from, to) {
            if from > to {
                return Err(QueryError {
                    message: "Date range start must be before its end.".into(),
                    position,
                });
            }
        }
        return Ok(DateRange::Calendar { from, to });
    }
    if let Some(rest) = trimmed.strip_prefix(">=") {
        let (y, m, d) = parse_calendar_date(rest.trim(), position)?;
        return Ok(DateRange::Calendar {
            from: Some((y, m, d)),
            to: None,
        });
    }
    if let Some(rest) = trimmed.strip_prefix('>') {
        let (y, m, d) = parse_calendar_date(rest.trim(), position)?;
        // exclusive start expressed by bumping implicitly via start bound; use calendar from next day
        return Ok(DateRange::Calendar {
            from: Some(next_day(y, m, d)),
            to: None,
        });
    }
    if let Some(rest) = trimmed.strip_prefix("<=") {
        let (y, m, d) = parse_calendar_date(rest.trim(), position)?;
        return Ok(DateRange::Calendar {
            from: None,
            to: Some((y, m, d)),
        });
    }
    if let Some(rest) = trimmed.strip_prefix('<') {
        let (y, m, d) = parse_calendar_date(rest.trim(), position)?;
        return Ok(DateRange::Calendar {
            from: None,
            to: Some(prev_day(y, m, d)),
        });
    }
    let date = parse_calendar_date(trimmed, position)?;
    Ok(DateRange::Calendar {
        from: Some(date),
        to: Some(date),
    })
}

fn parse_calendar_date(value: &str, position: usize) -> Result<(i32, u8, u8), QueryError> {
    let parts: Vec<&str> = value.split('-').collect();
    let invalid = || {
        QueryError {
        message: format!("Invalid date \"{value}\". Use YYYY-MM-DD or today/yesterday/last7days/last30days/thisyear."),
        position,
    }
    };
    if parts.len() != 3 {
        return Err(invalid());
    }
    let year: i32 = parts[0].parse().map_err(|_| invalid())?;
    let month: u8 = parts[1].parse().map_err(|_| invalid())?;
    let day: u8 = parts[2].parse().map_err(|_| invalid())?;
    let date = time::Date::from_calendar_date(
        year,
        time::Month::try_from(month).map_err(|_| invalid())?,
        day,
    )
    .map_err(|_| invalid())?;
    let _ = date;
    Ok((year, month, day))
}

fn next_day(y: i32, m: u8, d: u8) -> (i32, u8, u8) {
    if let Ok(date) = time::Date::from_calendar_date(
        y,
        time::Month::try_from(m).unwrap_or(time::Month::January),
        d,
    ) {
        let next = date.next_day().unwrap_or(date);
        return (next.year(), next.month() as u8, next.day());
    }
    (y, m, d)
}

fn prev_day(y: i32, m: u8, d: u8) -> (i32, u8, u8) {
    if let Ok(date) = time::Date::from_calendar_date(
        y,
        time::Month::try_from(m).unwrap_or(time::Month::January),
        d,
    ) {
        let prev = date.previous_day().unwrap_or(date);
        return (prev.year(), prev.month() as u8, prev.day());
    }
    (y, m, d)
}

// ---------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------

/// Lowercase + strip common Latin diacritics for stable case/diacritic-insensitive
/// matching (matches the TS fold helper and FTS unicode61 remove_diacritics).
pub fn fold(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        let lower = ch.to_lowercase().next().unwrap_or(ch);
        let mapped = match lower {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' | 'đ' => 'd',
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' | 'ħ' => 'h',
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' | 'ŧ' => 't',
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            'æ' => 'a', // handled below as ae ideally; keep deterministic
            'œ' => 'o',
            _ => lower,
        };
        if mapped == 'a' && (lower == 'æ') {
            out.push_str("ae");
        } else if mapped == 'o' && lower == 'œ' {
            out.push_str("oe");
        } else {
            out.push(mapped);
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct EvalContext {
    pub now_ms: i64,
    /// Local timezone offset in seconds east of UTC (used for date presets).
    pub offset_secs: i32,
}

impl EvalContext {
    pub fn now() -> Self {
        let now = time::OffsetDateTime::now_utc();
        let now_ms = (now.unix_timestamp_nanos() / 1_000_000) as i64;
        let offset = local_offset_secs(now);
        Self {
            now_ms,
            offset_secs: offset,
        }
    }
}

fn local_offset_secs(now_utc: time::OffsetDateTime) -> i32 {
    #[cfg(not(windows))]
    {
        use std::mem::MaybeUninit;
        let timestamp = now_utc.unix_timestamp();
        let mut tm: libc::tm = unsafe { MaybeUninit::zeroed().assume_init() };
        let result = unsafe { libc::localtime_r(&timestamp, &mut tm) };
        if result.is_null() {
            0
        } else {
            tm.tm_gmtoff as i32
        }
    }
    #[cfg(windows)]
    {
        // `time`'s local-offset uses the Windows timezone APIs; fall back to 0
        // if the environment refuses the lookup (e.g. sandboxed tests).
        match time::UtcOffset::local_offset_at(now_utc) {
            Ok(offset) => offset.whole_seconds(),
            Err(_) => 0,
        }
    }
}

fn local_midnight_ms(y: i32, m: u8, d: u8, offset_secs: i32) -> Option<i64> {
    let date = time::Date::from_calendar_date(y, time::Month::try_from(m).ok()?, d).ok()?;
    let dt = date.with_hms(0, 0, 0).ok()?;
    let utc_naive_ms = dt.assume_utc().unix_timestamp() * 1000;
    Some(utc_naive_ms - offset_secs as i64 * 1000)
}

fn local_date_of(ms: i64, offset_secs: i32) -> (i32, u8, u8) {
    let shifted = ms + offset_secs as i64 * 1000;
    let dt = time::OffsetDateTime::from_unix_timestamp_nanos((shifted as i128) * 1_000_000)
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH);
    (dt.year(), dt.month() as u8, dt.day())
}

/// Resolves a date range to an inclusive epoch-ms range `[start, end)`.
pub fn resolve_date_range(range: &DateRange, ctx: &EvalContext) -> (Option<i64>, Option<i64>) {
    let offset = ctx.offset_secs;
    let (today_y, today_m, today_d) = local_date_of(ctx.now_ms, offset);
    let today_start = local_midnight_ms(today_y, today_m, today_d, offset).unwrap_or(0);
    match range {
        DateRange::Absolute { start_ms, end_ms } => (*start_ms, *end_ms),
        DateRange::Preset(preset) => match preset {
            DatePreset::Today => (Some(today_start), Some(today_start + 86_400_000)),
            DatePreset::Yesterday => (Some(today_start - 86_400_000), Some(today_start)),
            DatePreset::Last7Days => (
                Some(today_start - 6 * 86_400_000),
                Some(today_start + 86_400_000),
            ),
            DatePreset::Last30Days => (
                Some(today_start - 29 * 86_400_000),
                Some(today_start + 86_400_000),
            ),
            DatePreset::ThisYear => {
                let start = local_midnight_ms(today_y, 1, 1, offset).unwrap_or(today_start);
                let next_year = local_midnight_ms(today_y + 1, 1, 1, offset)
                    .unwrap_or(start + 365 * 86_400_000);
                (Some(start), Some(next_year))
            }
            DatePreset::ThisWeek => {
                // Week starts on Monday (ISO). Compute weekday from the date.
                let date = time::Date::from_calendar_date(
                    today_y,
                    time::Month::try_from(today_m).unwrap_or(time::Month::January),
                    today_d,
                )
                .unwrap_or(time::Date::from_calendar_date(1970, time::Month::January, 1).unwrap());
                let days_from_monday = date.weekday().number_days_from_monday() as i64;
                let start = today_start - days_from_monday * 86_400_000;
                (Some(start), Some(start + 7 * 86_400_000))
            }
        },
        DateRange::Calendar { from, to } => {
            let start = from.and_then(|(y, m, d)| local_midnight_ms(y, m, d, offset));
            let end = to.and_then(|(y, m, d)| {
                let (ny, nm, nd) = next_day(y, m, d);
                local_midnight_ms(ny, nm, nd, offset)
            });
            (start, end)
        }
    }
}

/// A row reduced to the fields the query evaluator needs.
#[derive(Debug, Clone, Default)]
pub struct MatchRow {
    pub name: String,
    pub path: String,
    pub folder: String,
    pub kind: String,
    pub extension: String,
    pub size: u64,
    pub modified_ms: Option<i64>,
    pub created_ms: Option<i64>,
    pub tags: Vec<String>,
    pub comment: String,
    pub content: Option<String>,
    pub hidden: bool,
    pub system: bool,
}

pub fn matches_row(row: &MatchRow, expr: &Expr, ctx: &EvalContext) -> bool {
    match expr {
        Expr::And(parts) => parts.iter().all(|part| matches_row(row, part, ctx)),
        Expr::Or(parts) => parts.iter().any(|part| matches_row(row, part, ctx)),
        Expr::Not(inner) => !matches_row(row, inner, ctx),
        Expr::Filter(filter) => matches_filter(row, filter, ctx),
    }
}

pub fn matches_filter(row: &MatchRow, filter: &Filter, ctx: &EvalContext) -> bool {
    match filter {
        Filter::Text(term) => {
            let needle = fold(term);
            if needle.is_empty() {
                return true;
            }
            let name = fold(&row.name);
            let comment = fold(&row.comment);
            name.contains(&needle)
                || comment.contains(&needle)
                || row.tags.iter().any(|tag| fold(tag).contains(&needle))
                || fold(&row.path).contains(&needle)
                || row
                    .content
                    .as_ref()
                    .map(|content| fold(content).contains(&needle))
                    .unwrap_or(false)
        }
        Filter::Phrase(phrase) => {
            let needle = fold(phrase);
            if needle.is_empty() {
                return true;
            }
            fold(&row.name).contains(&needle)
                || fold(&row.comment).contains(&needle)
                || row.tags.iter().any(|tag| fold(tag).contains(&needle))
                || row
                    .content
                    .as_ref()
                    .map(|content| fold(content).contains(&needle))
                    .unwrap_or(false)
        }
        Filter::Kind(kinds) => kinds.iter().any(|kind| match kind.as_str() {
            "file" => row.kind != "folder",
            "media" => matches!(row.kind.as_str(), "image" | "audio" | "video"),
            other => row.kind == other,
        }),
        Filter::Ext(exts) => {
            let ext = row.extension.to_ascii_lowercase();
            exts.contains(&ext)
        }
        Filter::Name(value) => fold(&row.name).contains(&fold(value)),
        Filter::Tag(value) => {
            let needle = fold(value);
            row.tags.iter().any(|tag| fold(tag) == needle)
        }
        Filter::Size(comparison) => match comparison {
            SizeComparison::Simple { op, bytes } => match op {
                SizeOp::Lt => row.size < *bytes,
                SizeOp::Le => row.size <= *bytes,
                SizeOp::Eq => row.size == *bytes,
                SizeOp::Ge => row.size >= *bytes,
                SizeOp::Gt => row.size > *bytes,
            },
            SizeComparison::Range { min, max } => row.size >= *min && row.size <= *max,
        },
        Filter::Modified(range) | Filter::Created(range) => {
            let (start, end) = resolve_date_range(range, ctx);
            let is_created = matches!(filter, Filter::Created(_));
            let value = if is_created {
                row.created_ms
            } else {
                row.modified_ms
            };
            let Some(value) = value else {
                return false;
            };
            start.map(|s| value >= s).unwrap_or(true) && end.map(|e| value < e).unwrap_or(true)
        }
        Filter::Folder(value) => {
            let folder = normalize_path_compare(&row.folder);
            let needle = normalize_path_compare(value);
            if needle.is_empty() {
                return true;
            }
            folder == needle || folder.starts_with(&format!("{needle}/"))
        }
        Filter::Path(value) => {
            let needle = fold(&value.replace('\\', "/"));
            fold(&row.path.replace('\\', "/")).contains(&needle)
        }
        Filter::Content(value) => {
            let needle = fold(value);
            row.content
                .as_ref()
                .map(|content| fold(content).contains(&needle))
                .unwrap_or(false)
        }
        Filter::Comment(value) => fold(&row.comment).contains(&fold(value)),
        Filter::Hidden(flag) => row.hidden == *flag,
        Filter::System(flag) => row.system == *flag,
    }
}

fn normalize_path_compare(value: &str) -> String {
    let replaced = value.replace('\\', "/");
    let folded = fold(&replaced);
    let trimmed = folded.trim_end_matches('/').to_string();
    if trimmed.is_empty() && !folded.is_empty() {
        "/".to_string()
    } else {
        trimmed
    }
}

/// Collects plain-text terms from a query AST for highlighting/snippets.
pub fn collect_highlight_terms(expr: &Expr) -> Vec<String> {
    let mut out = Vec::new();
    fn visit(expr: &Expr, out: &mut Vec<String>) {
        match expr {
            Expr::And(parts) | Expr::Or(parts) => {
                for part in parts {
                    visit(part, out);
                }
            }
            Expr::Not(_) => {}
            Expr::Filter(filter) => match filter {
                Filter::Text(value) | Filter::Phrase(value) | Filter::Name(value)
                    if !value.trim().is_empty() =>
                {
                    out.push(value.clone());
                }
                Filter::Content(value) => out.push(value.clone()),
                _ => {}
            },
        }
    }
    visit(expr, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx() -> EvalContext {
        // Fixed local time: 2026-12-16 12:00 UTC+00:00.
        let ms = local_midnight_ms(2026, 12, 16, 0).unwrap() + 12 * 3_600_000;
        EvalContext {
            now_ms: ms,
            offset_secs: 0,
        }
    }

    #[test]
    fn rejects_deeply_nested_and_oversized_queries() {
        let too_deep = format!("{}a{}", "(".repeat(500), ")".repeat(500));
        let error = parse_query(&too_deep, DefaultOp::And).unwrap_err();
        assert!(error.message.contains("nested too deeply"), "{error:?}");
        let too_many_nots = format!("{}a", "NOT ".repeat(100));
        let error = parse_query(&too_many_nots, DefaultOp::And).unwrap_err();
        assert!(error.message.contains("nested too deeply"), "{error:?}");
        let too_long = "a".repeat(MAX_QUERY_CHARS + 1);
        let error = parse_query(&too_long, DefaultOp::And).unwrap_err();
        assert!(error.message.contains("too long"), "{error:?}");
        let within_limits = format!("{}a{}", "(".repeat(8), ")".repeat(8));
        assert!(parse_query(&within_limits, DefaultOp::And)
            .unwrap()
            .is_some());
    }

    fn row(name: &str) -> MatchRow {
        MatchRow {
            name: name.to_string(),
            path: format!("/home/u/Documents/{name}"),
            folder: "/home/u/Documents".into(),
            kind: classify_kind(name, None, false).to_string(),
            extension: name
                .rsplit_once('.')
                .map(|(_, e)| e.to_string())
                .unwrap_or_default(),
            size: 1000,
            modified_ms: Some(ctx().now_ms),
            created_ms: Some(ctx().now_ms),
            tags: vec!["Work".into()],
            comment: "Quarterly report".into(),
            content: Some("The quick brown fox".into()),
            hidden: false,
            system: false,
        }
    }

    #[test]
    fn parses_terms_phrases_and_quotes() {
        let expr = parse_query(
            "report \"annual budget\" name:\"my file\" tag:Work",
            DefaultOp::And,
        )
        .unwrap()
        .unwrap();
        match expr {
            Expr::And(parts) => assert_eq!(parts.len(), 4),
            _ => panic!("expected AND"),
        }
        let phrase = parse_query("\"annual \\\"budget\\\"\"", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert_eq!(
            phrase,
            Expr::Filter(Filter::Phrase("annual \"budget\"".into()))
        );
        let escaped_colon = parse_query("10\\:30", DefaultOp::And).unwrap().unwrap();
        assert_eq!(escaped_colon, Expr::Filter(Filter::Text("10:30".into())));
        assert!(parse_query("   ", DefaultOp::And).unwrap().is_none());
    }

    #[test]
    fn precedence_not_and_or_and_parentheses() {
        let expr = parse_query("a OR b c", DefaultOp::And).unwrap().unwrap();
        match expr {
            Expr::Or(parts) => {
                assert_eq!(parts[0], Expr::Filter(Filter::Text("a".into())));
                assert_eq!(
                    parts[1],
                    Expr::And(vec![
                        Expr::Filter(Filter::Text("b".into())),
                        Expr::Filter(Filter::Text("c".into())),
                    ])
                );
            }
            other => panic!("unexpected {other:?}"),
        }
        let negated = parse_query("-draft NOT final", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert!(matches!(negated, Expr::And(_)));
        let grouped = parse_query("(a OR b) AND -c", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert!(matches!(grouped, Expr::And(_)));
        let any = parse_query("a b c", DefaultOp::Or).unwrap().unwrap();
        match any {
            Expr::Or(parts) => assert_eq!(parts.len(), 3),
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn rejects_invalid_tokens_with_positions() {
        let err = parse_query("bogus:value", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("Unknown filter"));
        let err = parse_query("kind:nope", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("Unknown kind"));
        let err = parse_query("size:>ten", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("Invalid size"));
        let err = parse_query("\"unterminated", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("Unterminated quote"));
        let err = parse_query("(a OR b", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("closing parenthesis"));
        let err = parse_query("a OR", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("OR needs"));
        let err = parse_query("size:10MB..5MB", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("range"));
        let err = parse_query("modified:2026-13-01", DefaultOp::And).unwrap_err();
        assert!(err.message.contains("Invalid date"));
    }

    #[test]
    fn parses_size_and_date_and_kind_tokens() {
        let expr = parse_query(
            "kind:image,audio ext:png,jpg size:1MB..100MB modified:last7days hidden:false",
            DefaultOp::And,
        )
        .unwrap()
        .unwrap();
        let Expr::And(parts) = expr else { panic!() };
        assert_eq!(parts.len(), 5);
        assert_eq!(
            parts[0],
            Expr::Filter(Filter::Kind(vec!["image".into(), "audio".into()]))
        );
        assert_eq!(
            parts[1],
            Expr::Filter(Filter::Ext(vec!["png".into(), "jpg".into()]))
        );
        assert_eq!(
            parts[2],
            Expr::Filter(Filter::Size(SizeComparison::Range {
                min: 1024 * 1024,
                max: 100 * 1024 * 1024
            }))
        );
        assert_eq!(
            parts[3],
            Expr::Filter(Filter::Modified(DateRange::Preset(DatePreset::Last7Days)))
        );
        assert_eq!(parts[4], Expr::Filter(Filter::Hidden(false)));
        // type:category and type:extension both work.
        assert_eq!(
            parse_query("type:pdf", DefaultOp::And).unwrap().unwrap(),
            Expr::Filter(Filter::Ext(vec!["pdf".into()]))
        );
        assert_eq!(
            parse_query("type:video", DefaultOp::And).unwrap().unwrap(),
            Expr::Filter(Filter::Kind(vec!["video".into()]))
        );
    }

    #[test]
    fn evaluates_case_diacritic_unicode_and_comments() {
        let c = ctx();
        let mut cafe = row("Café Résumé.PDF");
        cafe.tags = vec!["Travail".into()];
        let expr = parse_query("cafe resume", DefaultOp::And).unwrap().unwrap();
        assert!(matches_row(&cafe, &expr, &c));
        let expr = parse_query("tag:travail comment:quarterly content:FOX", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert!(matches_row(&cafe, &expr, &c));
        let expr = parse_query("kind:document ext:pdf", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert!(matches_row(&cafe, &expr, &c));
        let expr = parse_query("name:resume -kind:image", DefaultOp::And)
            .unwrap()
            .unwrap();
        assert!(matches_row(&cafe, &expr, &c));
    }

    #[test]
    fn evaluates_size_ranges_and_relative_dates() {
        let c = ctx();
        let mut r = row("report.pdf");
        r.size = 5 * 1024 * 1024;
        r.modified_ms = Some(c.now_ms - 2 * 3_600_000);
        r.created_ms = Some(c.now_ms - 86_400_000);
        let cases = [
            ("size:>1MB", true),
            ("size:>=5MB size:<=5MB", true),
            ("size:<1MB", false),
            ("size:1MB..10MB", true),
            ("modified:today", true),
            ("modified:yesterday", false),
            ("modified:last7days", true),
            ("created:yesterday", true),
            ("modified:thisyear", true),
            ("modified:2026-12-16", true),
            ("modified:2026-12-15", false),
            ("modified:2026-12-01..2026-12-31", true),
        ];
        for (query, expected) in cases {
            let expr = parse_query(query, DefaultOp::And).unwrap().unwrap();
            assert_eq!(matches_row(&r, &expr, &c), expected, "query: {query}");
        }
    }

    #[test]
    fn local_timezone_respects_date_boundaries() {
        // Instant is 2026-12-16T23:30:00Z; in UTC+2 it is already Dec 17.
        let ms = local_midnight_ms(2026, 12, 16, 0).unwrap() + 23 * 3_600_000 + 30 * 60_000;
        let utc = EvalContext {
            now_ms: ms,
            offset_secs: 0,
        };
        let plus2 = EvalContext {
            now_ms: ms,
            offset_secs: 2 * 3600,
        };
        let expr = parse_query("modified:today", DefaultOp::And)
            .unwrap()
            .unwrap();
        let mut r = row("late.txt");
        r.modified_ms = Some(ms);
        assert!(matches_row(&r, &expr, &utc));
        // Dec 17 local in UTC+2 starts at 22:00Z Dec 16, so 23:30Z is "today"
        // both ways; check an earlier instant that differs.
        let earlier = local_midnight_ms(2026, 12, 16, 0).unwrap() + 23 * 3_600_000 + 30 * 60_000;
        let expr16 = parse_query("modified:2026-12-16", DefaultOp::And)
            .unwrap()
            .unwrap();
        let mut r2 = row("boundary.txt");
        r2.modified_ms = Some(earlier);
        assert!(matches_row(&r2, &expr16, &utc));
        assert!(!matches_row(&r2, &expr16, &plus2));
    }

    #[test]
    fn collects_highlight_terms() {
        let expr = parse_query(
            "hello \"big world\" kind:image content:needle -skip",
            DefaultOp::And,
        )
        .unwrap()
        .unwrap();
        let terms = collect_highlight_terms(&expr);
        assert_eq!(terms, vec!["hello", "big world", "needle"]);
    }
}
