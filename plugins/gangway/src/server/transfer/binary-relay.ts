import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { ArtifactKind } from "../../host/transfer-store.ts";
import { sha256Hex } from "../../shared/runtime-utils.ts";

/** Default HTTP binary chunk ceiling (512 KiB) stays safely below nginx's 1 MiB default body cap. */
export const DEFAULT_HTTP_BINARY_CHUNK_BYTES = 512 * 1024;
/** Absolute server-side cap for a single uploaded binary relay chunk (1 MiB). */
export const MAX_HTTP_BINARY_CHUNK_BYTES = 1024 * 1024;
/** Aggregate RAM budget across all buffered in-flight relay chunk slots (16 MiB). */
export const MAX_RELAY_HUB_BUFFER_BYTES = 16 * 1024 * 1024;

export const RELAY_PROBE_PATH = "/transfers/probe";
export const RELAY_CHUNK_PATH = "/transfers/chunk";

const DEFAULT_TICKET_TTL_MS = 5 * 60 * 1000;
const PROBE_TICKET_TTL_MS = 30 * 1000;
const SLOT_TTL_MS = 5 * 60 * 1000;

export type RelayTicketRole = "probe" | "upload" | "download";

interface StoredTicket {
  readonly ticketId: string;
  readonly tokenHash: Buffer;
  readonly role: RelayTicketRole;
  readonly hostId: string;
  readonly jobId: string;
  readonly artifactKind: ArtifactKind | null;
  readonly chunkIndex: number | null;
  readonly maxBytes: number;
  readonly expectedSha256: string | null;
  readonly expiresAtMs: number;
  readonly singleUse: boolean;
}

interface BufferedChunkSlot {
  readonly key: string;
  readonly jobId: string;
  readonly artifactKind: ArtifactKind;
  readonly chunkIndex: number;
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly expiresAtMs: number;
}

export interface MintedRelayTicket {
  readonly ticket: string;
  readonly expiresAtMs: number;
}

/** Minimal Hono-compatible request context subset used by `bb.http.route`. */
export interface RelayHttpContext {
  readonly req: {
    header(name: string): string | undefined;
    arrayBuffer(): Promise<ArrayBuffer>;
  };
}

function sha256Buf(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function parseBearerToken(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) return null;
  const token = trimmed.slice(7).trim();
  return token.length >= 16 && token.length <= 512 ? token : null;
}

function slotKey(jobId: string, artifactKind: ArtifactKind, chunkIndex: number): string {
  return `${jobId}:${artifactKind}:${chunkIndex}`;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

/**
 * In-memory, cryptographically authenticated binary chunk relay hub for
 * `bb.http.route(..., { auth: "none" })`.
 *
 * Security invariants:
 * - Every request requires a per-operation 256-bit random Bearer ticket verified
 *   via `timingSafeEqual` against its SHA-256 hash.
 * - Upload & probe tickets are strictly single-use and bound to exact
 *   `(jobId, artifactKind, chunkIndex, hostId, maxBytes)` coordinates.
 * - Buffered RAM is strictly capped at 16 MiB and released immediately once the
 *   target host finishes downloading the chunk or when the job ends/aborts.
 */
export class BinaryRelayHub {
  private readonly now: () => number;
  private readonly maxChunkBytes: number;
  private readonly maxBufferBytes: number;
  private readonly tickets = new Map<string, StoredTicket>();
  private readonly slots = new Map<string, BufferedChunkSlot>();
  private bufferedBytes = 0;

  constructor(options: {
    readonly now?: () => number;
    readonly maxChunkBytes?: number;
    readonly maxBufferBytes?: number;
  } = {}) {
    this.now = options.now ?? (() => Date.now());
    this.maxChunkBytes = Math.min(
      MAX_HTTP_BINARY_CHUNK_BYTES,
      Math.max(64 * 1024, options.maxChunkBytes ?? DEFAULT_HTTP_BINARY_CHUNK_BYTES),
    );
    this.maxBufferBytes = Math.max(
      this.maxChunkBytes,
      options.maxBufferBytes ?? MAX_RELAY_HUB_BUFFER_BYTES,
    );
  }

  getBufferedBytes(): number {
    this.pruneExpired();
    return this.bufferedBytes;
  }

  getMaxChunkBytes(): number {
    return this.maxChunkBytes;
  }

  private pruneExpired(): void {
    const nowMs = this.now();
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAtMs <= nowMs) {
        this.tickets.delete(id);
      }
    }
    for (const [key, slot] of this.slots) {
      if (slot.expiresAtMs <= nowMs) {
        this.slots.delete(key);
        this.bufferedBytes = Math.max(0, this.bufferedBytes - slot.bytes.byteLength);
      }
    }
  }

  private mintTicket(spec: Omit<StoredTicket, "ticketId" | "tokenHash">): MintedRelayTicket {
    this.pruneExpired();
    const ticketId = randomBytes(12).toString("hex");
    const secret = randomBytes(32).toString("base64url");
    const token = `${ticketId}.${secret}`;
    this.tickets.set(ticketId, {
      ...spec,
      ticketId,
      tokenHash: sha256Buf(token),
    });
    return { ticket: token, expiresAtMs: spec.expiresAtMs };
  }

  private verifyTicket(
    token: string | null,
    expectedRole: RelayTicketRole,
  ): StoredTicket | null {
    if (!token) return null;
    this.pruneExpired();
    const dotIdx = token.indexOf(".");
    if (dotIdx <= 0) return null;
    const ticketId = token.slice(0, dotIdx);
    const stored = this.tickets.get(ticketId);
    if (!stored) return null;
    if (stored.role !== expectedRole || stored.expiresAtMs <= this.now()) {
      if (stored.expiresAtMs <= this.now()) this.tickets.delete(ticketId);
      return null;
    }
    const presentedHash = sha256Buf(token);
    if (
      presentedHash.length !== stored.tokenHash.length ||
      !timingSafeEqual(presentedHash, stored.tokenHash)
    ) {
      return null;
    }
    return stored;
  }

  mintProbeTicket(hostId: string): MintedRelayTicket {
    return this.mintTicket({
      role: "probe",
      hostId,
      jobId: "probe",
      artifactKind: null,
      chunkIndex: null,
      maxBytes: 0,
      expectedSha256: null,
      expiresAtMs: this.now() + PROBE_TICKET_TTL_MS,
      singleUse: true,
    });
  }

  mintUploadTicket(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly maxBytes?: number;
  }): MintedRelayTicket {
    const cap = Math.min(
      MAX_HTTP_BINARY_CHUNK_BYTES,
      Math.max(1, Math.floor(input.maxBytes ?? this.maxChunkBytes)),
    );
    return this.mintTicket({
      role: "upload",
      hostId: input.hostId,
      jobId: input.jobId,
      artifactKind: input.artifactKind,
      chunkIndex: input.chunkIndex,
      maxBytes: cap,
      expectedSha256: null,
      expiresAtMs: this.now() + DEFAULT_TICKET_TTL_MS,
      singleUse: true,
    });
  }

  mintDownloadTicket(input: {
    readonly hostId: string;
    readonly jobId: string;
    readonly artifactKind: ArtifactKind;
    readonly chunkIndex: number;
    readonly expectedSha256: string;
  }): MintedRelayTicket {
    return this.mintTicket({
      role: "download",
      hostId: input.hostId,
      jobId: input.jobId,
      artifactKind: input.artifactKind,
      chunkIndex: input.chunkIndex,
      maxBytes: MAX_HTTP_BINARY_CHUNK_BYTES,
      expectedSha256: input.expectedSha256.toLowerCase(),
      expiresAtMs: this.now() + DEFAULT_TICKET_TTL_MS,
      singleUse: false,
    });
  }

  releaseSlot(jobId: string, artifactKind: ArtifactKind, chunkIndex: number): void {
    const key = slotKey(jobId, artifactKind, chunkIndex);
    const existing = this.slots.get(key);
    if (existing) {
      this.slots.delete(key);
      this.bufferedBytes = Math.max(0, this.bufferedBytes - existing.bytes.byteLength);
    }
    for (const [id, ticket] of this.tickets) {
      if (
        ticket.jobId === jobId &&
        ticket.artifactKind === artifactKind &&
        ticket.chunkIndex === chunkIndex
      ) {
        this.tickets.delete(id);
      }
    }
  }

  releaseJob(jobId: string): void {
    for (const [key, slot] of this.slots) {
      if (slot.jobId === jobId) {
        this.slots.delete(key);
        this.bufferedBytes = Math.max(0, this.bufferedBytes - slot.bytes.byteLength);
      }
    }
    for (const [id, ticket] of this.tickets) {
      if (ticket.jobId === jobId) {
        this.tickets.delete(id);
      }
    }
  }

  dispose(): void {
    this.tickets.clear();
    this.slots.clear();
    this.bufferedBytes = 0;
  }

  /** Handle `GET /transfers/probe` authenticated via single-use probe ticket. */
  handleProbe(ctx: RelayHttpContext): Response {
    const token = parseBearerToken(ctx.req.header("authorization"));
    const ticket = this.verifyTicket(token, "probe");
    if (!ticket) {
      return jsonResponse({ ok: false, error: "unauthorized" }, 401);
    }
    if (ticket.singleUse) {
      this.tickets.delete(ticket.ticketId);
    }
    return jsonResponse({
      ok: true,
      maxChunkBytes: this.maxChunkBytes,
    });
  }

  /** Handle `PUT /transfers/chunk` receiving raw binary chunk bytes. */
  async handleUploadChunk(ctx: RelayHttpContext): Promise<Response> {
    const token = parseBearerToken(ctx.req.header("authorization"));
    const ticket = this.verifyTicket(token, "upload");
    if (!ticket) {
      return jsonResponse({ ok: false, error: "unauthorized" }, 401);
    }

    const jobId = ctx.req.header("x-gangway-job")?.trim() ?? "";
    const kind = ctx.req.header("x-gangway-kind")?.trim() ?? "";
    const chunkStr = ctx.req.header("x-gangway-chunk")?.trim() ?? "";
    const expectedSha = ctx.req.header("x-gangway-sha256")?.trim().toLowerCase() ?? "";
    const chunkIndex = Number.parseInt(chunkStr, 10);

    if (
      jobId !== ticket.jobId ||
      kind !== ticket.artifactKind ||
      !Number.isInteger(chunkIndex) ||
      chunkIndex !== ticket.chunkIndex ||
      !/^[0-9a-f]{64}$/.test(expectedSha)
    ) {
      return jsonResponse({ ok: false, error: "ticket_binding_mismatch" }, 403);
    }

    const declaredLen = Number.parseInt(ctx.req.header("content-length") ?? "", 10);
    if (Number.isFinite(declaredLen) && declaredLen > ticket.maxBytes) {
      return jsonResponse(
        { ok: false, error: "payload_too_large", maxBytes: ticket.maxBytes },
        413,
      );
    }

    const rawArrayBuf = await ctx.req.arrayBuffer();
    const bytes = Buffer.from(rawArrayBuf);
    if (bytes.byteLength > ticket.maxBytes) {
      return jsonResponse(
        { ok: false, error: "payload_too_large", maxBytes: ticket.maxBytes },
        413,
      );
    }

    const actualSha = sha256Hex(bytes);
    if (actualSha !== expectedSha) {
      return jsonResponse({ ok: false, error: "digest_mismatch" }, 422);
    }

    this.pruneExpired();
    const key = slotKey(ticket.jobId, ticket.artifactKind, ticket.chunkIndex);
    const prev = this.slots.get(key);
    const prevBytes = prev?.bytes.byteLength ?? 0;
    if (this.bufferedBytes - prevBytes + bytes.byteLength > this.maxBufferBytes) {
      return jsonResponse({ ok: false, error: "relay_buffer_full" }, 503);
    }

    if (prev) {
      this.bufferedBytes = Math.max(0, this.bufferedBytes - prevBytes);
    }
    this.slots.set(key, {
      key,
      jobId: ticket.jobId,
      artifactKind: ticket.artifactKind,
      chunkIndex: ticket.chunkIndex,
      bytes,
      sha256: actualSha,
      expiresAtMs: this.now() + SLOT_TTL_MS,
    });
    this.bufferedBytes += bytes.byteLength;

    if (ticket.singleUse) {
      this.tickets.delete(ticket.ticketId);
    }

    return jsonResponse({
      accepted: true,
      byteLength: bytes.byteLength,
      chunkSha256: actualSha,
    });
  }

  /** Handle `GET /transfers/chunk` streaming raw binary chunk bytes. */
  handleDownloadChunk(ctx: RelayHttpContext): Response {
    const token = parseBearerToken(ctx.req.header("authorization"));
    const ticket = this.verifyTicket(token, "download");
    if (!ticket) {
      return jsonResponse({ ok: false, error: "unauthorized" }, 401);
    }

    const jobId = ctx.req.header("x-gangway-job")?.trim() ?? "";
    const kind = ctx.req.header("x-gangway-kind")?.trim() ?? "";
    const chunkStr = ctx.req.header("x-gangway-chunk")?.trim() ?? "";
    const chunkIndex = Number.parseInt(chunkStr, 10);

    if (
      jobId !== ticket.jobId ||
      kind !== ticket.artifactKind ||
      !Number.isInteger(chunkIndex) ||
      chunkIndex !== ticket.chunkIndex
    ) {
      return jsonResponse({ ok: false, error: "ticket_binding_mismatch" }, 403);
    }

    const key = slotKey(ticket.jobId, ticket.artifactKind, ticket.chunkIndex);
    const slot = this.slots.get(key);
    if (!slot || slot.expiresAtMs <= this.now()) {
      return jsonResponse({ ok: false, error: "chunk_not_found" }, 404);
    }
    if (ticket.expectedSha256 && slot.sha256 !== ticket.expectedSha256) {
      return jsonResponse({ ok: false, error: "digest_mismatch" }, 409);
    }

    const view = new Uint8Array(slot.bytes);
    return new Response(view, {
      status: 200,
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(slot.bytes.byteLength),
        "X-Gangway-Sha256": slot.sha256,
        "Cache-Control": "no-store",
      },
    });
  }
}

/** Build the plugin HTTP endpoint URL on a given BB server base URL. */
export function buildGangwayRelayUrl(
  baseUrl: string,
  pluginId: string,
  routePath: string,
): string {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const cleanPath = routePath.startsWith("/") ? routePath : `/${routePath}`;
  return `${cleanBase}/api/v1/plugins/${encodeURIComponent(pluginId)}/http${cleanPath}`;
}
