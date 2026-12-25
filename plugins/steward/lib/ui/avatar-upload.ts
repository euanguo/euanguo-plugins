import {
  AVATAR_UPLOAD_ALLOWED_MIMES,
  AVATAR_UPLOAD_CROP_SIZE,
  AVATAR_UPLOAD_TARGET_BYTES,
  estimateBase64DataUrlBytes,
  isSupportedAvatarUploadFile,
} from "./avatar-spec.ts";

export type AvatarUploadErrorCode =
  | "type"
  | "decode"
  | "canvas"
  | "tooLarge"
  | "generic";

export class AvatarUploadError extends Error {
  readonly code: AvatarUploadErrorCode;

  constructor(code: AvatarUploadErrorCode, message?: string) {
    super(message ?? code);
    this.name = "AvatarUploadError";
    this.code = code;
  }
}

const COMPRESSION_DIMENSIONS = [256, 224, 192, 160, 128] as const;
const COMPRESSION_QUALITIES = [0.92, 0.84, 0.76, 0.68, 0.6, 0.52, 0.44] as const;
const ACCEPT_ATTR = AVATAR_UPLOAD_ALLOWED_MIMES.join(",");

export const AVATAR_UPLOAD_ACCEPT = ACCEPT_ATTR;

function loadImageElement(file: File): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  const objectUrl = URL.createObjectURL(file);
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      resolve({
        image,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new AvatarUploadError("decode"));
    };
    image.src = objectUrl;
  });
}

function tryEncode(
  canvas: HTMLCanvasElement,
  quality: number,
  targetBytes: number,
): string | null {
  const candidates: Array<{ type: string; dataUrl: string }> = [];
  try {
    candidates.push({ type: "image/webp", dataUrl: canvas.toDataURL("image/webp", quality) });
  } catch {
    // Try JPEG below.
  }
  try {
    candidates.push({ type: "image/jpeg", dataUrl: canvas.toDataURL("image/jpeg", quality) });
  } catch {
    // Ignore and evaluate whatever candidates exist.
  }
  for (const candidate of candidates) {
    const bytes = estimateBase64DataUrlBytes(candidate.dataUrl);
    if (bytes !== null && bytes <= targetBytes) {
      return candidate.dataUrl;
    }
  }
  return null;
}

/**
 * Center-crop a user-selected image to a 256×256 square and compress it as
 * WebP/JPEG until the decoded payload is ≤ 200 KB (below the server's 256 KB cap).
 */
export async function compressAvatarImageFile(
  file: File,
  options?: {
    readonly targetBytes?: number;
    readonly cropSize?: number;
  },
): Promise<string> {
  if (!isSupportedAvatarUploadFile(file)) {
    throw new AvatarUploadError("type");
  }
  const targetBytes = options?.targetBytes ?? AVATAR_UPLOAD_TARGET_BYTES;
  const initialSize = options?.cropSize ?? AVATAR_UPLOAD_CROP_SIZE;

  let loaded: { image: HTMLImageElement; cleanup: () => void };
  try {
    loaded = await loadImageElement(file);
  } catch (error) {
    if (error instanceof AvatarUploadError) throw error;
    throw new AvatarUploadError("decode");
  }

  try {
    const { image } = loaded;
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) {
      throw new AvatarUploadError("decode");
    }
    const side = Math.min(width, height);
    const sx = Math.max(0, (width - side) / 2);
    const sy = Math.max(0, (height - side) / 2);

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new AvatarUploadError("canvas");
    }

    const dimensions = Array.from(
      new Set([initialSize, ...COMPRESSION_DIMENSIONS].filter((dim) => dim <= initialSize)),
    );

    for (const dimension of dimensions) {
      canvas.width = dimension;
      canvas.height = dimension;
      ctx.clearRect(0, 0, dimension, dimension);
      ctx.drawImage(image, sx, sy, side, side, 0, 0, dimension, dimension);

      for (const quality of COMPRESSION_QUALITIES) {
        const dataUrl = tryEncode(canvas, quality, targetBytes);
        if (dataUrl) {
          return dataUrl;
        }
      }
    }

    throw new AvatarUploadError("tooLarge");
  } catch (error) {
    if (error instanceof AvatarUploadError) throw error;
    throw new AvatarUploadError(
      "generic",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    loaded.cleanup();
  }
}
