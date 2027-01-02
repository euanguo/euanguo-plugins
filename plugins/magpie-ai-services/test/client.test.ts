import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BbPluginApi, PluginAiServiceDeclaration } from "@get-bb/plugin-sdk";
import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_TOKENS,
  DEFAULT_MODEL,
  DEFAULT_REASONING_EFFORT,
  DEFAULT_TEMPERATURE,
  buildChatCompletionRequest,
  checkMagpieStatus,
  completeWithMagpie,
  extractCompletionText,
  normalizeBaseUrl,
  redactSecret,
  resolveMagpieConfig,
} from "../client.ts";
import plugin from "../server.ts";

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("magpie-ai-services client", () => {
  it("normalizes valid base URLs and rejects unsafe schemes or embedded credentials", () => {
    assert.equal(
      normalizeBaseUrl("http://127.0.0.1:3425/v1///"),
      "http://127.0.0.1:3425/v1",
    );
    assert.equal(
      normalizeBaseUrl("https://example.com/openai/v1/"),
      "https://example.com/openai/v1",
    );
    assert.throws(() => normalizeBaseUrl(""), /must not be empty/);
    assert.throws(() => normalizeBaseUrl("not-a-url"), /Invalid Base URL/);
    assert.throws(() => normalizeBaseUrl("file:///etc/passwd"), /http:\/\/ or https:\/\//);
    assert.throws(
      () => normalizeBaseUrl("http://user:pass@127.0.0.1:3425/v1"),
      /embedded credentials/,
    );
  });

  it("applies defaults and rejects out-of-range settings", () => {
    const cfg = resolveMagpieConfig({});
    assert.equal(cfg.baseUrl, DEFAULT_BASE_URL);
    assert.equal(cfg.model, DEFAULT_MODEL);
    assert.equal(cfg.reasoningEffort, DEFAULT_REASONING_EFFORT);
    assert.equal(cfg.maxTokens, DEFAULT_MAX_TOKENS);
    assert.equal(cfg.temperature, DEFAULT_TEMPERATURE);

    assert.throws(() => resolveMagpieConfig({ model: "   " }), /Model must not be empty/);
    assert.throws(() => resolveMagpieConfig({ maxTokens: 4 }), /between 16 and 4096/);
    assert.throws(() => resolveMagpieConfig({ maxTokens: 128.5 }), /integer/);
    assert.throws(() => resolveMagpieConfig({ temperature: 3 }), /between 0 and 2/);
    assert.throws(
      () => resolveMagpieConfig({ reasoningEffort: "extreme" }),
      /Unsupported reasoningEffort/,
    );
  });

  it("builds completion requests with optional reasoning_effort and bearer token", () => {
    const sampleAuthValue = ["sample", "auth", "marker"].join("-");
    const withEffort = buildChatCompletionRequest(
      resolveMagpieConfig({ apiKey: sampleAuthValue }),
      "Title prompt",
    );
    assert.equal(withEffort.url, "http://127.0.0.1:3425/v1/chat/completions");
    const headers = withEffort.init.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${sampleAuthValue}`);
    assert.deepEqual(JSON.parse(String(withEffort.init.body)), {
      model: DEFAULT_MODEL,
      messages: [{ role: "user", content: "Title prompt" }],
      max_tokens: DEFAULT_MAX_TOKENS,
      temperature: DEFAULT_TEMPERATURE,
      reasoning_effort: "none",
    });

    const withoutEffort = buildChatCompletionRequest(
      resolveMagpieConfig({ reasoningEffort: "default" }),
      "Title prompt",
    );
    assert.equal(
      "reasoning_effort" in JSON.parse(String(withoutEffort.init.body)),
      false,
    );
    assert.equal(
      "Authorization" in (withoutEffort.init.headers as Record<string, string>),
      false,
    );
  });

  it("extracts text strings and content arrays, and diagnoses exhausted reasoning", () => {
    assert.equal(
      extractCompletionText({
        choices: [{ finish_reason: "stop", message: { content: "  Fix build error  " } }],
      }),
      "Fix build error",
    );
    assert.equal(
      extractCompletionText({
        choices: [
          {
            finish_reason: "stop",
            message: { content: [{ type: "text", text: "Part A " }, { type: "text", text: "Part B" }] },
          },
        ],
      }),
      "Part A Part B",
    );
    assert.throws(
      () =>
        extractCompletionText({
          choices: [
            {
              finish_reason: "length",
              message: { content: null, reasoning_content: "Thinking..." },
            },
          ],
        }),
      /reasoning_content/,
    );
  });

  it("completes against mock fetch, forwards abort signal, and redacts secrets on HTTP error", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const okText = await completeWithMagpie(
      { baseUrl: "http://127.0.0.1:3425/v1/", model: "sample/fast" },
      "Summarize commit",
      { signal: controller.signal },
      async (url, init) => {
        assert.equal(url, "http://127.0.0.1:3425/v1/chat/completions");
        seenSignal = init?.signal ?? undefined;
        return makeJsonResponse({
          choices: [{ finish_reason: "stop", message: { content: "feat: add local service" } }],
        });
      },
    );
    assert.equal(okText, "feat: add local service");
    assert.equal(seenSignal, controller.signal);

    const fakeCredential = ["sample", "private", "marker"].join("-");
    const fakeSk = `sk-${"x".repeat(12)}`;
    await assert.rejects(
      () =>
        completeWithMagpie(
          { apiKey: fakeCredential },
          "Title",
          { signal: controller.signal },
          async () =>
            new Response(`unauthorized ${fakeCredential} Bearer abcdef ${fakeSk}`, {
              status: 401,
            }),
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Magpie HTTP 401/);
        assert.equal(err.message.includes(fakeCredential), false);
        assert.equal(err.message.includes(fakeSk), false);
        assert.equal(err.message.includes("Bearer abcdef"), false);
        return true;
      },
    );
  });

  it("redacts explicit and common token patterns", () => {
    assert.equal(
      redactSecret("bad custom-tok Bearer xyz sk-abcdefghij", "custom-tok"),
      "bad [REDACTED] Bearer [REDACTED] sk-[REDACTED]",
    );
  });

  it("reports ready/not-ready from /models probe and handles invalid config", async () => {
    const ready = await checkMagpieStatus({}, async (url, init) => {
      assert.equal(url, "http://127.0.0.1:3425/v1/models");
      assert.equal(init?.method, "GET");
      return makeJsonResponse({ data: [] }, 200);
    });
    assert.deepEqual(ready, { ready: true });

    const httpFail = await checkMagpieStatus({}, async () => new Response("down", { status: 503 }));
    assert.equal(httpFail.ready, false);
    assert.match(httpFail.message ?? "", /HTTP 503/);

    const unreachable = await checkMagpieStatus({}, async () => {
      throw new Error("connect ECONNREFUSED");
    });
    assert.equal(unreachable.ready, false);
    assert.match(unreachable.message ?? "", /ECONNREFUSED/);

    const badConfig = await checkMagpieStatus({ baseUrl: "ftp://127.0.0.1:3425/v1" });
    assert.equal(badConfig.ready, false);
    assert.match(badConfig.message ?? "", /http:\/\/ or https:\/\//);
  });

  it("registers the magpie AI service through bb.experimental_aiServices", async () => {
    let registered: PluginAiServiceDeclaration | undefined;
    let capturedSchema: Record<string, unknown> | undefined;
    const fakeBb = {
      settings: {
        define(schema: Record<string, unknown>) {
          capturedSchema = schema;
          return {
            async get() {
              return {
                baseUrl: DEFAULT_BASE_URL,
                model: DEFAULT_MODEL,
                apiKey: undefined,
                reasoningEffort: DEFAULT_REASONING_EFFORT,
                maxTokens: DEFAULT_MAX_TOKENS,
                temperature: DEFAULT_TEMPERATURE,
                statusTimeoutMs: 1500,
              };
            },
          };
        },
      },
      experimental_aiServices: {
        register(decl: PluginAiServiceDeclaration) {
          registered = decl;
        },
      },
    } as unknown as BbPluginApi;

    plugin(fakeBb);
    assert.ok(capturedSchema);
    assert.equal((capturedSchema.apiKey as { secret?: boolean }).secret, true);
    assert.ok(registered);
    assert.equal(registered.id, "magpie");
    assert.equal(registered.displayName, "Magpie (local)");
    assert.equal(typeof registered.complete, "function");
    assert.equal(typeof registered.status, "function");
  });
});
