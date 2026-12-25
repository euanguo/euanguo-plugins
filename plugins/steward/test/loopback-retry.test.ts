import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isTransientLoopbackError,
  retryIdempotentSdkRead,
} from "../server/loopback-retry.ts";

describe("retryIdempotentSdkRead resilience", () => {
  it("retries transient ECONNRESET and AggregateError loopback failures", async () => {
    let attempts = 0;
    const result = await retryIdempotentSdkRead(
      async () => {
        attempts += 1;
        if (attempts === 1) {
          throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
        }
        if (attempts === 2) {
          const inner = Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED",
          });
          throw new TypeError("fetch failed", {
            cause: new AggregateError([inner], "All promises were rejected"),
          });
        }
        return "ok";
      },
      { delaysMs: [1, 1, 1], jitterRatio: 0 },
    );

    assert.equal(result, "ok");
    assert.equal(attempts, 3);
  });

  it("retries ERR_STREAM_PREMATURE_CLOSE with message 'Premature close' up to 3 retries", async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            attempts += 1;
            throw Object.assign(new Error("Premature close"), {
              code: "ERR_STREAM_PREMATURE_CLOSE",
            });
          },
          { delaysMs: [1, 1, 1], jitterRatio: 0 },
        ),
      /Premature close/,
    );
    assert.equal(attempts, 4);
  });

  it("aborts immediately when caller AbortSignal fires", async () => {
    const controller = new AbortController();
    let attempts = 0;

    await assert.rejects(
      () =>
        retryIdempotentSdkRead(
          async () => {
            attempts += 1;
            controller.abort(new Error("client left"));
            throw Object.assign(new Error("reset"), { code: "ECONNRESET" });
          },
          { delaysMs: [50, 50, 50], callerSignal: controller.signal },
        ),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        return true;
      },
    );
    assert.equal(attempts, 1);
  });

  it("never retries HTTP 404 or 409 business errors", async () => {
    for (const status of [404, 409]) {
      const httpErr = Object.assign(new Error(`HTTP ${status}`), {
        name: "BbHttpError",
        status,
      });
      assert.equal(isTransientLoopbackError(httpErr), false);

      let attempts = 0;
      await assert.rejects(
        () =>
          retryIdempotentSdkRead(
            async () => {
              attempts += 1;
              throw httpErr;
            },
            { delaysMs: [1, 1, 1] },
          ),
        (err: unknown) => err === httpErr,
      );
      assert.equal(attempts, 1);
    }
  });
});
