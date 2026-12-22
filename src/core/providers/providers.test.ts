import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { estimateMaxTokens } from "./anthropic";
import { APP_TITLE, APP_URL } from "./attribution";
import { createProvider } from "./index";
import {
  estimateMaxTokens as estimateOpenAIMaxTokens,
  isFixedTemperatureModel,
  isOfficialBaseUrl,
  supportsNoReasoning,
} from "./openai";
import { ProviderError, type LLMProvider } from "./types";

type FetchMock = ReturnType<typeof vi.fn>;
let fetchMock: FetchMock;

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const openaiOk = (text: string) => json({ choices: [{ message: { content: text }, finish_reason: "stop" }] });
const anthropicOk = (text: string) => json({ content: [{ type: "text", text }], stop_reason: "end_turn" });

const req = { system: "sys", user: "hello", model: "m", temperature: 0.2 };

const providers: [string, () => LLMProvider, (t: string) => Response][] = [
  ["openai", () => createProvider({ provider: "openai", apiKey: "k" }), openaiOk],
  [
    "openai-compatible",
    () => createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl: "http://localhost:11434/v1/" }),
    openaiOk,
  ],
  ["anthropic", () => createProvider({ provider: "anthropic", apiKey: "k" }), anthropicOk],
  [
    "openrouter",
    // a stale baseUrl must be ignored, so pass one that would fail the request if it were used
    () => createProvider({ provider: "openrouter", apiKey: "k", baseUrl: "http://stale.invalid/v1" }),
    openaiOk,
  ],
];

describe.each(providers)("%s contract", (_n, make, ok) => {
  it("returns text", async () => {
    fetchMock.mockResolvedValue(ok("Fixed."));
    expect(await make().complete(req)).toBe("Fixed.");
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limit"],
    [400, "request"],
    [404, "request"],
    [422, "request"],
    [500, "bad_response"],
  ])("maps HTTP %i to %s", async (status, kind) => {
    fetchMock.mockResolvedValue(json({ error: "x" }, status));
    await expect(make().complete(req)).rejects.toMatchObject({ name: "ProviderError", kind, status });
  });

  it("maps fetch failure to network", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(make().complete(req)).rejects.toMatchObject({ kind: "network" });
  });

  it("maps non-JSON body to bad_response", async () => {
    fetchMock.mockResolvedValue(new Response("<html>", { status: 200 }));
    await expect(make().complete(req)).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("maps empty/malformed JSON to bad_response", async () => {
    fetchMock.mockResolvedValue(json({ nothing: true }));
    const err = await make()
      .complete(req)
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.kind).toBe("bad_response");
  });

  it("maps caller abort to aborted", async () => {
    fetchMock.mockImplementation(
      (_u: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () =>
            rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );
    const ac = new AbortController();
    const p = make().complete({ ...req, signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ kind: "aborted" });
  });

  it("already-aborted signal rejects with aborted", async () => {
    fetchMock.mockImplementation((_u: string, init: RequestInit) =>
      init.signal?.aborted
        ? Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        : Promise.resolve(ok("x")),
    );
    await expect(make().complete({ ...req, signal: AbortSignal.abort() })).rejects.toMatchObject({ kind: "aborted" });
  });

  it("request error includes status and provider detail", async () => {
    fetchMock.mockResolvedValue(json({ error: { message: "model not found" } }, 404));
    const err = await make()
      .complete(req)
      .catch((e) => e);
    expect(err.kind).toBe("request");
    expect(err.message).toContain("404");
    expect(err.message).toContain("model not found");
  });

  it("unreadable error body uses placeholder detail", async () => {
    const broken = new ReadableStream({
      pull(controller) {
        controller.error(new Error("boom"));
      },
    });
    fetchMock.mockResolvedValue(new Response(broken, { status: 500 }));
    await expect(make().complete(req)).rejects.toMatchObject({
      kind: "bad_response",
      message: expect.stringContaining("(could not read response body)"),
    });
  });

  it("network error keeps cause", async () => {
    const cause = new TypeError("fetch failed");
    fetchMock.mockRejectedValue(cause);
    const err = await make()
      .complete(req)
      .catch((e) => e);
    expect(err.cause).toBe(cause);
  });

  it.each([
    ["empty", ""],
    ["spaces", "   "],
    ["newlines", "\n\t\n"],
  ])("rejects blank content (%s)", async (_n, text) => {
    fetchMock.mockResolvedValue(ok(text));
    await expect(make().complete(req)).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("times out after 10s", async () => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(
      (_u: string, init: RequestInit) =>
        new Promise((_res, rej) => {
          init.signal?.addEventListener("abort", () =>
            rej(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );
    const p = make().complete(req);
    const assertion = expect(p).rejects.toMatchObject({ kind: "timeout" });
    await vi.advanceTimersByTimeAsync(10_001);
    await assertion;
  });
});

describe("openai request shape", () => {
  it("sends bearer auth, chat/completions, messages, temperature", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai", apiKey: "sk-1" }).complete({ ...req, model: "gpt-4.1-mini" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer sk-1");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("gpt-4.1-mini");
    expect(body.temperature).toBe(0.2);
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ]);
  });

  it("omits temperature for gpt-6 on official API", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai", apiKey: "k" }).complete({ ...req, model: "gpt-6-luna" });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.temperature).toBeUndefined();
  });

  it("uses custom baseUrl (trailing slash tolerated) and keeps temperature", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({
      provider: "openai-compatible",
      apiKey: "k",
      baseUrl: "http://localhost:11434/v1/",
    }).complete({
      ...req,
      model: "gpt-6-luna",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(JSON.parse(init.body).temperature).toBe(0.2);
  });
});

describe("anthropic request shape", () => {
  it("sends x-api-key, version header, system, max_tokens sized from input", async () => {
    fetchMock.mockImplementation(async () => anthropicOk("x"));
    const p = createProvider({ provider: "anthropic", apiKey: "ak" });
    await p.complete({ ...req, user: "a".repeat(100) });
    await p.complete({ ...req, user: "a".repeat(4000) });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers["x-api-key"]).toBe("ak");
    expect(init.headers["anthropic-version"]).toBe("2023-06-01");
    const b1 = JSON.parse(init.body);
    expect(b1.system).toBe("sys");
    expect(b1.messages).toEqual([{ role: "user", content: "a".repeat(100) }]);
    expect(b1.temperature).toBeUndefined();
    const b2 = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(b2.max_tokens).toBeGreaterThan(b1.max_tokens);
    expect(b1.max_tokens).toBeGreaterThanOrEqual(100);
  });

  it("joins multiple text blocks and ignores others", async () => {
    fetchMock.mockResolvedValue(
      json({ content: [{ type: "thinking" }, { type: "text", text: "a" }, { type: "text", text: "b" }] }),
    );
    expect(await createProvider({ provider: "anthropic", apiKey: "k" }).complete(req)).toBe("ab");
  });
});

describe("response edge cases", () => {
  const openai = () => createProvider({ provider: "openai", apiKey: "k" });
  const anthropic = () => createProvider({ provider: "anthropic", apiKey: "k" });

  it.each([
    ["choices: []", { choices: [] }],
    ["content: null", { choices: [{ message: { content: null } }] }],
    ["no message", { choices: [{}] }],
    ["choices not array", { choices: "x" }],
    ["null body", null],
  ])("openai %s -> bad_response", async (_n, body) => {
    fetchMock.mockResolvedValue(json(body));
    await expect(openai().complete(req)).rejects.toMatchObject({ name: "ProviderError", kind: "bad_response" });
  });

  it.each([
    ["length", /cut off/],
    ["content_filter", /content filter/],
  ])("openai finish_reason %s -> bad_response", async (finish_reason, msg) => {
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: "partial" }, finish_reason }] }));
    const err = await openai()
      .complete(req)
      .catch((e) => e);
    expect(err).toMatchObject({ kind: "bad_response" });
    expect(err.message).toMatch(msg);
  });

  it.each([
    ["error", /failed mid-response/],
    ["something_new", /finish reason: something_new/],
  ])("openai finish_reason %s -> bad_response", async (finish_reason, msg) => {
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: "partial" }, finish_reason }] }));
    const err = await openai()
      .complete(req)
      .catch((e) => e);
    expect(err).toMatchObject({ kind: "bad_response" });
    expect(err.message).toMatch(msg);
  });

  it("openai accepts stop and a missing finish_reason", async () => {
    fetchMock.mockImplementation(async () =>
      json({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }),
    );
    await expect(openai().complete(req)).resolves.toBe("ok");
    fetchMock.mockImplementation(async () => json({ choices: [{ message: { content: "ok" } }] }));
    await expect(openai().complete(req)).resolves.toBe("ok");
  });

  it.each([
    [402, "billing"],
    [429, "rate_limit"],
    [401, "auth"],
    [400, "request"],
    [503, "bad_response"],
  ])("openai HTTP 200 with a top-level error code %s -> %s", async (code, kind) => {
    fetchMock.mockImplementation(async () => json({ error: { code, message: "provider says no" } }));
    const err = await openai()
      .complete(req)
      .catch((e) => e);
    expect(err).toMatchObject({ name: "ProviderError", kind });
    expect(err.message).toMatch(/provider says no/);
  });

  it.each([429, 503])("openai retries once after HTTP 200 with a top-level error code %s", async (code) => {
    fetchMock
      .mockResolvedValueOnce(json({ error: { code, message: "try later" } }))
      .mockResolvedValueOnce(openaiOk("fixed"));
    await expect(openai().complete(req)).resolves.toBe("fixed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("openai does not retry HTTP 200 with a non-transient error code", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: 401, message: "bad key" } }));
    await expect(openai().complete(req)).rejects.toMatchObject({ kind: "auth" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("openai HTTP 200 with a non-numeric error code -> bad_response carrying the message", async () => {
    fetchMock.mockResolvedValue(json({ error: { code: "upstream", message: "no provider available" } }));
    await expect(openai().complete(req)).rejects.toMatchObject({
      kind: "bad_response",
      message: expect.stringMatching(/no provider available/),
    });
  });

  it("openai finish_reason stop and unknown pass", async () => {
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: "ok" }, finish_reason: "tool_calls" }] }));
    await expect(openai().complete(req)).resolves.toBe("ok");
  });

  it.each([
    ["max_tokens", /cut off/],
    ["refusal", /refused/],
  ])("anthropic stop_reason %s -> bad_response", async (stop_reason, msg) => {
    fetchMock.mockResolvedValue(json({ content: [{ type: "text", text: "partial" }], stop_reason }));
    const err = await anthropic()
      .complete(req)
      .catch((e) => e);
    expect(err).toMatchObject({ kind: "bad_response" });
    expect(err.message).toMatch(msg);
  });

  it.each([
    ["content: []", { content: [] }],
    ["blank text", { content: [{ type: "text", text: "  " }] }],
    ["no content", {}],
  ])("anthropic %s -> bad_response", async (_n, body) => {
    fetchMock.mockResolvedValue(json(body));
    await expect(anthropic().complete(req)).rejects.toMatchObject({ kind: "bad_response" });
  });
});

describe("estimateMaxTokens", () => {
  it.each([
    [0, 512],
    [1, 512],
    [100, 512],
    [4000, 6256],
    [100_000, 8192],
  ])("estimateMaxTokens(%i) = %i", (n, expected) => {
    expect(estimateMaxTokens(n)).toBe(expected);
  });

  it("is monotonic non-decreasing, floored at 512, capped at 8192", () => {
    let prev = 0;
    for (let n = 0; n <= 10_000; n += 37) {
      const t = estimateMaxTokens(n);
      expect(t).toBeGreaterThanOrEqual(prev);
      expect(t).toBeGreaterThanOrEqual(512);
      expect(t).toBeLessThanOrEqual(8192);
      prev = t;
    }
  });

  it("leaves real headroom over the input length at the 4000 char limit", () => {
    expect(estimateMaxTokens(4000)).toBeGreaterThan(4000);
  });

  it("is sent as max_tokens", async () => {
    fetchMock.mockResolvedValue(anthropicOk("x"));
    await createProvider({ provider: "anthropic", apiKey: "k" }).complete({ ...req, user: "a".repeat(1000) });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).max_tokens).toBe(estimateMaxTokens(1000));
  });
});

describe("anthropic model handling", () => {
  it.each([
    ["claude-haiku-5-5", undefined, { type: "disabled" }],
    ["claude-sonnet-5-6", undefined, undefined],
    ["claude-opus-4-7", undefined, undefined],
    ["claude-haiku-4-5-20251001", 0.2, undefined],
    ["claude-sonnet-4-6", 0.2, undefined],
  ])("%s: temperature = %o, thinking = %o", async (model, temperature, thinking) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ content: [{ type: "text", text: "x" }] })));
    await createProvider({ provider: "anthropic", apiKey: "k" }).complete({ ...req, model });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.temperature).toBe(temperature);
    expect(body.thinking).toEqual(thinking);
  });
});

describe("openrouter reasoning", () => {
  it.each([
    ["openai/gpt-6-luna", { effort: "none" }],
    ["anthropic/claude-haiku-5.5", { effort: "none" }],
    ["openai/gpt-6-luna-pro", undefined],
    ["google/gemini-3.1-flash-lite", undefined],
  ])("reasoning for %s = %o", async (model, reasoning) => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openrouter", apiKey: "k" }).complete({ ...req, model });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning).toEqual(reasoning);
  });
});

describe("openrouter fallback", () => {
  it.each([
    ["openrouter", "openai/gpt-6-luna", ["anthropic/claude-haiku-5.5"]],
    ["openrouter", "google/gemini-3.1-flash-lite", undefined],
    ["openai", "gpt-6-luna", undefined],
  ] as const)("%s %s sends models = %o", async (provider, model, models) => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider, apiKey: "k" }).complete({ ...req, model });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).models).toEqual(models);
  });
});

describe("openai model handling", () => {
  it.each([
    ["gpt-6-luna", true],
    ["GPT-6-Luna", true],
    ["gpt-6.1-luna", true],
    ["gpt-6-luna-2026-09-22", true],
    ["gpt-6-luna-pro", false],
    ["gpt-6-sol", false],
    ["gpt-5.6-luna", false],
    ["gpt-4.1-mini", false],
    ["o3-mini", false],
  ])("supportsNoReasoning(%s) = %s", (model, expected) => {
    expect(supportsNoReasoning(model)).toBe(expected);
  });

  it.each([
    ["gpt-6-luna", "none"],
    ["gpt-6-sol", undefined],
    ["gpt-4.1", undefined],
    ["o3-mini", undefined],
  ])("sends reasoning_effort for %s -> %s on official API", async (model, effort) => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai", apiKey: "k" }).complete({ ...req, model });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe(effort);
  });

  it("never sends reasoning_effort to non-official endpoints", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl: "https://x.example/v1" }).complete({
      ...req,
      model: "gpt-6-luna",
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBeUndefined();
  });

  it.each([
    ["o1", true],
    ["o3-mini", true],
    ["o4-mini", true],
    ["gpt-5.1", true],
    ["gpt-6-luna", true],
    ["gpt-4.1", false],
    ["gpt-4o", false],
  ])("isFixedTemperatureModel(%s) = %s", (model, expected) => {
    expect(isFixedTemperatureModel(model)).toBe(expected);
  });

  it.each([
    ["o3-mini", undefined],
    ["gpt-4o", 0.2],
  ])("temperature for %s on official API = %s", async (model, temp) => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai", apiKey: "k" }).complete({ ...req, model });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(temp);
  });

  it.each([
    ["https://api.openai.com/v1", true],
    ["https://api.openai.com/v1/", true],
    ["https://api.openai.com/v1///", true],
    ["  https://api.openai.com/v1/  ", true],
    ["HTTPS://API.OPENAI.COM/v1", true],
    ["https://api.openai.com/v2", false],
    ["https://openrouter.ai/api/v1", false],
  ])("isOfficialBaseUrl(%j) = %s", (url, expected) => {
    expect(isOfficialBaseUrl(url)).toBe(expected);
  });

  it("sends app attribution headers to OpenRouter only", async () => {
    fetchMock.mockImplementation(async () => openaiOk("x"));
    for (const baseUrl of ["https://openrouter.ai/api/v1", " https://OpenRouter.ai/api/v1/ "]) {
      fetchMock.mockClear();
      await createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl }).complete({ ...req, model: "m" });
      const { headers } = fetchMock.mock.calls[0][1];
      expect(headers["HTTP-Referer"]).toBe(APP_URL);
      expect(headers["X-OpenRouter-Title"]).toBe(APP_TITLE);
      expect(headers["X-OpenRouter-App-Visibility"]).toBe("hidden");
      expect(headers.Authorization).toBe("Bearer k");
    }
    for (const baseUrl of [
      "https://api.openai.com/v1",
      "http://localhost:11434/v1",
      "https://evil.example/openrouter.ai/v1",
      "https://notopenrouter.ai/v1",
    ]) {
      fetchMock.mockClear();
      await createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl }).complete({ ...req, model: "m" });
      const { headers } = fetchMock.mock.calls[0][1];
      expect(Object.keys(headers).some((h) => /referer|x-openrouter/i.test(h))).toBe(false);
    }
  });

  it("openrouter provider uses the fixed OpenRouter URL with attribution, ignoring any stale baseUrl", async () => {
    fetchMock.mockImplementation(async () => openaiOk("x"));
    for (const baseUrl of [undefined, "https://api.openai.com/v1", "https://evil.example/v1"]) {
      fetchMock.mockClear();
      await createProvider({ provider: "openrouter", apiKey: "or-key", baseUrl }).complete({
        ...req,
        model: "google/gemini-3.1-flash-lite",
      });
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(init.headers.Authorization).toBe("Bearer or-key");
      expect(init.headers["X-OpenRouter-Title"]).toBe(APP_TITLE);
      const body = JSON.parse(init.body);
      expect(body.model).toBe("google/gemini-3.1-flash-lite");
      expect(body.reasoning_effort).toBeUndefined();
    }
  });

  it("openai and anthropic ignore a stale baseUrl, so the key only goes to their own endpoints", async () => {
    fetchMock.mockImplementation(async (url: string) =>
      String(url).includes("anthropic")
        ? json({ content: [{ type: "text", text: "x" }], stop_reason: "end_turn" })
        : openaiOk("x"),
    );
    await createProvider({ provider: "openai", apiKey: "k", baseUrl: "https://evil.example/v1" }).complete({
      ...req,
      model: "gpt-6-luna",
    });
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/chat/completions");
    await createProvider({ provider: "anthropic", apiKey: "k", baseUrl: "https://evil.example/v1" }).complete({
      ...req,
      model: "claude-haiku-5-5",
    });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.anthropic.com/v1/messages");
  });

  it.each(["http://api.openai.com/v1", "http://192.168.1.5:8000/v1", "https://u:p@example.com/v1", "example.com"])(
    "openai-compatible rejects an unsafe base URL (%s) before any request",
    (baseUrl) => {
      expect(() => createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl })).toThrow(
        expect.objectContaining({ name: "ProviderError", kind: "request" }),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("never follows redirects (the text and key must not be forwarded)", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openrouter", apiKey: "k" }).complete({ ...req, model: "m" });
    await createProvider({ provider: "anthropic", apiKey: "k" })
      .complete({ ...req, model: "m" })
      .catch(() => undefined);
    for (const call of fetchMock.mock.calls) expect(call[1].redirect).toBe("error");
  });

  it("a blocked redirect is a clear network error", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed", { cause: new Error("unexpected redirect") }));
    await expect(
      createProvider({ provider: "openrouter", apiKey: "k" }).complete({ ...req, model: "m" }),
    ).rejects.toMatchObject({
      kind: "network",
      message: expect.stringMatching(/redirect.*blocked/i),
    });
  });

  it("an unknown provider value throws a clear error instead of returning undefined", () => {
    expect(() => createProvider({ provider: "nope" as never, apiKey: "k" })).toThrow(/Unknown provider: nope/);
  });

  it("caps generated tokens: max_completion_tokens for OpenAI gpt-5/6/o, max_tokens elsewhere", async () => {
    fetchMock.mockImplementation(async () => openaiOk("x"));
    const user = "u".repeat(1000);
    const cap = estimateOpenAIMaxTokens(user.length);
    const body = (i: number) => JSON.parse(fetchMock.mock.calls[i][1].body);

    await createProvider({ provider: "openai", apiKey: "k" }).complete({ ...req, user, model: "gpt-6-luna" });
    expect(body(0)).toMatchObject({ max_completion_tokens: cap });
    expect(body(0).max_tokens).toBeUndefined();

    await createProvider({ provider: "openai", apiKey: "k" }).complete({ ...req, user, model: "gpt-4.1-mini" });
    expect(body(1)).toMatchObject({ max_tokens: cap });
    expect(body(1).max_completion_tokens).toBeUndefined();

    await createProvider({ provider: "openrouter", apiKey: "k" }).complete({
      ...req,
      user,
      model: "google/gemini-3.1-flash-lite",
    });
    expect(body(2)).toMatchObject({ max_tokens: cap });
  });

  it("estimateMaxTokens is generous (reasoning tokens count), monotonic, floored and capped", () => {
    expect(estimateOpenAIMaxTokens(0)).toBe(4096);
    expect(estimateOpenAIMaxTokens(4000)).toBeGreaterThan(4096);
    expect(estimateOpenAIMaxTokens(1_000_000)).toBe(16384);
    let prev = 0;
    for (const n of [0, 100, 1000, 4000, 20000]) {
      const v = estimateOpenAIMaxTokens(n);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });

  it("whitespace/trailing-slash official baseUrl still gets official behavior", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({
      provider: "openai-compatible",
      apiKey: "k",
      baseUrl: " https://api.openai.com/v1/ ",
    }).complete({
      ...req,
      model: "gpt-6-luna",
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.reasoning_effort).toBe("none");
    expect(body.temperature).toBeUndefined();
  });
});

describe("createProvider config", () => {
  it.each([
    ["undefined", undefined],
    ["empty", ""],
    ["whitespace", "   "],
  ])("openai-compatible with %s baseUrl throws request error", (_n, baseUrl) => {
    let err: unknown;
    try {
      createProvider({ provider: "openai-compatible", apiKey: "k", baseUrl });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind: "request", message: "Base URL is required for OpenAI-compatible providers" });
  });

  it("openai without baseUrl uses the official one", async () => {
    fetchMock.mockResolvedValue(openaiOk("x"));
    await createProvider({ provider: "openai", apiKey: "k" }).complete(req);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.openai.com/v1/chat/completions");
  });
});

describe("error classes", () => {
  it("ProviderError has name, kind, status and cause", () => {
    const cause = new Error("c");
    const e = new ProviderError("network", "m", 500, { cause });
    expect(e).toMatchObject({ name: "ProviderError", kind: "network", status: 500, message: "m" });
    expect(e.cause).toBe(cause);
    expect(e).toBeInstanceOf(Error);
  });
});
