import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import bashGuardExtension, {
	findBlockedAntiPattern,
	resolveTimeoutSeconds,
	stripQuotedAndHeredocs,
} from "../extensions/bash-guard.ts";

afterEach(() => {
	delete process.env.PI_BASH_GUARD_DEFAULT_TIMEOUT;
	delete process.env.PI_BASH_GUARD_HEAVY_TIMEOUT;
});

describe("stripQuotedAndHeredocs", () => {
	it("strips single/double quoted strings and heredoc bodies", () => {
		const cmd = `python3 - <<'PY'\ntime.sleep(120)\nfind /\nPY\ngit commit -m "ban find / and sleep 240" && echo 'timeout 300 ok'`;
		const stripped = stripQuotedAndHeredocs(cmd);
		assert.doesNotMatch(stripped, /sleep|find \/|timeout 300/);
	});

	it("handles escaped quotes inside double-quoted literals", () => {
		const cmd = 'rg -n "escaped \\"timeout 300\\" match" src/';
		const stripped = stripQuotedAndHeredocs(cmd);
		assert.equal(stripped, 'rg -n "" src/');
	});
});

describe("resolveTimeoutSeconds", () => {
	it("uses default 300s and heavy 900s buckets when omitted or invalid", () => {
		assert.equal(resolveTimeoutSeconds("bun test foo.test.ts", undefined), 300);
		assert.equal(resolveTimeoutSeconds("echo hi", 0), 300);
		assert.equal(resolveTimeoutSeconds("echo hi", -5), 300);
		assert.equal(resolveTimeoutSeconds("echo hi", Number.NaN), 300);

		for (const cmd of [
			"bun run test:e2e -- e2e/smoke.spec.ts",
			"bunx playwright test",
			"./gradlew assembleDebug",
			"cargo test --workspace",
			"xcodebuild -scheme App build",
			"npm run verify:mobile",
			"pnpm run build",
		]) {
			assert.equal(resolveTimeoutSeconds(cmd, undefined), 900, `expected 900s for ${cmd}`);
		}
	});

	it("preserves positive explicit timeout up to 1800s cap", () => {
		assert.equal(resolveTimeoutSeconds("echo hi", 45), 45);
		assert.equal(resolveTimeoutSeconds("bun run test:e2e", 1200), 1200);
		assert.equal(resolveTimeoutSeconds("echo hi", 99999), 1800);
	});

	it("supports PI_BASH_GUARD_DEFAULT_TIMEOUT and PI_BASH_GUARD_HEAVY_TIMEOUT overrides", () => {
		process.env.PI_BASH_GUARD_DEFAULT_TIMEOUT = "180";
		process.env.PI_BASH_GUARD_HEAVY_TIMEOUT = "1200";
		assert.equal(resolveTimeoutSeconds("git status", undefined), 180);
		assert.equal(resolveTimeoutSeconds("cargo build", undefined), 1200);

		process.env.PI_BASH_GUARD_DEFAULT_TIMEOUT = "invalid";
		process.env.PI_BASH_GUARD_HEAVY_TIMEOUT = "-10";
		assert.equal(resolveTimeoutSeconds("git status", undefined), 300);
		assert.equal(resolveTimeoutSeconds("cargo build", undefined), 900);
	});
});

describe("findBlockedAntiPattern", () => {
	it("blocks root find / but allows scoped find paths and quoted text", () => {
		assert.match(findBlockedAntiPattern("find / -name foo") ?? "", /根目录/);
		assert.match(findBlockedAntiPattern("cd /tmp && command find /") ?? "", /根目录/);
		assert.equal(findBlockedAntiPattern("find /tmp -name foo"), null);
		assert.equal(findBlockedAntiPattern("find . -name '*.ts'"), null);
		assert.equal(findBlockedAntiPattern('git commit -m "ban find /"'), null);
	});

	it("blocks GNU timeout wrapper but allows flags and perl alarm", () => {
		assert.match(findBlockedAntiPattern("timeout 300 bun test a.test.ts") ?? "", /GNU/);
		assert.match(findBlockedAntiPattern("timeout -s KILL 90s npm test") ?? "", /GNU/);
		assert.match(findBlockedAntiPattern("timeout -k 5 300 npm test") ?? "", /GNU/);
		assert.match(findBlockedAntiPattern("timeout --foreground 300 npm test") ?? "", /GNU/);
		assert.equal(findBlockedAntiPattern("bun test --timeout 15000 a.test.ts"), null);
		assert.equal(findBlockedAntiPattern("perl -e 'alarm 300; exec @ARGV' bun test a.test.ts"), null);
		assert.equal(findBlockedAntiPattern('rg -n "timeout 300" src/'), null);
	});

	it("blocks >=60s sleep polling across units while allowing short waits and scripts", () => {
		assert.match(findBlockedAntiPattern("sleep 60") ?? "", /sleep/);
		assert.match(findBlockedAntiPattern("sleep 2m") ?? "", /sleep/);
		assert.match(findBlockedAntiPattern("sleep 1h") ?? "", /sleep/);
		assert.match(findBlockedAntiPattern("(bun test > /tmp/a.log) & sleep 240; tail /tmp/a.log") ?? "", /sleep/);
		assert.equal(findBlockedAntiPattern("sleep 15 && curl -s http://127.0.0.1:3000"), null);
		assert.equal(findBlockedAntiPattern("sleep 59.5"), null);
		assert.equal(findBlockedAntiPattern("python3 - <<'PY'\nimport time\ntime.sleep(120)\nPY"), null);
	});
});

describe("bashGuardExtension", () => {
	function createHarness() {
		let handler;
		bashGuardExtension({
			on(event, fn) {
				assert.equal(event, "tool_call");
				handler = fn;
			},
		});
		assert.equal(typeof handler, "function");
		return handler;
	}

	it("ignores non-bash tools and malformed events", async () => {
		const handler = createHarness();
		assert.equal(await handler({ toolName: "read", input: { path: "/tmp/a" } }), undefined);
		assert.equal(await handler({ toolName: "bash" }), undefined);
		assert.equal(await handler({}), undefined);
	});

	it("blocks anti-patterns without mutating timeout and injects timeouts otherwise", async () => {
		const handler = createHarness();

		const blockedInput = { command: "find / -name foo" };
		const blockedResult = await handler({ toolName: "bash", input: blockedInput });
		assert.equal(blockedResult?.block, true);
		assert.match(blockedResult?.reason ?? "", /根目录/);
		assert.equal("timeout" in blockedInput, false);

		const normalInput = { command: "git status" };
		assert.equal(await handler({ toolName: "bash", input: normalInput }), undefined);
		assert.equal(normalInput.timeout, 300);

		const heavyInput = { command: "bun run test:e2e -- --reporter=list" };
		assert.equal(await handler({ toolName: "bash", input: heavyInput }), undefined);
		assert.equal(heavyInput.timeout, 900);
	});
});
