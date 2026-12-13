import { MAX_GLSL_BYTES } from "../constants.ts";

export type GlslShaderDialect = "atmosphere" | "shadertoy" | "ambient";

export const ALLOWED_GLSL_UNIFORMS = new Set([
  // Atmosphere canonical uniforms
  "u_time",
  "u_resolution",
  "u_accent",
  "u_surface",
  "u_dark",
  "u_agentState",
  // Shadertoy / BB Glass compatibility uniforms
  "iTime",
  "iResolution",
  "iMouse",
  "uTime",
  "uRes",
  "uColorA",
  "uColorB",
  "uColorC",
  "uC0",
  "uC1",
  "uC2",
  "uBase",
  // BB Ambient compatibility uniforms
  "u_palette",
  "u_canvas",
  "u_ink",
  "u_agentCount",
  "u_agents",
  "u_rippleCount",
  "u_ripples",
  "u_activity",
  "u_pointer",
]);

export interface GlslValidationResult {
  readonly ok: boolean;
  readonly dialect?: GlslShaderDialect;
  readonly code?: "E_PACK_SIZE_EXCEEDED" | "E_GLSL_UNIFORM_VIOLATION";
  readonly message?: string;
}

function stripGlslComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, "");
}

export function detectGlslDialect(source: string): GlslShaderDialect | null {
  const cleaned = stripGlslComments(source);
  if (/\bvoid\s+mainImage\s*\(/.test(cleaned)) return "shadertoy";
  if (/\bvec3\s+scene\s*\(\s*vec2\b/.test(cleaned)) return "ambient";
  if (/\bvoid\s+main\s*\(/.test(cleaned)) return "atmosphere";
  return null;
}

export function validateGlslFragmentSource(source: string): GlslValidationResult {
  const bytes = new TextEncoder().encode(source).byteLength;
  if (bytes > MAX_GLSL_BYTES) {
    return {
      ok: false,
      code: "E_PACK_SIZE_EXCEEDED",
      message: `GLSL shader exceeds ${MAX_GLSL_BYTES} bytes`,
    };
  }

  const cleaned = stripGlslComments(source);

  if (/^\s*#\s*include\b/m.test(cleaned)) {
    return {
      ok: false,
      code: "E_GLSL_UNIFORM_VIOLATION",
      message: "GLSL #include directives are forbidden in sandboxed shaders",
    };
  }
  // Reject all WebGL1/WebGL2 texture sampler types (sampler2D, sampler2DArray, isampler2D, usampler3D, etc.).
  if (/\b[iu]?sampler\w*\b/.test(cleaned)) {
    return {
      ok: false,
      code: "E_GLSL_UNIFORM_VIOLATION",
      message: "External texture samplers are forbidden in sandboxed shaders",
    };
  }
  // Reject WebGL2 uniform interface blocks and inline `uniform struct { ... }` declarations.
  if (/\buniform\b[^;]*\{/.test(cleaned)) {
    return {
      ok: false,
      code: "E_GLSL_UNIFORM_VIOLATION",
      message: "Uniform interface blocks and struct uniforms are forbidden in sandboxed shaders",
    };
  }

  // Parse full `uniform <qualifiers?> <type> <decl1>, <decl2>;` statements.
  const uniformStmtRe = /\buniform\s+([^;{}]+);/g;
  for (const match of cleaned.matchAll(uniformStmtRe)) {
    const body = match[1]!.trim();
    const withoutType = body.replace(
      /^(?:(?:highp|mediump|lowp|flat|smooth|centroid|layout\s*\([^)]*\))\s+)*[A-Za-z_][A-Za-z0-9_]*\s+/,
      "",
    );
    const declarators = withoutType.split(",");
    for (const decl of declarators) {
      const identMatch = /^\s*([A-Za-z_][A-Za-z0-9_]*)/.exec(decl);
      if (!identMatch) {
        return {
          ok: false,
          code: "E_GLSL_UNIFORM_VIOLATION",
          message: `Unrecognized uniform declaration: "${body.slice(0, 60)}"`,
        };
      }
      const name = identMatch[1]!;
      if (!ALLOWED_GLSL_UNIFORMS.has(name) && !/^p_[a-z][a-z0-9_]{0,23}$/.test(name)) {
        return {
          ok: false,
          code: "E_GLSL_UNIFORM_VIOLATION",
          message: `Uniform "${name}" is outside the Atmosphere/Shadertoy/Ambient sandbox contract`,
        };
      }
    }
  }

  const dialect = detectGlslDialect(cleaned);
  if (!dialect) {
    return {
      ok: false,
      code: "E_GLSL_UNIFORM_VIOLATION",
      message:
        "GLSL fragment shader must declare void main(), Shadertoy void mainImage(out vec4, in vec2), or Ambient vec3 scene(vec2 uv, vec2 p)",
    };
  }
  return { ok: true, dialect };
}
