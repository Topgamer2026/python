// Optional visual directives in an assistant reply, kept byte-identical in
// server/src and web/src/lib (same pattern as sports.js). The AI planner is
// asked for strict JSON, so these tags may appear after the JSON object; the
// agent strips them before parsing the plan and passes them along separately.

const IMAGE_TAG = /<image-generate\s+prompt\s*=\s*(?:"([^"]*)"|'([^']*)')\s*\/?>/gi;
const SVG_TAG = /<svg\b[\s\S]*?<\/svg\s*>/gi;
const TAG_TOKEN = /<\/?([A-Za-z][A-Za-z0-9:-]*)\b([^<>]*)>/g;
const ATTR_TOKEN = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const ACTIVE_BLOCK = /<(script|style|foreignObject|iframe|object|embed|link|meta|animate|set)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const ACTIVE_TAG = /<(script|style|foreignObject|iframe|object|embed|link|meta|animate|set)\b[^>]*\/?>/gi;
const DANGEROUS_VALUE = /javascript:|expression\s*\(|[\u0000-\u001f<>]/i;
const INTERNAL_REF = /^url\(\s*#[A-Za-z0-9_-]+\s*\)$/i;

const MAX_SVG_LENGTH = 20000;

// Only these elements and attributes survive. Anything else is dropped rather
// than escaped so a model cannot smuggle active content into an inline SVG.
const SVG_ELEMENTS = new Set([
  "svg", "g", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon",
  "text", "tspan", "defs", "lineargradient", "radialgradient", "stop", "clippath",
  "mask", "use", "symbol", "title", "desc", "marker", "pattern",
]);

const SVG_ATTRIBUTES = new Set([
  "xmlns", "viewbox", "preserveaspectratio", "width", "height", "x", "y",
  "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "d", "points",
  "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin",
  "stroke-dasharray", "stroke-dashoffset", "fill-opacity", "stroke-opacity",
  "opacity", "transform", "font-family", "font-size", "font-weight",
  "text-anchor", "dominant-baseline", "offset", "stop-color", "stop-opacity",
  "id", "href", "xlink:href",
]);

// Pollinations' keyless, browser-friendly image endpoint. The newer
// gen.pollinations.ai/image route now requires a key, so keep this one.
export function imageUrl(prompt, { width = 768, height = 768 } = {}) {
  const clean = String(prompt ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return `https://image.pollinations.ai/prompt/${encodeURIComponent(clean)}?width=${width}&height=${height}&nologo=true`;
}

function escapeText(value) {
  return String(value)
    .replace(/&(?!(?:#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(value) {
  return escapeText(value).replace(/"/g, "&quot;");
}

function sanitizeTag(raw, name, attrText) {
  const tag = name.toLowerCase();
  if (!SVG_ELEMENTS.has(tag)) return "";
  if (raw.startsWith("</")) return `</${tag}>`;

  const attrs = [];
  const seen = new Set();
  for (const match of attrText.matchAll(ATTR_TOKEN)) {
    const key = match[1].toLowerCase();
    if (!SVG_ATTRIBUTES.has(key) || seen.has(key)) continue;
    const value = match[2] ?? match[3] ?? "";
    if (DANGEROUS_VALUE.test(value)) continue;
    // Internal references only (e.g. fill="url(#shade)" or href="#shape"),
    // never a remote URL that could track the user or load active content.
    if (/url\s*\(/i.test(value) && !INTERNAL_REF.test(value)) continue;
    if ((key === "href" || key === "xlink:href") && !/^#[A-Za-z0-9_-]+$/.test(value)) continue;
    seen.add(key);
    attrs.push(`${match[1]}="${escapeAttr(value)}"`);
  }
  if (tag === "svg" && !seen.has("xmlns")) attrs.unshift('xmlns="http://www.w3.org/2000/svg"');
  const selfClosing = /\/\s*>$/.test(raw) ? " /" : "";
  return `<${tag}${attrs.length ? ` ${attrs.join(" ")}` : ""}${selfClosing}>`;
}

// Allow a small, graphics-only subset of SVG. Returns "" for anything that
// is not a complete SVG document after cleaning.
export function sanitizeSvg(raw) {
  let source = String(raw ?? "").trim();
  if (!/^<svg\b/i.test(source) || !/<\/svg\s*>$/i.test(source)) return "";
  source = source
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "")
    .replace(/<!DOCTYPE[^>]*>/gi, "")
    .replace(ACTIVE_BLOCK, "")
    .replace(ACTIVE_TAG, "");

  let html = "";
  let cursor = 0;
  for (const match of source.matchAll(TAG_TOKEN)) {
    html += escapeText(source.slice(cursor, match.index));
    html += sanitizeTag(match[0], match[1], match[2]);
    cursor = match.index + match[0].length;
  }
  html += escapeText(source.slice(cursor));
  if (!/^<svg\b/i.test(html) || !/<\/svg\s*>$/i.test(html)) return "";
  if (html.length > MAX_SVG_LENGTH) return "";
  return html;
}

function findVisualTags(text) {
  const source = String(text ?? "");
  const found = [];
  for (const [kind, pattern] of [["image", IMAGE_TAG], ["svg", SVG_TAG]]) {
    pattern.lastIndex = 0;
    for (const match of source.matchAll(pattern)) {
      found.push({
        start: match.index,
        end: match.index + match[0].length,
        kind,
        raw: match[0],
        prompt: kind === "image" ? (match[1] ?? match[2] ?? "") : "",
      });
    }
  }
  return found
    .sort((a, b) => a.start - b.start)
    .filter((tag, i, all) => i === 0 || tag.start >= all[i - 1].end);
}

function visualSegment(visual) {
  if (!visual) return null;
  if (visual.type === "image") {
    const prompt = String(visual.prompt ?? "").replace(/\s+/g, " ").trim();
    const url = visual.url || imageUrl(prompt);
    return url ? { type: "image", prompt, url } : null;
  }
  if (visual.type === "svg") {
    const html = sanitizeSvg(visual.svg ?? visual.raw ?? "");
    return html ? { type: "svg", html } : null;
  }
  return null;
}

function segmentForTag(tag) {
  if (tag.kind === "image") return visualSegment({ type: "image", prompt: tag.prompt });
  return visualSegment({ type: "svg", svg: tag.raw });
}

// Strip directives from a raw AI reply so the strict JSON planner still
// parses. Returns the cleaned text plus structured visuals for the UI.
export function extractVisuals(text) {
  const source = String(text ?? "");
  const tags = findVisualTags(source);
  const visuals = [];
  let cleaned = "";
  let cursor = 0;
  for (const tag of tags) {
    const segment = segmentForTag(tag);
    if (!segment) continue; // unusable directive: keep it in the text as-is
    cleaned += source.slice(cursor, tag.start);
    visuals.push(segment.type === "image"
      ? { type: "image", prompt: segment.prompt, url: segment.url }
      : { type: "svg", svg: segment.html });
    cursor = tag.end;
  }
  cleaned += source.slice(cursor);
  return { text: cleaned, visuals };
}

// Split assistant text into renderable pieces. Both inline tags and visuals
// returned by the agent are supported, so old and new clients both work.
export function parseMessageContent(text, visuals = []) {
  const source = String(text ?? "");
  const tags = findVisualTags(source);
  const segments = [];
  let cursor = 0;
  for (const tag of tags) {
    if (tag.start > cursor) segments.push({ type: "text", text: source.slice(cursor, tag.start) });
    const segment = segmentForTag(tag);
    if (segment) segments.push(segment);
    cursor = tag.end;
  }
  if (cursor < source.length) segments.push({ type: "text", text: source.slice(cursor) });
  for (const visual of visuals || []) {
    const segment = visualSegment(visual);
    if (segment) segments.push(segment);
  }
  return segments.length ? segments : [{ type: "text", text: source }];
}
