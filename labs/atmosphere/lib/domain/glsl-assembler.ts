import { validateGlslFragmentSource } from "./glsl-validator.ts";
import type { ShaderDialect } from "./pack-schema.ts";

export type BuiltinShaderPresetId =
  | "aurora"
  | "flow"
  | "nebula"
  | "waves"
  | "silk"
  | "contours";

export const BUILTIN_SHADER_SOURCES: Record<BuiltinShaderPresetId, string> = {
  aurora: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.25;
  float w1 = fbm(vec2(p.x * 1.4 + t * 0.35, t * 0.15));
  float w2 = fbm(vec2(p.x * 2.1 - t * 0.28, 6.4 + t * 0.12));
  float y1 = 0.64 + 0.18 * (w1 - 0.5) * 2.0;
  float y2 = 0.36 + 0.20 * (w2 - 0.5) * 2.0;
  float b1 = exp(-pow((uv.y - y1) * 2.8, 2.0));
  float b2 = exp(-pow((uv.y - y2) * 2.4, 2.0));
  vec3 col = mix(u_canvas, u_palette[0], b1 * (0.68 + 0.32 * w1));
  col = mix(col, mix(u_palette[1], u_palette[2], w2), b2 * 0.68);
  col += u_palette[3] * u_activity * 0.16 * exp(-pow((uv.y - 0.82) * 4.0, 2.0));
  return col;
}`,
  flow: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.2;
  float n1 = fbm(p * 1.4 + vec2(t * 0.25, -t * 0.18));
  float n2 = fbm(p * 2.1 + vec2(-t * 0.2, t * 0.26) + 4.7);
  vec3 col = mix(u_canvas, u_palette[0], smoothstep(0.25, 0.85, n1));
  col = mix(col, u_palette[1], smoothstep(0.42, 0.94, n2) * 0.65);
  col = mix(col, u_palette[2], smoothstep(0.55, 0.98, n1 * n2 * 1.4) * 0.45);
  return col;
}`,
  nebula: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.15;
  float ang = fbm(p * 1.5 + t * 0.12) * 6.2831;
  vec2 q = p + 0.22 * vec2(cos(ang), sin(ang));
  float d1 = fbm(q * 2.0 + t * 0.18);
  float d2 = fbm(q * 3.2 - t * 0.14 + 5.0);
  vec3 col = mix(u_canvas, u_palette[2], smoothstep(0.3, 0.9, d1));
  col = mix(col, u_palette[0], smoothstep(0.48, 0.98, d2) * 0.7);
  col += u_palette[1] * smoothstep(0.66, 1.0, d1 * d2 * 1.6) * 0.35;
  return col;
}`,
  waves: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.3;
  float s1 = sin(p.x * 3.8 + t * 0.8 + sin(t * 0.3) * 1.6);
  float s2 = sin(p.x * 6.2 - t * 0.65 + 1.7);
  float y1 = 0.56 + 0.10 * s1;
  float y2 = 0.36 + 0.08 * s2;
  vec3 col = mix(u_canvas, u_palette[0] * 0.85, smoothstep(y1 + 0.26, y1 - 0.3, uv.y));
  col = mix(col, u_palette[1] * 0.8, smoothstep(y2 + 0.22, y2 - 0.28, uv.y) * 0.72);
  return col;
}`,
  silk: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.25;
  float fold = sin(p.x * 3.6 + p.y * 2.4 + sin(p.y * 2.8 - t * 0.5) * 1.6);
  float light = pow(0.5 + 0.5 * fold, 2.2);
  vec3 col = mix(u_canvas, u_palette[0] * 0.7, light);
  col = mix(col, u_palette[1], pow(0.5 + 0.5 * sin(fold * 2.5 + p.y * 2.0), 6.0) * 0.45);
  return col;
}`,
  contours: `vec3 scene(vec2 uv, vec2 p) {
  float t = u_time * 0.14;
  float h = fbm(p * 2.4 + vec2(t * 0.2, -t * 0.12));
  float bands = abs(fract(h * 9.0) - 0.5);
  float line = 1.0 - smoothstep(0.02, 0.08, bands);
  vec3 base = mix(u_canvas, u_palette[0], h * 0.45);
  return mix(base, u_palette[1], line * 0.55);
}`,
};

export interface AssembledGlslResult {
  readonly ok: true;
  readonly dialect: ShaderDialect;
  readonly code: string;
  readonly sourceLineOffset: number;
}

export interface FailedGlslResult {
  readonly ok: false;
  readonly code: "E_PACK_SIZE_EXCEEDED" | "E_GLSL_UNIFORM_VIOLATION";
  readonly message: string;
}

export type AssembleGlslOutcome = AssembledGlslResult | FailedGlslResult;

const UNIFIED_PRELUDE = `#version 300 es
precision highp float;

// Atmosphere canonical uniforms
uniform float u_time;
uniform vec2 u_resolution;
uniform vec3 u_accent;
uniform vec3 u_surface;
uniform float u_dark;
uniform vec4 u_agentState;

// Shadertoy & BB Glass compatibility uniforms
uniform vec3 iResolution;
uniform float iTime;
uniform vec4 iMouse;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uColorC;
uniform vec3 uC0;
uniform vec3 uC1;
uniform vec3 uC2;
uniform vec3 uBase;

// BB Ambient compatibility uniforms
uniform vec3 u_palette[4];
uniform vec3 u_canvas;
uniform vec3 u_ink;
uniform int u_agentCount;
uniform vec4 u_agents[16];
uniform int u_rippleCount;
uniform vec4 u_ripples[12];
uniform float u_activity;
uniform vec2 u_pointer;

out vec4 atmoFragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}

vec2 toP(vec2 uv) {
  return (uv - 0.5) * vec2(u_resolution.x / max(1.0, u_resolution.y), 1.0);
}

vec3 pal(float t) {
  float x = fract(t) * 4.0;
  int i = clamp(int(floor(x)), 0, 3);
  return mix(u_palette[i], u_palette[(i + 1) % 4], smoothstep(0.0, 1.0, fract(x)));
}

vec3 ramp(float t) {
  float x = clamp(t, 0.0, 1.0) * 3.0;
  int i = int(min(floor(x), 2.0));
  return mix(u_palette[i], u_palette[i + 1], smoothstep(0.0, 1.0, x - float(i)));
}
`;

// Preserve line count (replace stripped directives with blank lines) so
// remapGlslLog maps WebGL compiler errors 1:1 back to the user's original lines.
function stripRedundantBoilerplate(source: string): string {
  return source
    .replace(/^[ \t]*#\s*version\s+[^\n]*/gm, "")
    .replace(/^[ \t]*precision\s+(?:highp|mediump|lowp)\s+float\s*;/gm, "")
    .replace(
      /^[ \t]*uniform\s+(?:highp\s+|mediump\s+|lowp\s+)?\w+\s+(?:u_time|u_resolution|u_accent|u_surface|u_dark|u_agentState|iResolution|iTime|iMouse|uRes|uTime|uColorA|uColorB|uColorC|uC0|uC1|uC2|uBase|u_palette|u_canvas|u_ink|u_agentCount|u_agents|u_rippleCount|u_ripples|u_activity|u_pointer)(?:\s*\[\s*\d+\s*\])?\s*;/gm,
      "",
    );
}

function collectExtraParamUniforms(source: string): string {
  const seen = new Set<string>();
  const matches = source.matchAll(/\b(p_[a-z][a-z0-9_]{0,23})\b/g);
  const declared = new Set<string>();
  for (const m of source.matchAll(/\buniform\s+float\s+(p_[a-z][a-z0-9_]{0,23})\s*;/g)) {
    declared.add(m[1]!);
  }
  const lines: string[] = [];
  for (const m of matches) {
    const id = m[1]!;
    if (!seen.has(id) && !declared.has(id)) {
      seen.add(id);
      lines.push(`uniform float ${id};`);
    }
  }
  return lines.join("\n");
}

/**
 * Validates and assembles Atmosphere (`void main()`), Shadertoy/BB Glass (`void mainImage()`),
 * or BB Ambient (`vec3 scene(vec2 uv, vec2 p)`) fragment shaders into one unified WebGL2 ES 3.00 source.
 */
export function assembleGlsl300Es(rawSource: string): AssembleGlslOutcome {
  const check = validateGlslFragmentSource(rawSource);
  if (!check.ok || !check.dialect) {
    return {
      ok: false,
      code: check.code ?? "E_GLSL_UNIFORM_VIOLATION",
      message: check.message ?? "Invalid GLSL fragment shader",
    };
  }

  const dialect = check.dialect;
  const cleaned = stripRedundantBoilerplate(rawSource);
  const extraParams = dialect === "ambient" ? collectExtraParamUniforms(cleaned) : "";
  const fragCompat = dialect === "atmosphere" ? "#define gl_FragColor atmoFragColor\n" : "";

  const head = `${UNIFIED_PRELUDE}${extraParams ? `${extraParams}\n` : ""}${fragCompat}`;
  const sourceLineOffset = head.split("\n").length - 1;

  let epilogue = "";
  if (dialect === "shadertoy") {
    epilogue = `\nvoid main() {\n  vec4 col = vec4(0.0);\n  mainImage(col, gl_FragCoord.xy);\n  atmoFragColor = vec4(clamp(col.rgb, 0.0, 1.0), 1.0);\n}\n`;
  } else if (dialect === "ambient") {
    epilogue = `\nvoid main() {\n  vec2 uv = gl_FragCoord.xy / max(vec2(1.0), u_resolution);\n  vec2 p = (gl_FragCoord.xy - 0.5 * u_resolution) / max(1.0, u_resolution.y);\n  atmoFragColor = vec4(clamp(scene(uv, p), 0.0, 1.0), 1.0);\n}\n`;
  }

  return {
    ok: true,
    dialect,
    code: `${head}${cleaned}\n${epilogue}`,
    sourceLineOffset,
  };
}

export function remapGlslLog(log: string, sourceLineOffset: number): string {
  return log
    .replace(/ERROR:\s*(\d+):(\d+):/g, (_match, file: string, line: string) => {
      const userLine = Number(line) - sourceLineOffset;
      return userLine > 0 ? `ERROR: line ${userLine}:` : `ERROR: ${file}:${line} (prelude):`;
    })
    .replace(/\u0000/g, "")
    .trim();
}
