import { generateKeyPairSync, sign, verify } from "node:crypto";
import {
  canonicalJson,
  type ExternalEvidenceReceipt,
  ExternalEvidenceReceiptSchema,
} from "../../belay-core/domain/index.ts";

export interface Ed25519KeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export interface ReceiptSignatureKey {
  readonly keyId: string;
  readonly privateKeyPem: string;
}

export interface ReceiptSignatureVerification {
  readonly valid: boolean;
  readonly reason?: "MISSING_SIGNATURE" | "UNKNOWN_KEY_ID" | "INVALID_SIGNATURE";
}

const ED25519_SIGNATURE_BYTES = 64;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;

export function generateEd25519KeyPair(): Ed25519KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

function receiptWithoutSignature(
  receipt: Omit<ExternalEvidenceReceipt, "signature"> | ExternalEvidenceReceipt,
): Omit<ExternalEvidenceReceipt, "signature"> {
  const { signature: _omitted, ...rest } = receipt as ExternalEvidenceReceipt;
  return rest;
}

function canonicalPayload(
  receipt: Omit<ExternalEvidenceReceipt, "signature"> | ExternalEvidenceReceipt,
): Buffer {
  return Buffer.from(canonicalJson(receiptWithoutSignature(receipt)), "utf8");
}

/** Signs the canonical JSON representation of a receipt (excluding `signature`) with Ed25519. */
export function signReceipt(
  receipt: Omit<ExternalEvidenceReceipt, "signature">,
  key: ReceiptSignatureKey,
): ExternalEvidenceReceipt {
  const base = ExternalEvidenceReceiptSchema.omit({ signature: true }).parse(
    receiptWithoutSignature(receipt),
  );
  const sig = sign(null, canonicalPayload(base), key.privateKeyPem);
  return ExternalEvidenceReceiptSchema.parse({
    ...base,
    signature: {
      keyId: key.keyId,
      value: sig.toString("base64"),
    },
  });
}

/** Verifies an Ed25519 receipt signature against an explicit out-of-repo trusted keyring. */
export function verifyReceiptSignature(
  receipt: ExternalEvidenceReceipt,
  trustedKeys: Readonly<Record<string, string>>,
): ReceiptSignatureVerification {
  const sigMeta = receipt.signature;
  if (!sigMeta) {
    return { valid: false, reason: "MISSING_SIGNATURE" };
  }
  if (!Object.hasOwn(trustedKeys, sigMeta.keyId)) {
    return { valid: false, reason: "UNKNOWN_KEY_ID" };
  }
  const publicKeyPem = trustedKeys[sigMeta.keyId];
  if (!publicKeyPem) {
    return { valid: false, reason: "UNKNOWN_KEY_ID" };
  }
  const encoded = sigMeta.value.trim();
  if (!BASE64_PATTERN.test(encoded) || encoded.length % 4 !== 0) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }
  const sigBytes = Buffer.from(encoded, "base64");
  if (sigBytes.length !== ED25519_SIGNATURE_BYTES || sigBytes.toString("base64") !== encoded) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }
  try {
    const ok = verify(null, canonicalPayload(receipt), publicKeyPem, sigBytes);
    return ok ? { valid: true } : { valid: false, reason: "INVALID_SIGNATURE" };
  } catch {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }
}
