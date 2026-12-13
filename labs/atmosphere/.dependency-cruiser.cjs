/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular runtime dependencies are forbidden across Atmosphere.",
      from: {},
      to: { circular: true },
    },
    {
      name: "domain-zero-io-and-ui",
      severity: "error",
      comment: "lib/domain/ must remain pure zero-IO/zero-DOM/zero-React/zero-SDK.",
      from: { path: "^lib/domain" },
      to: {
        path: "^(server|lib/runtime|components|bb-ui|app\\.tsx|server\\.ts)|^(node:|react|@get-bb/plugin-sdk|better-sqlite3)",
      },
    },
    {
      name: "domain-no-node-core",
      severity: "error",
      comment: "lib/domain/ must not import any Node.js built-in core module (node:fs, fs, node:sqlite, child_process, etc.).",
      from: { path: "^lib/domain" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "runtime-no-server-or-react",
      severity: "error",
      comment: "lib/runtime/ runs inside BB contentScript and must not import server, React, or root SDK.",
      from: { path: "^lib/runtime" },
      to: {
        path: "^(server|components|bb-ui|app\\.tsx|server\\.ts)|^(node:|react|@get-bb/plugin-sdk$|better-sqlite3)",
      },
    },
    {
      name: "runtime-no-node-core",
      severity: "error",
      comment: "lib/runtime/ runs in browser contentScript and must not import Node.js built-in core modules.",
      from: { path: "^lib/runtime" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "frontend-no-root-sdk-or-server-runtime",
      severity: "error",
      comment: "Frontend files must import @get-bb/plugin-sdk/app (never root SDK) and never import server runtime modules.",
      from: { path: "^(app\\.tsx|components)" },
      to: {
        path: "^(server/(?!contract\\.ts).*\\.ts|server\\.ts)|^(node:|better-sqlite3|@get-bb/plugin-sdk$)",
      },
    },
    {
      name: "frontend-no-node-core",
      severity: "error",
      comment: "Frontend browser bundle must not import Node.js built-in core modules.",
      from: { path: "^(app\\.tsx|components)" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "components-no-engine-loop",
      severity: "error",
      comment: "React Studio components communicate via lib/runtime/bridge.ts and must not mount runtime loops/DOM directly.",
      from: { path: "^components" },
      to: {
        path: "^lib/runtime/(engine-loop|mount|dom-compositor|webgl-backdrop|composer-particles|composer-particles-draw)\\.ts",
      },
    },
    {
      name: "server-no-frontend",
      severity: "error",
      comment: "Server modules must not import frontend components, runtime scripts, or React.",
      from: { path: "^(server\\.ts|server/)" },
      to: {
        path: "^(app\\.tsx|components|bb-ui|lib/runtime)|^(react|@get-bb/plugin-sdk/app)",
      },
    },
    {
      name: "no-cross-plugin-imports",
      severity: "error",
      comment: "plugins/atmosphere must stay strictly decoupled from sibling plugins.",
      from: {},
      to: { path: "\\.\\./\\.\\./plugins/" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules|bb-ui|dist" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".js", ".mjs"],
    },
  },
};
