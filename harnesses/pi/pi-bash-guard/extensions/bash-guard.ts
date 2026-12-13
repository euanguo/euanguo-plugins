/**
 * Pi runtime guard for `bash` tool calls.
 *
 * 1. Injects a finite process-tree timeout whenever the model omits `timeout`
 *    (300s default, 900s for heavy build/E2E commands, capped at 1800s) so hung
 *    test runners or unclosed event loops are terminated via `killProcessTree`.
 * 2. Blocks high-waste anti-patterns before execution: root-level `find /`,
 *    blind `sleep >= 60s` polling, and missing GNU `timeout` CLI calls on macOS.
 */

const DEFAULT_TIMEOUT_S = 300;
const HEAVY_TIMEOUT_S = 900;
const MAX_TIMEOUT_S = 1800;

const HEAVY_COMMAND_RE =
	/\b(?:playwright|test:e2e|test:mutation|check:static|gradle|gradlew|assemble(?:Debug|Release)|xcodebuild|cargo\s+(?:build|test|check|clippy)|expo\s+run|adb\s+install|(?:bun|npm|pnpm)\s+run\s+(?:test|build|verify(?::[a-z0-9-]+)?))\b/i;

const ROOT_FIND_RE = /(?:^|[;&|(\n])\s*(?:command\s+)?find\s+\/(?=\s|$|[;&|)])/;
const GNU_TIMEOUT_RE =
	/(?:^|[;&|(\n])\s*(?:command\s+)?timeout\s+(?:(?:(?:-s|-k|--signal|--kill-after)\s+\S+|-\S+)\s+)*\d+(?:\.\d+)?[smhd]?(?=\s|$|[;&|)])/;
const LONG_SLEEP_RE = /(?:^|[;&|(\n])\s*(?:command\s+)?sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?=\s|$|[;&|)])/gi;

const SLEEP_UNIT_SECONDS: Record<string, number> = {
	"": 1,
	s: 1,
	m: 60,
	h: 3600,
	d: 86400,
};

function resolveEnvPositiveInt(name: string, fallback: number): number {
	const raw = process.env[name];
	if (!raw) return fallback;
	const parsed = Number(raw);
	return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

/** Remove heredoc bodies and quoted literals so text inside scripts/commit messages does not trigger shell-command guards. */
export function stripQuotedAndHeredocs(command: string): string {
	return command
		.replace(/<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_-]*)['"]?[^\n]*\n[\s\S]*?\n[ \t]*\1(?=\r?\n|$)/g, "\n")
		.replace(/'[^']*'/g, "''")
		.replace(/"(?:\\.|[^"\\])*"/g, '""');
}

export function findBlockedAntiPattern(command: string): string | null {
	const unquoted = stripQuotedAndHeredocs(command);

	if (ROOT_FIND_RE.test(unquoted)) {
		return "禁止从根目录 `/` 执行全盘 find（历史多次耗时 8–10 分钟）。请改用限定目录（如 `.`、`/tmp` 或项目路径）或 `rg --files`。";
	}

	if (GNU_TIMEOUT_RE.test(unquoted)) {
		return "本机 macOS 未安装 GNU `timeout`（执行会报 command not found）。请去掉前缀 `timeout`，改用 bash 工具的 `timeout` 参数（秒），或在独立命令外层用 `perl -e 'alarm 300; exec @ARGV'`。";
	}

	LONG_SLEEP_RE.lastIndex = 0;
	for (let match = LONG_SLEEP_RE.exec(unquoted); match !== null; match = LONG_SLEEP_RE.exec(unquoted)) {
		const amount = Number(match[1]);
		const multiplier = SLEEP_UNIT_SECONDS[match[2]?.toLowerCase() ?? ""] ?? 1;
		if (Number.isFinite(amount) && amount * multiplier >= 60) {
			return "禁止 >=60s 的 `sleep` 盲等轮询。请直接同步运行命令（bash-guard 已自动注入进程树超时兜底），不要用 `& sleep N` 空等。";
		}
	}

	return null;
}

export function resolveTimeoutSeconds(command: string, explicitTimeout: unknown): number {
	if (typeof explicitTimeout === "number" && Number.isFinite(explicitTimeout) && explicitTimeout > 0) {
		return Math.min(explicitTimeout, MAX_TIMEOUT_S);
	}
	const baseDefault = resolveEnvPositiveInt("PI_BASH_GUARD_DEFAULT_TIMEOUT", DEFAULT_TIMEOUT_S);
	const heavyDefault = resolveEnvPositiveInt("PI_BASH_GUARD_HEAVY_TIMEOUT", HEAVY_TIMEOUT_S);
	return HEAVY_COMMAND_RE.test(command) ? Math.max(baseDefault, heavyDefault) : baseDefault;
}

export default function bashGuardExtension(pi: {
	on: (
		event: "tool_call",
		handler: (event: {
			toolName?: string;
			input?: Record<string, unknown>;
		}) => Promise<{ block?: boolean; reason?: string } | undefined>,
	) => void;
}): void {
	pi.on("tool_call", async (event) => {
		if (event?.toolName !== "bash" || !event.input || typeof event.input !== "object") {
			return undefined;
		}
		const command = typeof event.input.command === "string" ? event.input.command : "";
		const blockedReason = findBlockedAntiPattern(command);
		if (blockedReason) {
			return { block: true, reason: blockedReason };
		}
		event.input.timeout = resolveTimeoutSeconds(command, event.input.timeout);
		return undefined;
	});
}
