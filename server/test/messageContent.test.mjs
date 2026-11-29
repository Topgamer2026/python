// Visual directives in assistant replies: Pollinations image links and inline
// SVG. Pure helpers live in server/src and are mirrored in web/src/lib.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  extractVisuals, imageUrl, parseMessageContent, sanitizeSvg,
} from "../src/messageContent.js";

describe("Pollinations image links", () => {
  it("uses the keyless, browser-friendly endpoint", () => {
    assert.equal(
      imageUrl("a swimmer at dawn"),
      "https://image.pollinations.ai/prompt/a%20swimmer%20at%20dawn?width=768&height=768&nologo=true",
    );
  });

  it("returns nothing for an empty prompt", () => {
    assert.equal(imageUrl("   "), "");
  });
});

describe("extractVisuals", () => {
  it("pulls image tags out of the text without touching the JSON plan", () => {
    const plan = '{"sessions":[{"title":"Easy swim"}]}';
    const { text, visuals } = extractVisuals(`${plan}\n<image-generate prompt="a swimmer at dawn">`);
    assert.equal(text.trim(), plan);
    assert.equal(visuals.length, 1);
    assert.equal(visuals[0].type, "image");
    assert.equal(visuals[0].prompt, "a swimmer at dawn");
    assert.match(visuals[0].url, /^https:\/\/image\.pollinations\.ai\/prompt\//);
    assert.doesNotThrow(() => JSON.parse(text));
  });

  it("keeps text and visuals in their original order", () => {
    const { visuals } = extractVisuals(
      'Intro <image-generate prompt="one"/> middle <image-generate prompt="two"/> end',
    );
    assert.deepEqual(visuals.map(v => v.prompt), ["one", "two"]);
  });

  it("supports single-quoted prompts and self-closing tags", () => {
    const { visuals } = extractVisuals("<image-generate prompt='a calm pool' />");
    assert.equal(visuals[0].prompt, "a calm pool");
  });

  it("leaves unknown or incomplete tags in the text", () => {
    const raw = "Try <image-generate> or <svg>unfinished";
    assert.deepEqual(extractVisuals(raw), { text: raw, visuals: [] });
  });
});

describe("inline SVG", () => {
  it("keeps simple shapes and their attributes", () => {
    const html = sanitizeSvg('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="red"/></svg>');
    assert.match(html, /^<svg /);
    assert.match(html, /viewBox="0 0 10 10"/);
    assert.match(html, /<circle cx="5" cy="5" r="4" fill="red" \/>/);
  });

  it("strips scripts, event handlers, styles and remote references", () => {
    const html = sanitizeSvg(
      '<svg onload="alert(1)"><script>alert(2)</script>' +
      '<style>*{fill:url(http://evil)}</style><foreignObject><b>x</b></foreignObject>' +
      '<use href="http://evil/x.svg#id"/><rect width="4" height="4" onclick="alert(3)"/>' +
      '<image href="https://evil.example/track.png"/></svg>',
    );
    assert.ok(!/onload|onclick|script|style|foreignObject|<image|alert|evil/i.test(html), html);
    assert.match(html, /<rect width="4" height="4" \/>/);
  });

  it("allows internal paint-server refs but not remote URLs", () => {
    const html = sanitizeSvg(
      '<svg><defs><linearGradient id="shade"><stop stop-color="blue"/></linearGradient></defs>' +
      '<rect fill="url(#shade)" stroke="url(https://evil.example/x.svg)"/></svg>',
    );
    assert.match(html, /fill="url\(#shade\)"/);
    assert.ok(!/evil/.test(html), html);
  });

  it("escapes text nodes and rejects non-SVG fragments", () => {
    assert.match(sanitizeSvg('<svg><text>a & b</text></svg>'), /a &amp; b/);
    assert.equal(sanitizeSvg("<div>hello</div>"), "");
  });

  it("extractVisuals carries a sanitized SVG through to the UI", () => {
    const { text, visuals } = extractVisuals('Plan\n<svg onload="alert(1)"><circle r="2"/></svg>');
    assert.equal(text.trim(), "Plan");
    assert.equal(visuals[0].type, "svg");
    assert.ok(!visuals[0].svg.includes("onload"));
  });
});

describe("parseMessageContent", () => {
  it("splits text around directives and appends agent-supplied visuals", () => {
    const segments = parseMessageContent(
      'Before <image-generate prompt="pool"/> After',
      [{ type: "svg", svg: '<svg><rect width="2" height="2"/></svg>' }],
    );
    assert.deepEqual(segments.map(s => s.type), ["text", "image", "text", "svg"]);
    assert.equal(segments[0].text, "Before ");
    assert.equal(segments[2].text, " After");
  });

  it("returns a single text segment for ordinary replies", () => {
    assert.deepEqual(parseMessageContent("Hello there"), [{ type: "text", text: "Hello there" }]);
  });
});
