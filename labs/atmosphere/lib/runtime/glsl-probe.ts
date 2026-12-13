import { assembleGlsl300Es, remapGlslLog } from "../domain/glsl-assembler.ts";

const PROBE_VERTEX_SOURCE = `#version 300 es
in vec2 position;
void main() {
  gl_Position = vec4(position, 0.0, 1.0);
}`;

/**
 * Isolated offscreen GLSL compile probe for Studio UI (`components/BackdropLayerTab.tsx`).
 * Kept strictly separate from `webgl-backdrop.ts` so UI bundles never pull the live renderer.
 */
export function verifyCustomGlslInSandbox(
  rawSource: string,
): { ok: true; dialect: string } | { ok: false; error: string } {
  const assembled = assembleGlsl300Es(rawSource);
  if (!assembled.ok) {
    return { ok: false, error: `${assembled.code}: ${assembled.message}` };
  }
  if (typeof document === "undefined") {
    return { ok: true, dialect: assembled.dialect };
  }

  const probeCanvas = document.createElement("canvas");
  probeCanvas.width = 4;
  probeCanvas.height = 4;
  const gl = probeCanvas.getContext("webgl2", { powerPreference: "low-power" });
  if (!gl) {
    return { ok: true, dialect: assembled.dialect };
  }

  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const program = gl.createProgram();
  try {
    if (!vs || !fs || !program) {
      return { ok: false, error: "Could not allocate offscreen WebGL2 shader objects." };
    }
    gl.shaderSource(vs, PROBE_VERTEX_SOURCE);
    gl.compileShader(vs);
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      return { ok: false, error: gl.getShaderInfoLog(vs) || "Vertex compile failed" };
    }
    gl.shaderSource(fs, assembled.code);
    gl.compileShader(fs);
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) || "Fragment compile failed";
      return { ok: false, error: remapGlslLog(log, assembled.sourceLineOffset) };
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || "Program link failed";
      return { ok: false, error: remapGlslLog(log, assembled.sourceLineOffset) };
    }
    return { ok: true, dialect: assembled.dialect };
  } finally {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    if (program) gl.deleteProgram(program);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
