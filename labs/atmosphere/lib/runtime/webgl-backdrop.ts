import {
  assembleGlsl300Es,
  BUILTIN_SHADER_SOURCES,
  remapGlslLog,
} from "../domain/glsl-assembler.ts";
import type { AtmospherePackV1 } from "../domain/pack-schema.ts";

const VERTEX_SOURCE = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}`;

const PIXEL_BUDGET = 600_000;
const QUARANTINE_FRAME_MS = 50;
const QUARANTINE_STRIKES = 3;

export interface BackdropThemeSnapshot {
  readonly canvas: readonly [number, number, number];
  readonly accent: readonly [number, number, number];
  readonly ink: readonly [number, number, number];
  readonly dark: boolean;
}

export interface BackdropAgentUniforms {
  readonly streaming: number;
  readonly waiting: number;
  readonly error: number;
  readonly activity: number;
}

export interface WebglBackdropController {
  setShader(
    pack: AtmospherePackV1,
    theme: BackdropThemeSnapshot,
  ): { ok: boolean; error?: string };
  render(
    elapsedSeconds: number,
    theme: BackdropThemeSnapshot,
    agent: BackdropAgentUniforms,
  ): void;
  isActive(): boolean;
  dispose(): void;
}

function hexToUnitRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return [0.2, 0.6, 1.0];
  return [
    Number.parseInt(clean.slice(0, 2), 16) / 255,
    Number.parseInt(clean.slice(2, 4), 16) / 255,
    Number.parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function resolveRenderSize(width: number, height: number): [number, number] {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const scale = Math.min(1, Math.sqrt(PIXEL_BUDGET / (w * h)), 2048 / Math.max(w, h));
  return [Math.max(1, Math.floor(w * scale)), Math.max(1, Math.floor(h * scale))];
}

function compileProgram(
  gl: WebGL2RenderingContext,
  fragmentCode: string,
  lineOffset: number,
): { ok: true; program: WebGLProgram } | { ok: false; error: string } {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  if (!vs || !fs || !program) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
    return { ok: false, error: "Could not allocate WebGL2 shader objects." };
  }
  try {
    gl.shaderSource(vs, VERTEX_SOURCE);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      return { ok: false, error: gl.getShaderInfoLog(vs) || "Vertex compile failed" };
    }
    gl.shaderSource(fs, fragmentCode);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) || "Fragment compile failed";
      return { ok: false, error: remapGlslLog(log, lineOffset) };
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || "Program link failed";
      gl.deleteProgram(program);
      return { ok: false, error: remapGlslLog(log, lineOffset) };
    }
    return { ok: true, program };
  } finally {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
  }
}

function initGeometryBuffer(gl: WebGL2RenderingContext): WebGLBuffer | null {
  const buf = gl.createBuffer();
  if (!buf) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  return buf;
}

export function createWebglBackdrop(
  container: HTMLElement,
  options?: {
    onContextLost?: () => void;
    onContextRestored?: () => void;
    onQuarantine?: () => void;
  },
): WebglBackdropController | null {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  canvas.dataset.atmosphereShaderCanvas = "true";
  Object.assign(canvas.style, {
    width: "100%",
    height: "100%",
    display: "block",
    pointerEvents: "none",
  });

  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    });
  } catch {
    return null;
  }
  if (!gl) return null;

  const gpu = gl;
  let buffer = initGeometryBuffer(gpu);
  if (!buffer) {
    gpu.getExtension("WEBGL_lose_context")?.loseContext();
    return null;
  }

  let program: WebGLProgram | null = null;
  let compiledKey = "";
  let lastPack: AtmospherePackV1 | null = null;
  let lastTheme: BackdropThemeSnapshot | null = null;
  let paletteFlat = new Float32Array(new ArrayBuffer(12 * 4));
  let speedScale = 0.5;
  let lost = false;
  let disposed = false;
  let slowFrameStrikes = 0;
  let quarantined = false;
  let uniforms: Record<string, WebGLUniformLocation | null> = {};

  const UNIFORM_NAMES = [
    "u_time",
    "u_resolution",
    "u_accent",
    "u_surface",
    "u_dark",
    "u_agentState",
    "iResolution",
    "iTime",
    "iMouse",
    "uRes",
    "uTime",
    "uColorA",
    "uColorB",
    "uColorC",
    "uC0",
    "uC1",
    "uC2",
    "uBase",
    "u_palette",
    "u_canvas",
    "u_ink",
    "u_agentCount",
    "u_rippleCount",
    "u_activity",
    "u_pointer",
  ] as const;

  function derivePalette(
    pack: AtmospherePackV1,
    theme: BackdropThemeSnapshot,
  ): Float32Array<ArrayBuffer> {
    const b = pack.layers.backdrop;
    const out = new Float32Array(new ArrayBuffer(12 * 4));
    if (b.kind === "shader" && b.tintMode === "custom" && b.customColors && b.customColors.length >= 3) {
      const c0 = hexToUnitRgb(b.customColors[0]!);
      const c1 = hexToUnitRgb(b.customColors[1]!);
      const c2 = hexToUnitRgb(b.customColors[2]!);
      const c3 = b.customColors[3] ? hexToUnitRgb(b.customColors[3]) : c0;
      out.set([...c0, ...c1, ...c2, ...c3]);
      return out;
    }
    const [ar, ag, ab] = theme.accent;
    const [cr, cg, cb] = theme.canvas;
    // Generate a complementary cool/harmonic secondary tone from accent so Aurora has clear two-tone depth.
    const hR = Math.min(1, ab * 0.72 + 0.16);
    const hG = Math.min(1, ar * 0.55 + ag * 0.35 + 0.18);
    const hB = Math.min(1, Math.max(ab, ar * 0.85) + 0.15);
    out.set([
      ar, ag, ab,
      hR, hG, hB,
      Math.min(1, cr * 0.45 + ar * 0.35 + hB * 0.2),
      Math.min(1, cg * 0.45 + ag * 0.35 + hG * 0.2),
      Math.min(1, cb * 0.45 + ab * 0.35 + hR * 0.2),
      theme.ink[0], theme.ink[1], theme.ink[2],
    ]);
    return out;
  }

  function applyShader(
    pack: AtmospherePackV1,
    theme: BackdropThemeSnapshot,
  ): { ok: boolean; error?: string } {
    if (disposed || lost) return { ok: false, error: "WebGL2 context unavailable" };
    const b = pack.layers.backdrop;
    if (b.kind !== "shader") return { ok: false, error: "Backdrop is not shader mode" };
    lastPack = pack;
    lastTheme = theme;
    speedScale = b.speed;
    paletteFlat = derivePalette(pack, theme);

    const rawSource =
      b.preset === "custom" && b.customGlsl
        ? b.customGlsl
        : BUILTIN_SHADER_SOURCES[b.preset === "custom" ? "aurora" : b.preset];
    const nextKey = `${b.preset}:${rawSource}`;
    if (nextKey === compiledKey && program) {
      return { ok: true };
    }

    const assembled = assembleGlsl300Es(rawSource);
    if (!assembled.ok) {
      return { ok: false, error: `${assembled.code}: ${assembled.message}` };
    }
    const compiled = compileProgram(gpu, assembled.code, assembled.sourceLineOffset);
    if (!compiled.ok) {
      return { ok: false, error: compiled.error };
    }
    if (program) gpu.deleteProgram(program);
    program = compiled.program;
    compiledKey = nextKey;
    slowFrameStrikes = 0;
    quarantined = false;

    uniforms = {};
    for (const name of UNIFORM_NAMES) {
      uniforms[name] =
        gpu.getUniformLocation(program, name) ??
        gpu.getUniformLocation(program, `${name}[0]`);
    }
    return { ok: true };
  }

  const onLost = (event: Event) => {
    event.preventDefault();
    lost = true;
    program = null;
    buffer = null;
    compiledKey = "";
    canvas.style.visibility = "hidden";
    options?.onContextLost?.();
  };

  const onRestored = () => {
    if (disposed) return;
    lost = false;
    buffer = initGeometryBuffer(gpu);
    if (!buffer) {
      lost = true;
      return;
    }
    compiledKey = "";
    if (lastPack && lastTheme) {
      const rebuilt = applyShader(lastPack, lastTheme);
      if (rebuilt.ok) {
        canvas.style.visibility = "visible";
        options?.onContextRestored?.();
        return;
      }
    }
    canvas.style.visibility = "hidden";
  };

  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);
  container.appendChild(canvas);

  return {
    setShader: applyShader,
    render(elapsedSeconds, theme, agent) {
      if (disposed || lost || quarantined || !program || !buffer) return;
      const startMs = performance.now();
      const [w, h] = resolveRenderSize(
        container.clientWidth || window.innerWidth,
        container.clientHeight || window.innerHeight,
      );
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gpu.viewport(0, 0, w, h);
      }
      const t = elapsedSeconds * speedScale;
      gpu.useProgram(program);
      gpu.bindBuffer(gpu.ARRAY_BUFFER, buffer);
      gpu.enableVertexAttribArray(0);
      gpu.vertexAttribPointer(0, 2, gpu.FLOAT, false, 0, 0);
      gpu.uniform1f(uniforms.u_time ?? null, t);
      gpu.uniform1f(uniforms.iTime ?? null, t);
      gpu.uniform1f(uniforms.uTime ?? null, t);
      gpu.uniform2f(uniforms.u_resolution ?? null, w, h);
      gpu.uniform2f(uniforms.uRes ?? null, w, h);
      gpu.uniform3f(uniforms.iResolution ?? null, w, h, 1);
      gpu.uniform4f(uniforms.iMouse ?? null, 0, 0, 0, 0);
      gpu.uniform3f(uniforms.u_accent ?? null, theme.accent[0], theme.accent[1], theme.accent[2]);
      gpu.uniform3f(uniforms.u_surface ?? null, theme.canvas[0], theme.canvas[1], theme.canvas[2]);
      gpu.uniform3f(uniforms.u_canvas ?? null, theme.canvas[0], theme.canvas[1], theme.canvas[2]);
      gpu.uniform3f(uniforms.uBase ?? null, theme.canvas[0], theme.canvas[1], theme.canvas[2]);
      gpu.uniform3f(uniforms.u_ink ?? null, theme.ink[0], theme.ink[1], theme.ink[2]);
      gpu.uniform1f(uniforms.u_dark ?? null, theme.dark ? 1.0 : 0.0);
      gpu.uniform4f(uniforms.u_agentState ?? null, agent.streaming, agent.waiting, 0, agent.error);
      gpu.uniform1f(uniforms.u_activity ?? null, agent.activity);
      gpu.uniform1i(uniforms.u_agentCount ?? null, agent.streaming > 0 || agent.waiting > 0 ? 1 : 0);
      gpu.uniform1i(uniforms.u_rippleCount ?? null, 0);
      gpu.uniform2f(uniforms.u_pointer ?? null, 0.5, 0.5);
      gpu.uniform3fv(uniforms.u_palette ?? null, paletteFlat);
      gpu.uniform3f(uniforms.uColorA ?? null, paletteFlat[0]!, paletteFlat[1]!, paletteFlat[2]!);
      gpu.uniform3f(uniforms.uC0 ?? null, paletteFlat[0]!, paletteFlat[1]!, paletteFlat[2]!);
      gpu.uniform3f(uniforms.uColorB ?? null, paletteFlat[3]!, paletteFlat[4]!, paletteFlat[5]!);
      gpu.uniform3f(uniforms.uC1 ?? null, paletteFlat[3]!, paletteFlat[4]!, paletteFlat[5]!);
      gpu.uniform3f(uniforms.uColorC ?? null, paletteFlat[6]!, paletteFlat[7]!, paletteFlat[8]!);
      gpu.uniform3f(uniforms.uC2 ?? null, paletteFlat[6]!, paletteFlat[7]!, paletteFlat[8]!);

      gpu.drawArrays(gpu.TRIANGLES, 0, 3);

      const frameMs = performance.now() - startMs;
      if (frameMs > QUARANTINE_FRAME_MS) {
        slowFrameStrikes += 1;
        if (slowFrameStrikes >= QUARANTINE_STRIKES) {
          quarantined = true;
          canvas.style.visibility = "hidden";
          options?.onQuarantine?.();
        }
      } else {
        slowFrameStrikes = 0;
      }
    },
    isActive() {
      return !disposed && !lost && !quarantined && Boolean(program);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (program) gpu.deleteProgram(program);
      if (buffer) gpu.deleteBuffer(buffer);
      gpu.getExtension("WEBGL_lose_context")?.loseContext();
      canvas.remove();
    },
  };
}
