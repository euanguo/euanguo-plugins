import {
  type AcceptanceScenario,
  AcceptanceScenarioSchema,
  canonicalJson,
} from "../../domain/index.ts";
import type { SqlDatabaseLike } from "../../ports/index.ts";
import { nstr, num, type Row, runTx, str } from "./row-helpers.ts";

function parseStrictJsonArray(raw: string, field: string): unknown[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error(`CORRUPT_SCENARIO_JSON: ${field} must be a JSON array`);
  }
  return parsed;
}

function mapScenario(row: Row): AcceptanceScenario {
  const seam = nstr(row, "seam");
  const catchesRaw = nstr(row, "catches_json");
  const missesRaw = nstr(row, "misses_json");
  const benchmarkRaw = nstr(row, "benchmark_requirement_json");
  return AcceptanceScenarioSchema.parse({
    scenarioId: str(row, "scenario_id"),
    sessionId: str(row, "session_id"),
    repoPath: str(row, "repo_path"),
    title: str(row, "title"),
    expectedProducer: str(row, "expected_producer"),
    requiredChecks: parseStrictJsonArray(str(row, "required_checks_json"), "required_checks_json"),
    ...(seam !== null ? { seam } : {}),
    ...(catchesRaw !== null ? { catches: parseStrictJsonArray(catchesRaw, "catches_json") } : {}),
    ...(missesRaw !== null ? { misses: parseStrictJsonArray(missesRaw, "misses_json") } : {}),
    ...(benchmarkRaw !== null ? { benchmarkRequirement: JSON.parse(benchmarkRaw) as unknown } : {}),
    verdict: str(row, "verdict"),
    lastReceiptDigest: nstr(row, "last_receipt_digest"),
    updatedAt: num(row, "updated_at"),
  });
}

function canonicalStringArray(values: readonly string[]): readonly string[] {
  return [...values].sort();
}

function scenarioContractDigest(input: {
  readonly expectedProducer: string;
  readonly requiredChecks: readonly string[];
  readonly seam?: string | undefined;
  readonly catches?: readonly string[] | undefined;
  readonly misses?: readonly string[] | undefined;
  readonly benchmarkRequirement?: unknown;
}): string {
  return canonicalJson({
    expectedProducer: input.expectedProducer,
    requiredChecks: canonicalStringArray(input.requiredChecks),
    seam: input.seam ?? null,
    catches: input.catches !== undefined ? canonicalStringArray(input.catches) : null,
    misses: input.misses !== undefined ? canonicalStringArray(input.misses) : null,
    benchmarkRequirement: input.benchmarkRequirement ?? null,
  });
}

/** Pure driver-agnostic acceptance scenario store with contract-lock enforcement. */
export function createScenarioStore(db: SqlDatabaseLike) {
  function putScenario(
    scenario: AcceptanceScenario,
    options: { readonly authorityGranted?: boolean } = {},
  ): void {
    const valid = AcceptanceScenarioSchema.parse(scenario);
    runTx(db, () => {
      const existingRow = db
        .prepare(
          `SELECT * FROM belay_acceptance_scenarios
           WHERE session_id = ? AND scenario_id = ?`,
        )
        .get(valid.sessionId, valid.scenarioId) as Row | undefined;
      if (existingRow && options.authorityGranted !== true) {
        const existing = mapScenario(existingRow);
        if (scenarioContractDigest(existing) !== scenarioContractDigest(valid)) {
          throw new Error(
            `SCENARIO_CONTRACT_LOCKED: cannot change expectedProducer, requiredChecks, seam, catches, misses, or benchmarkRequirement for "${valid.scenarioId}" without AuthorityPort approval`,
          );
        }
      }
      db.prepare(
        `INSERT INTO belay_acceptance_scenarios
           (session_id, scenario_id, repo_path, title, expected_producer, required_checks_json, seam, catches_json, misses_json, benchmark_requirement_json, verdict, last_receipt_digest, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, scenario_id) DO UPDATE SET
           title = excluded.title,
           expected_producer = excluded.expected_producer,
           required_checks_json = excluded.required_checks_json,
           seam = excluded.seam,
           catches_json = excluded.catches_json,
           misses_json = excluded.misses_json,
           benchmark_requirement_json = excluded.benchmark_requirement_json,
           verdict = excluded.verdict,
           last_receipt_digest = excluded.last_receipt_digest,
           updated_at = excluded.updated_at`,
      ).run(
        valid.sessionId,
        valid.scenarioId,
        valid.repoPath,
        valid.title,
        valid.expectedProducer,
        JSON.stringify(valid.requiredChecks),
        valid.seam ?? null,
        valid.catches !== undefined ? JSON.stringify(valid.catches) : null,
        valid.misses !== undefined ? JSON.stringify(valid.misses) : null,
        valid.benchmarkRequirement !== undefined
          ? JSON.stringify(valid.benchmarkRequirement)
          : null,
        valid.verdict,
        valid.lastReceiptDigest,
        valid.updatedAt,
      );
    });
  }

  function getScenario(sessionId: string, scenarioId: string): AcceptanceScenario | null {
    const row = db
      .prepare(`SELECT * FROM belay_acceptance_scenarios WHERE session_id = ? AND scenario_id = ?`)
      .get(sessionId, scenarioId);
    return row ? mapScenario(row as Row) : null;
  }

  function listScenarios(sessionId?: string): AcceptanceScenario[] {
    const rows = sessionId
      ? db
          .prepare(
            `SELECT * FROM belay_acceptance_scenarios WHERE session_id = ? ORDER BY scenario_id ASC`,
          )
          .all(sessionId)
      : db.prepare(`SELECT * FROM belay_acceptance_scenarios ORDER BY scenario_id ASC`).all();
    return (rows as Row[]).map(mapScenario);
  }

  return { putScenario, getScenario, listScenarios };
}
