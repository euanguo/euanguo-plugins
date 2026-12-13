#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_SPDX = new Set([
  "MIT",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "0BSD",
  "CC0-1.0",
  "MIT OR Apache-2.0",
  "(MIT OR Apache-2.0)",
  "Apache-2.0 OR MIT",
]);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, "..");
const pkgPath = process.env.ATMOSPHERE_LICENSE_PKG_OVERRIDE ?? path.join(pluginRoot, "package.json");
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));

const deps = Object.keys(pkg.dependencies ?? {});
const violations = [];

for (const depName of deps) {
  const depPkgPath = path.join(pluginRoot, "node_modules", depName, "package.json");
  if (!existsSync(depPkgPath)) {
    violations.push(`${depName}: missing installed package.json at ${depPkgPath}`);
    continue;
  }
  const depPkg = JSON.parse(readFileSync(depPkgPath, "utf8"));
  const lic = typeof depPkg.license === "string" ? depPkg.license.trim() : "";
  if (!ALLOWED_SPDX.has(lic)) {
    violations.push(`${depName}: forbidden or unknown SPDX license "${lic || "UNSPECIFIED"}"`);
  }
}

if (violations.length > 0) {
  console.error("[FAIL] Runtime license audit failed:");
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log(`[OK] Runtime license audit passed (${deps.length} runtime dependencies verified).`);
