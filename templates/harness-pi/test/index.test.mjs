import assert from "node:assert/strict";
import { describe, it } from "node:test";
import registerExtension from "../extensions/index.ts";

describe("__ID__", () => {
  it("exports a registration function", () => {
    assert.equal(typeof registerExtension, "function");
  });
});
