import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyImageMatch,
  computeDHashFromRgba,
  computeSha256HexFromBytes,
  dHashHammingDistance,
  deriveAssetKey,
  deriveScopeKey,
  isAspectRatioCompatible,
  migrateNormalizedItems,
  normalizeCanonicalPath,
  normalizeSvgText,
  stripSignatureParams,
} from "../lib/image-identity.ts";
import type {
  ImageAnnotationAsset,
  ImageFingerprintInput,
  NormalizedAnnotationItem,
} from "../lib/types.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const DHASH_ZERO = "0000000000000000";
const DHASH_TWO = "0000000000000003";
const DHASH_FAR = "ffffffffffffffff";

function makeFingerprint(
  overrides: Partial<ImageFingerprintInput> = {},
): ImageFingerprintInput {
  return {
    contentHash: HASH_A,
    dHash: DHASH_ZERO,
    canonicalPath: "/repos/sample/img/hero.png",
    weakUrlKey: "https://example.com/images/hero.png",
    fileName: "hero.png",
    width: 1600,
    height: 900,
    frameTimestampMs: null,
    mimeType: "image/png",
    isCorsTainted: false,
    ...overrides,
  };
}

function makeAsset(
  overrides: Partial<ImageAnnotationAsset> = {},
): ImageAnnotationAsset {
  const assetKey = overrides.assetKey ?? `sha256:${HASH_A}`;
  const scopeKey = overrides.scopeKey ?? `proj::${assetKey}`;
  return {
    assetKey,
    scopeKey,
    projectId: "proj_sample0001",
    threadId: "thr_sample0001",
    contentHash: HASH_A,
    dHash: DHASH_ZERO,
    aspectRatio: 1600 / 900,
    width: 1600,
    height: 900,
    mimeType: "image/png",
    frameTimestampMs: null,
    canonicalPath: "/repos/sample/img/hero.png",
    weakUrlKey: "https://example.com/images/hero.png",
    isWeakBinding: false,
    fileName: "hero.png",
    aliases: ["hero.png"],
    originRefs: [
      {
        threadId: "thr_sample0001",
        sourceKind: "markdown",
        pathOrUrl: "/repos/sample/img/hero.png",
        fileName: "hero.png",
        seenAt: 100,
      },
    ],
    editorStateJson: { version: "1", objects: [] },
    items: [
      {
        id: "item-1",
        order: 0,
        kind: "comment",
        x: 0.5,
        y: 0.5,
        w: 0.2,
        h: 0.1,
        color: "#ff0000",
        text: "订单通知按钮",
      },
    ],
    revision: 1,
    createdAt: 100,
    updatedAt: 200,
    ...overrides,
  };
}

function makeGradientRgba(
  width: number,
  height: number,
  reverse = false,
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const normalized = width === 1 ? 0 : x / (width - 1);
      const value = Math.round(
        (reverse ? 1 - normalized : normalized) * 255,
      );
      const offset = (y * width + x) * 4;
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

function makePatternRgba(
  width: number,
  height: number,
  noise = 0,
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const columns = [20, 220, 40, 200, 60, 180, 80, 160, 100];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cellX = Math.min(8, Math.floor((x * 9) / width));
      const cellY = Math.min(7, Math.floor((y * 8) / height));
      const base =
        (columns[(cellX + cellY) % columns.length] ?? 128) + cellY * 2;
      const n =
        noise === 0
          ? 0
          : ((x * 7 + y * 11 + cellX * 3) % (noise * 2 + 1)) - noise;
      const value = Math.max(0, Math.min(255, base + n));
      const offset = (y * width + x) * 4;
      rgba[offset] = value;
      rgba[offset + 1] = value;
      rgba[offset + 2] = value;
      rgba[offset + 3] = 255;
    }
  }
  return rgba;
}

describe("image identity primitives", () => {
  it("normalizes semantically equivalent SVG text and hashes deterministically", async () => {
    const verboseSvg = `<?xml version="1.0" encoding="UTF-8"?>
<!-- generated fixture -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <g>
    <rect x="1" y="1" width="4" height="4" />
  </g>
</svg>`;
    const compactSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g><rect x="1" y="1" width="4" height="4" /></g></svg>';
    const changedSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g><rect x="2" y="1" width="4" height="4" /></g></svg>';

    const normalizedA = normalizeSvgText(verboseSvg);
    const normalizedB = normalizeSvgText(compactSvg);
    assert.equal(normalizedA, normalizedB);
    assert.doesNotMatch(normalizedA, /<\?xml|<!--/u);
    assert.doesNotMatch(normalizedA, />\s+</u);

    const encoder = new TextEncoder();
    const hashA = await computeSha256HexFromBytes(
      encoder.encode(normalizedA),
    );
    const hashB = await computeSha256HexFromBytes(
      encoder.encode(normalizedB),
    );
    const hashChanged = await computeSha256HexFromBytes(
      encoder.encode(normalizeSvgText(changedSvg)),
    );
    assert.equal(hashA, hashB);
    assert.notEqual(hashA, hashChanged);
  });

  it("preserves XML processing instructions, inline text spacing, xml:space=preserve, and CDATA in SVG normalization", () => {
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/css" href="style.css"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40">
  <style><![CDATA[ .a { content: "x  <  y"; } <!-- keep --> ]]></style>
  <text><tspan>A</tspan>  <tspan>B</tspan></text>
  <text xml:space="preserve">  keep   spaces  </text>
</svg>`;
    const normalized = normalizeSvgText(svg);
    assert.doesNotMatch(normalized, /<\?xml\s/u);
    assert.match(normalized, /<\?xml-stylesheet type="text\/css" href="style\.css"\?>/u);
    assert.match(normalized, /<!\[CDATA\[ \.a \{ content: "x  <  y"; \} <!-- keep --> \]\]>/u);
    assert.match(normalized, /<tspan>A<\/tspan> <tspan>B<\/tspan>/u);
    assert.match(normalized, /<text xml:space="preserve">  keep   spaces  <\/text>/u);
  });

  it("composites RGBA alpha onto white before computing dHash", () => {
    const width = 18;
    const height = 16;
    const transparentLeft = new Uint8Array(width * height * 4);
    const whiteLeft = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const offset = (y * width + x) * 4;
        if (x < width / 2) {
          // Fully transparent black must composite to white (255, 255, 255).
          transparentLeft[offset] = 0;
          transparentLeft[offset + 1] = 0;
          transparentLeft[offset + 2] = 0;
          transparentLeft[offset + 3] = 0;

          whiteLeft[offset] = 255;
          whiteLeft[offset + 1] = 255;
          whiteLeft[offset + 2] = 255;
          whiteLeft[offset + 3] = 255;
        } else {
          const v = Math.round(((width - 1 - x) / (width / 2)) * 120);
          transparentLeft[offset] = v;
          transparentLeft[offset + 1] = v;
          transparentLeft[offset + 2] = v;
          transparentLeft[offset + 3] = 255;

          whiteLeft[offset] = v;
          whiteLeft[offset + 1] = v;
          whiteLeft[offset + 2] = v;
          whiteLeft[offset + 3] = 255;
        }
      }
    }
    const alphaHash = computeDHashFromRgba(transparentLeft, width, height);
    const whiteHash = computeDHashFromRgba(whiteLeft, width, height);
    assert.ok(alphaHash);
    assert.equal(alphaHash, whiteHash);
    assert.notEqual(alphaHash, DHASH_ZERO);

    // Fully transparent RGB(0,0,0,0) and opaque white RGB(255,255,255,255) must match.
    const allTransparent = new Uint8Array(width * height * 4);
    const allWhite = new Uint8Array(width * height * 4).fill(255);
    assert.equal(
      computeDHashFromRgba(allTransparent, width, height),
      computeDHashFromRgba(allWhite, width, height),
    );
  });

  it("computes lowercase SHA-256 hex through Web Crypto", async () => {
    const hash = await computeSha256HexFromBytes(
      new TextEncoder().encode("abc"),
    );
    assert.equal(
      hash,
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    assert.match(hash, /^[a-f0-9]{64}$/u);
  });

  it("builds 64-bit dHash from 9x8 grayscale sampling and stays noise tolerant", () => {
    const ascending = computeDHashFromRgba(
      makeGradientRgba(18, 16),
      18,
      16,
    );
    const descending = computeDHashFromRgba(
      makeGradientRgba(18, 16, true),
      18,
      16,
    );
    assert.equal(ascending, DHASH_ZERO);
    assert.equal(descending, DHASH_FAR);
    assert.equal(dHashHammingDistance(ascending!, descending!), 64);

    const cleanPattern = computeDHashFromRgba(
      makePatternRgba(18, 16),
      18,
      16,
    );
    const recompressedPattern = computeDHashFromRgba(
      makePatternRgba(18, 16, 2),
      18,
      16,
    );
    assert.ok(cleanPattern);
    assert.ok(recompressedPattern);
    assert.match(cleanPattern, /^[a-f0-9]{16}$/u);
    assert.ok(
      dHashHammingDistance(cleanPattern, recompressedPattern) <= 2,
    );

    assert.equal(computeDHashFromRgba(new Uint8Array(4), 2, 2), null);
    assert.equal(computeDHashFromRgba(new Uint8Array(0), 0, 0), null);
  });

  it("calculates hamming distance and rejects malformed dHash values", () => {
    assert.equal(dHashHammingDistance(DHASH_ZERO, DHASH_ZERO), 0);
    assert.equal(
      dHashHammingDistance(DHASH_ZERO, "000000000000000f"),
      4,
    );
    assert.equal(dHashHammingDistance(DHASH_ZERO, DHASH_FAR), 64);
    assert.throws(
      () => dHashHammingDistance("not-a-hash", DHASH_ZERO),
      /16-character/u,
    );
  });

  it("normalizes canonical paths safely without outward traversal", () => {
    assert.equal(normalizeCanonicalPath(null), null);
    assert.equal(normalizeCanonicalPath(undefined), null);
    assert.equal(normalizeCanonicalPath("   "), null);
    assert.equal(
      normalizeCanonicalPath(
        "./src//components/../img/a.png?token=abc#fragment",
      ),
      "src/img/a.png",
    );
    assert.equal(
      normalizeCanonicalPath("/repos/sample//./img/../img/a.png"),
      "/repos/sample/img/a.png",
    );
    assert.equal(
      normalizeCanonicalPath("../../secret//a.png"),
      "secret/a.png",
    );
    assert.equal(
      normalizeCanonicalPath("a/b/../../../c.png"),
      "c.png",
    );
    assert.equal(
      normalizeCanonicalPath("C:\\repo\\sub\\..\\img.png"),
      "C:/repo/img.png",
    );
    assert.equal(normalizeCanonicalPath("../../.."), null);
  });

  it("strips signature query params and returns a stable sorted weak URL key", () => {
    assert.equal(
      stripSignatureParams(
        "https://example.com/a.png?token=abc&b=2&a=1&expires=123#frag",
      ),
      "https://example.com/a.png?a=1&b=2#frag",
    );
    assert.equal(
      stripSignatureParams(
        "https://example.com/a.png?X-Amz-Signature=abc&X-Amz-Expires=1&name=hero",
      ),
      "https://example.com/a.png?name=hero",
    );
    assert.equal(
      stripSignatureParams(
        "https://example.com/a.png?name=hero&X-Amz-Signature=rotated",
      ),
      "https://example.com/a.png?name=hero",
    );
    assert.equal(
      stripSignatureParams("https://example.com/a.png?z=2&a=1"),
      "https://example.com/a.png?a=1&z=2",
    );
    assert.equal(
      stripSignatureParams("ftp://example.com/a.png"),
      null,
    );
    assert.equal(stripSignatureParams("not a url"), null);
    assert.equal(stripSignatureParams(null), null);
  });

  it("derives content-addressed and weak URL keys with frame scoping", () => {
    const exact = deriveAssetKey(makeFingerprint());
    assert.deepEqual(exact, {
      assetKey: `sha256:${HASH_A}`,
      isWeakBinding: false,
    });

    const frame = deriveAssetKey(
      makeFingerprint({ frameTimestampMs: 1200 }),
    );
    assert.equal(frame.assetKey, `sha256:${HASH_A}@1200`);

    const zeroFrame = deriveAssetKey(
      makeFingerprint({ frameTimestampMs: 0 }),
    );
    assert.equal(zeroFrame.assetKey, `sha256:${HASH_A}@0`);

    const weakA = deriveAssetKey(
      makeFingerprint({
        contentHash: null,
        dHash: null,
        weakUrlKey:
          "https://example.com/images/hero.png?token=first&name=hero",
      }),
    );
    const weakB = deriveAssetKey(
      makeFingerprint({
        contentHash: null,
        dHash: null,
        weakUrlKey:
          "https://example.com/images/hero.png?name=hero&token=second",
      }),
    );
    assert.equal(weakA.assetKey, weakB.assetKey);
    assert.match(weakA.assetKey, /^url:[a-f0-9]{16}$/u);
    assert.equal(weakA.isWeakBinding, true);
    assert.ok(weakA.assetKey.length <= 256);

    const weakFrame = deriveAssetKey(
      makeFingerprint({
        contentHash: null,
        dHash: null,
        frameTimestampMs: 450,
        weakUrlKey: "https://example.com/images/anim.gif",
      }),
    );
    assert.match(weakFrame.assetKey, /^url:[a-f0-9]{16}@frame:450$/u);
    assert.equal(weakFrame.isWeakBinding, true);

    assert.equal(
      deriveScopeKey({
        assetKey: `sha256:${HASH_A}`,
        threadId: "thr_sample0001",
        scope: "thread",
      }),
      `thr:thr_sample0001::sha256:${HASH_A}`,
    );
    assert.equal(
      deriveScopeKey({
        assetKey: `sha256:${HASH_A}`,
        threadId: "thr_sample0001",
        scope: "project",
      }),
      `proj::sha256:${HASH_A}`,
    );
    assert.equal(
      deriveScopeKey({
        assetKey: `sha256:${HASH_A}`,
        threadId: "   ",
        scope: "thread",
      }),
      `proj::sha256:${HASH_A}`,
    );
    assert.equal(
      deriveScopeKey({
        assetKey: `sha256:${HASH_A}`,
        threadId: null,
        scope: "thread",
      }),
      `proj::sha256:${HASH_A}`,
    );

    const longWeak = deriveAssetKey(
      makeFingerprint({
        contentHash: null,
        weakUrlKey: `https://example.com/${"a".repeat(3000)}.png`,
      }),
    );
    assert.ok(longWeak.assetKey.length <= 256);

    assert.equal(
      deriveAssetKey(
        makeFingerprint({ weakUrlKey: "https://example.com/other.png" }),
      ).assetKey,
      `sha256:${HASH_A}`,
    );
    assert.throws(
      () =>
        deriveAssetKey(
          makeFingerprint({ contentHash: null, weakUrlKey: null }),
        ),
      /assetKey/u,
    );
  });

  it("checks aspect ratio compatibility and clamps migrated coordinates", () => {
    assert.equal(isAspectRatioCompatible(16 / 9, 1.78), true);
    assert.equal(isAspectRatioCompatible(1, 1.08), true);
    assert.equal(isAspectRatioCompatible(1, 1.1), false);
    assert.equal(isAspectRatioCompatible(1, 2, 0.5), true);
    assert.equal(isAspectRatioCompatible(null, 1.5), false);
    assert.equal(isAspectRatioCompatible(-1, 1), false);

    const original: NormalizedAnnotationItem[] = [
      {
        id: "item-1",
        order: 0,
        kind: "comment",
        x: -0.2,
        y: 1.4,
        w: 0.5,
        h: 0.25,
        color: "#ff0000",
        text: "备注文本",
      },
      {
        id: "item-2",
        order: 1,
        kind: "circle",
        x: 0.25,
        y: 0.25,
        w: 0.25,
        h: 0.25,
        color: null,
        text: null,
      },
    ];
    const snapshot = structuredClone(original);
    const clamped = migrateNormalizedItems(original, 1, 1);
    assert.notEqual(clamped, original);
    assert.notEqual(clamped[0], original[0]);
    assert.equal(clamped[0]!.x, 0);
    assert.equal(clamped[0]!.y, 1);
    assert.equal(clamped[0]!.w, 0.5);
    assert.equal(clamped[0]!.h, 0.25);
    assert.deepEqual(original, snapshot);

    const recentered = migrateNormalizedItems(original, 1, 2);
    assert.ok(Math.abs(recentered[1]!.x - 0.375) < 1e-9);
    assert.ok(Math.abs(recentered[1]!.w - 0.125) < 1e-9);
    assert.ok(Math.abs(recentered[1]!.y - 0.25) < 1e-9);
    for (const item of recentered) {
      for (const value of [item.x, item.y, item.w, item.h]) {
        assert.ok(value >= 0 && value <= 1);
      }
    }
  });
});

describe("three-layer match classification", () => {
  const settings = {
    crossThreadPolicy: "prompt" as const,
    dHashThreshold: 5,
  };

  it("matches renamed files exactly by content hash", () => {
    const candidate = makeAsset({ fileName: "hero-renamed.png" });
    const result = classifyImageMatch(
      {
        ...makeFingerprint({ fileName: "hero.png" }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [candidate],
      settings,
    );
    assert.equal(result.kind, "exact");
    assert.equal(result.asset, candidate);
    assert.equal(result.isCrossThread, false);
    assert.equal(result.hammingDistance, null);
    assert.match(result.reason, /内容哈希/u);
  });

  it("matches moved directories and switched worktrees exactly", () => {
    const candidate = makeAsset({
      canonicalPath: "/repos/sample-worktree-02/src/hero-copy.png",
    });
    const result = classifyImageMatch(
      {
        ...makeFingerprint({
          canonicalPath: "/repos/sample/src/hero.png",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [candidate],
      settings,
    );
    assert.equal(result.kind, "exact");
    assert.equal(result.asset, candidate);
  });

  it("matches rotating preview URLs exactly when bytes are identical", () => {
    const candidate = makeAsset({
      weakUrlKey: "https://example.com/preview/old-entry.png",
    });
    const result = classifyImageMatch(
      {
        ...makeFingerprint({
          weakUrlKey: "https://example.com/preview/new-entry.png",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [candidate],
      settings,
    );
    assert.equal(result.kind, "exact");
    assert.equal(result.asset, candidate);
  });

  it("matches recompressed or reformatted images by nearest dHash", () => {
    const farther = makeAsset({
      assetKey: `sha256:${HASH_B}`,
      contentHash: HASH_B,
      dHash: "000000000000000f",
      mimeType: "image/webp",
      canonicalPath: "/repos/sample/img/hero-webp.webp",
      updatedAt: 100,
    });
    const nearest = makeAsset({
      assetKey: `sha256:${"c".repeat(64)}`,
      contentHash: "c".repeat(64),
      dHash: DHASH_TWO,
      mimeType: "image/jpeg",
      canonicalPath: "/repos/sample/img/hero-compressed.jpg",
      updatedAt: 150,
    });
    const result = classifyImageMatch(
      {
        ...makeFingerprint(),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [farther, nearest],
      settings,
    );
    assert.equal(result.kind, "similar");
    assert.equal(result.asset, nearest);
    assert.equal(result.hammingDistance, 2);
    assert.match(result.reason, /感知哈希/u);

    const disabled = classifyImageMatch(
      {
        ...makeFingerprint(),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [nearest],
      { ...settings, dHashThreshold: 0 },
    );
    assert.equal(disabled.kind, "none");
  });

  it("does not apply similar matches across incompatible aspect ratios", () => {
    const wide = makeAsset({
      contentHash: HASH_B,
      assetKey: `sha256:${HASH_B}`,
      dHash: DHASH_TWO,
      width: 3000,
      height: 900,
      aspectRatio: 3000 / 900,
      canonicalPath: "/repos/sample/img/hero-wide.png",
    });
    const result = classifyImageMatch(
      {
        ...makeFingerprint(),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [wide],
      settings,
    );
    assert.equal(result.kind, "none");
  });

  it("reports path_overwritten without silently reusing stale annotations", () => {
    const oldAsset = makeAsset({
      contentHash: HASH_B,
      assetKey: `sha256:${HASH_B}`,
      dHash: DHASH_FAR,
      canonicalPath: "/repos/sample/img/hero.png",
    });
    const result = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: HASH_A,
          canonicalPath: "/repos/sample/img/hero.png",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [oldAsset],
      settings,
    );
    assert.equal(result.kind, "path_overwritten");
    assert.equal(result.asset, oldAsset);
    assert.equal(result.hammingDistance, null);
    assert.match(result.reason, /未自动套用/u);
  });

  it("applies prompt, share-project, and isolate-thread policies across threads", () => {
    const crossThreadAsset = makeAsset({
      threadId: "thr_sample0002",
    });
    const input = {
      ...makeFingerprint(),
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
    };

    const promptResult = classifyImageMatch(
      input,
      [crossThreadAsset],
      { ...settings, crossThreadPolicy: "prompt" },
    );
    assert.equal(promptResult.kind, "exact");
    assert.equal(promptResult.isCrossThread, true);

    const shareResult = classifyImageMatch(
      input,
      [crossThreadAsset],
      { ...settings, crossThreadPolicy: "share-project" },
    );
    assert.equal(shareResult.kind, "exact");
    assert.equal(shareResult.isCrossThread, true);

    const isolated = classifyImageMatch(
      input,
      [crossThreadAsset],
      { ...settings, crossThreadPolicy: "isolate-thread" },
    );
    assert.equal(isolated.kind, "none");
    assert.equal(isolated.asset, null);
    assert.equal(isolated.isCrossThread, false);

    const sameThreadAsset = makeAsset({
      scopeKey: `thr:thr_sample0001::sha256:${HASH_A}`,
    });
    const sameThreadResult = classifyImageMatch(
      input,
      [crossThreadAsset, sameThreadAsset],
      { ...settings, crossThreadPolicy: "isolate-thread" },
    );
    assert.equal(sameThreadResult.kind, "exact");
    assert.equal(sameThreadResult.asset, sameThreadAsset);
    assert.equal(sameThreadResult.isCrossThread, false);

    // Ranking preference under prompt/share-project: own thr: > proj:: > other thr:
    const otherThreadScoped = makeAsset({
      threadId: "thr_sample0002",
      scopeKey: `thr:thr_sample0002::sha256:${HASH_A}`,
      updatedAt: 500,
    });
    const projectScoped = makeAsset({
      threadId: "thr_sample0003",
      scopeKey: `proj::sha256:${HASH_A}`,
      updatedAt: 300,
    });
    const ownThreadScoped = makeAsset({
      threadId: "thr_sample0001",
      scopeKey: `thr:thr_sample0001::sha256:${HASH_A}`,
      updatedAt: 100,
    });
    const prefOwn = classifyImageMatch(
      input,
      [otherThreadScoped, projectScoped, ownThreadScoped],
      { ...settings, crossThreadPolicy: "prompt" },
    );
    assert.equal(prefOwn.asset, ownThreadScoped);
    assert.equal(prefOwn.isCrossThread, false);

    const prefProj = classifyImageMatch(
      input,
      [otherThreadScoped, projectScoped],
      { ...settings, crossThreadPolicy: "share-project" },
    );
    assert.equal(prefProj.asset, projectScoped);
    assert.equal(prefProj.isCrossThread, true);

    const prefOther = classifyImageMatch(
      input,
      [otherThreadScoped],
      { ...settings, crossThreadPolicy: "prompt" },
    );
    assert.equal(prefOther.asset, otherThreadScoped);
    assert.equal(prefOther.isCrossThread, true);
  });

  it("falls back to weak_url only when content hash is unavailable", () => {
    const weakAsset = makeAsset({
      assetKey: "url:0123456789abcdef",
      contentHash: null,
      dHash: null,
      weakUrlKey: "https://example.com/images/hero.png?name=hero",
      isWeakBinding: true,
    });
    const weakInput = {
      ...makeFingerprint({
        contentHash: null,
        dHash: null,
        canonicalPath: null,
        weakUrlKey:
          "https://example.com/images/hero.png?token=rotated&name=hero",
        width: null,
        height: null,
        isCorsTainted: true,
      }),
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
    };
    const weakResult = classifyImageMatch(
      weakInput,
      [weakAsset],
      settings,
    );
    assert.equal(weakResult.kind, "weak_url");
    assert.equal(weakResult.asset, weakAsset);
    assert.equal(weakResult.hammingDistance, null);
    assert.match(weakResult.reason, /弱匹配/u);

    const knownDifferentImage = classifyImageMatch(
      {
        ...weakInput,
        contentHash: HASH_B,
        dHash: DHASH_FAR,
      },
      [weakAsset],
      settings,
    );
    assert.equal(knownDifferentImage.kind, "none");
  });

  it("combines normalized SVG hashing with exact matching and scopes GIF frames", async () => {
    const encoder = new TextEncoder();
    const svgA = `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8">
  <circle cx="4" cy="4" r="3" />
</svg>`;
    const svgB =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>';
    const svgHash = await computeSha256HexFromBytes(
      encoder.encode(normalizeSvgText(svgA)),
    );
    assert.equal(
      svgHash,
      await computeSha256HexFromBytes(
        encoder.encode(normalizeSvgText(svgB)),
      ),
    );

    const svgAsset = makeAsset({
      assetKey: `sha256:${svgHash}`,
      contentHash: svgHash,
      dHash: null,
      mimeType: "image/svg+xml",
      fileName: "icon-original.svg",
    });
    const svgMatch = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: svgHash,
          dHash: null,
          mimeType: "image/svg+xml",
          fileName: "icon-renamed.svg",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [svgAsset],
      settings,
    );
    assert.equal(svgMatch.kind, "exact");
    assert.equal(svgMatch.asset, svgAsset);

    const gifFrameZero = makeAsset({
      contentHash: HASH_A,
      assetKey: `sha256:${HASH_A}@0`,
      frameTimestampMs: 0,
      mimeType: "image/gif",
      canonicalPath: "/repos/sample/img/anim.gif",
    });
    const wrongFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          frameTimestampMs: 1200,
          mimeType: "image/gif",
          canonicalPath: "/repos/sample/img/anim.gif",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [gifFrameZero],
      settings,
    );
    assert.equal(wrongFrame.kind, "none");

    const sameFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          frameTimestampMs: 0,
          mimeType: "image/gif",
          canonicalPath: "/repos/sample/img/anim.gif",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [gifFrameZero],
      settings,
    );
    assert.equal(sameFrame.kind, "exact");
    assert.equal(
      deriveAssetKey(
        makeFingerprint({ frameTimestampMs: 1200, mimeType: "image/gif" }),
      ).assetKey,
      `sha256:${HASH_A}@1200`,
    );

    // path_overwritten and weak_url must also respect frameTimestampMs scoping.
    const overwrittenWrongFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: HASH_B,
          dHash: DHASH_FAR,
          frameTimestampMs: 1200,
          mimeType: "image/gif",
          canonicalPath: "/repos/sample/img/anim.gif",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [gifFrameZero],
      settings,
    );
    assert.equal(overwrittenWrongFrame.kind, "none");

    const overwrittenSameFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: HASH_B,
          dHash: DHASH_FAR,
          frameTimestampMs: 0,
          mimeType: "image/gif",
          canonicalPath: "/repos/sample/img/anim.gif",
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [gifFrameZero],
      settings,
    );
    assert.equal(overwrittenSameFrame.kind, "path_overwritten");

    const weakGifFrameZero = makeAsset({
      assetKey: "url:0123456789abcdef@frame:0",
      contentHash: null,
      dHash: null,
      frameTimestampMs: 0,
      weakUrlKey: "https://example.com/images/anim.gif",
      isWeakBinding: true,
    });
    const weakWrongFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: null,
          dHash: null,
          canonicalPath: null,
          frameTimestampMs: 800,
          weakUrlKey: "https://example.com/images/anim.gif",
          isCorsTainted: true,
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [weakGifFrameZero],
      settings,
    );
    assert.equal(weakWrongFrame.kind, "none");

    const weakSameFrame = classifyImageMatch(
      {
        ...makeFingerprint({
          contentHash: null,
          dHash: null,
          canonicalPath: null,
          frameTimestampMs: 0,
          weakUrlKey: "https://example.com/images/anim.gif",
          isCorsTainted: true,
        }),
        projectId: "proj_sample0001",
        threadId: "thr_sample0001",
      },
      [weakGifFrameZero],
      settings,
    );
    assert.equal(weakSameFrame.kind, "weak_url");
  });

  it("returns none when no candidate exists or project differs", () => {
    const otherProject = makeAsset({
      projectId: "proj_sample0002",
    });
    const input = {
      ...makeFingerprint(),
      projectId: "proj_sample0001",
      threadId: "thr_sample0001",
    };
    const result = classifyImageMatch(input, [otherProject], settings);
    assert.equal(result.kind, "none");
    assert.equal(result.asset, null);
  });
});
