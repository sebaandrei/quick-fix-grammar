import { describe, expect, it } from "vitest";
import { plainMarkdown } from "./markdown";

describe("plainMarkdown", () => {
  it.each([
    ["plain words", "plain words"],
    ["# not a heading", "\\# not a heading"],
    ["![x](http://a)", "\\!\\[x\\]\\(http://a\\)"],
    ["<img>", "\\<img\\>"],
    ["    not code", "not code"],
    ["one\ntwo", "one  \ntwo"],
  ])("%o -> %o", (input, expected) => {
    expect(plainMarkdown(input)).toBe(expected);
  });
});
