import assert from "node:assert/strict";
import { describe, it } from "node:test";
import plugin from "../desktop/plugin.js";

describe("__ID__", () => {
  it("exports plugin descriptor", () => {
    assert.equal(plugin.id, "__ID__");
  });
});
