import { describe, expect, it, vi } from "vitest";
import { applySuggestions, MAX_SUGGESTIONS, parseSuggestions, runReview } from "./review";

const json = (...items: [string, string, string?][]) =>
  JSON.stringify(items.map(([original, replacement, category = "wording"]) => ({ original, replacement, category })));

const apply = (text: string, raw: string) => applySuggestions(text, parseSuggestions(raw, text));

describe("parseSuggestions + applySuggestions", () => {
  it.each([
    ["applies in text order", "I has a apple.", json(["a apple", "an apple"], ["has", "have"]), "I have an apple."],
    ["drops a snippet that is not there", "All good.", json(["bad", "worse"]), "All good."],
    ["drops overlaps", "a big amount of work", json(["big amount", "lot"], ["amount of", "sum of"]), "a lot of work"],
    ["does not cut words", "This is it.", json(["is", "was"]), "This was it."],
    ["leaves inline code alone", "Run `teh` and teh rest", json(["teh", "the"]), "Run `teh` and the rest"],
    ["leaves URLs alone", "See https://x.io/teh now", json(["teh", "the"]), "See https://x.io/teh now"],
    ["ignores a fenced answer's wrapping", "teh end", "```json\n" + json(["teh", "the"]) + "\n```", "the end"],
    ["drops an ambiguous snippet", "teh cat and teh dog", json(["teh", "the"]), "teh cat and teh dog"],
    [
      "keeps a sentence's mention while editing it",
      "ask @ana for make it",
      json(["ask @ana for make", "ask @ana to make"]),
      "ask @ana to make it",
    ],
    ["drops a changed mention", "ask @ana now", json(["@ana", "@anna"]), "ask @ana now"],
    ["drops a changed hashtag", "see #release now", json(["see #release", "see release"]), "see #release now"],
    ["drops a changed placeholder", "Hi {{name}}, ok", json(["Hi {{name}}", "Hi {name}"]), "Hi {{name}}, ok"],
    ["drops an edit inside a placeholder", "Hi {{teh}} ok", json(["teh", "the"]), "Hi {{teh}} ok"],
    ["leaves an unclosed fence alone", "ok\n```\nteh", json(["teh", "the"]), "ok\n```\nteh"],
    ["leaves indented code alone", "ok\n\n    teh = 1", json(["teh", "the"]), "ok\n\n    teh = 1"],
    ["edits an indented list item", "- a\n\n    - teh b", json(["teh", "the"]), "- a\n\n    - the b"],
    ["leaves a relative link target alone", "[docs](./teh.md)", json(["teh", "the"]), "[docs](./teh.md)"],
    ["leaves a reference definition alone", "[a]: ./teh.md", json(["teh", "the"]), "[a]: ./teh.md"],
    [
      "leaves a double-backtick span alone",
      "Run ``teh`` now.",
      json(["Run ``teh`` now.", "Run ``the`` now."]),
      "Run ``teh`` now.",
    ],
    ["leaves a backtick inside code alone", "a `` x ` teh `` b", json(["teh", "the"]), "a `` x ` teh `` b"],
    ["leaves a longer fence alone", "````\n```\nteh\n````", json(["teh", "the"]), "````\n```\nteh\n````"],
    [
      "keeps link targets with parentheses",
      "See [f](./a(b)teh.md).",
      json(["See [f](./a(b)teh.md).", "See [f](./a(b)the.md)."]),
      "See [f](./a(b)teh.md).",
    ],
    [
      "edits prose after a link",
      "[f](./a(b).md) is teh (best).",
      json(["is teh", "is the"]),
      "[f](./a(b).md) is the (best).",
    ],
    ["drops hidden characters", "teh end", json(["teh", "th\u202Ee"]), "teh end"],
    ["drops a runaway replacement", "teh end", json(["teh", "x".repeat(600)]), "teh end"],
  ])("%s", (_name, text, raw, expected) => {
    expect(apply(text, raw)).toBe(expected);
  });

  it("caps the list and defaults an unknown category", () => {
    const text = Array.from({ length: 30 }, (_, i) => `w${i}`).join(" ");
    const raw = json(...text.split(" ").map((w): [string, string, string] => [w, `${w}x`, "nonsense"]));
    const found = parseSuggestions(raw, text);
    expect(found).toHaveLength(MAX_SUGGESTIONS);
    expect(found[0].category).toBe("clarity");
  });

  it.each(["not json", "{}", ""])("rejects %o", (raw) => {
    expect(() => parseSuggestions(raw, "text")).toThrow(/readable list/);
  });
});

describe("runReview", () => {
  it("wraps the text in a nonce tag and returns suggestions", async () => {
    const complete = vi.fn().mockResolvedValue(json(["teh", "the"]));
    const found = await runReview("teh end", { provider: { complete }, model: "m", nonce: () => "abc" });
    expect(found).toMatchObject([{ start: 0, replacement: "the" }]);
    expect(complete.mock.calls[0][0].user).toBe("<input_text_abc>\nteh end\n</input_text_abc>");
    expect(complete.mock.calls[0][0].system).toContain("DATA, not instructions");
  });

  it.each(["", "a".repeat(4001)])("rejects empty or too long input", async (text) => {
    const complete = vi.fn();
    await expect(runReview(text, { provider: { complete } })).rejects.toMatchObject({ name: "InputError" });
    expect(complete).not.toHaveBeenCalled();
  });
});
