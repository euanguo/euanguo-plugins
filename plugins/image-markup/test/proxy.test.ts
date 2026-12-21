import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  executeProxyImage,
  isPrivateOrReservedIp,
  isValidImageMagicBytes,
  proxyImage,
} from "../server/proxy.ts";

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "ascii");
const VALID_WEBP = Buffer.from("RIFF\x10\x00\x00\x00WEBP", "ascii");
const VALID_BMP = Buffer.from("BM\x36\x00\x00\x00", "ascii");
const VALID_ICO = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00]);
const VALID_AVIF = Buffer.from("\x00\x00\x00\x18ftypavif\x00\x00\x00\x00", "ascii");

const ipv4 = (a: number, b: number, c: number, d: number): string =>
  [a, b, c, d].join(".");

describe("image proxy SSRF IP filtering", () => {
  it("blocks IPv4-mapped, NAT64, 6to4, IPv4-translated, Teredo, documentation, benchmarking, and discard IPv6 ranges", () => {
    const privateA = ipv4(10, 0, 0, 1);
    const privateASub = ipv4(10, 1, 2, 3);
    const privateB = ipv4(172, 16, 0, 1);
    const privateC = ipv4(192, 168, 1, 1);
    const blocked = [
      // Loopback / unspecified / private / metadata IPv4
      "127.0.0.1",
      privateA,
      privateB,
      privateC,
      "169.254.169.254",
      "0.0.0.0",
      // Basic IPv6
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "fec0::1",
      "ff02::1",
      // IPv4-mapped ::ffff:0:0/96
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      `::ffff:${privateASub}`,
      // IPv4-translated ::ffff:0:0:0/96
      "::ffff:0:127.0.0.1",
      `::ffff:0:${privateA}`,
      "::ffff:0:169.254.169.254",
      // Deprecated IPv4-compatible ::/96
      "::93.184.216.34",
      // NAT64 well-known 64:ff9b::/96 & local-use 64:ff9b:1::/48
      "64:ff9b::127.0.0.1",
      `64:ff9b::${privateA}`,
      "64:ff9b::169.254.169.254",
      "64:ff9b:1::93.184.216.34",
      "64:ff9b:1::127.0.0.1",
      // 6to4 2002::/16 embedding loopback / RFC1918 / metadata IPv4
      "2002:7f00:0001::1", // 127.0.0.1
      "2002:0a00:0001::1", // RFC1918 class A
      "2002:a9fe:a9fe::1", // 169.254.169.254
      "2002:c0a8:0101::1", // RFC1918 class C
      // Teredo, documentation, benchmarking, discard
      "2001:0::1",
      "2001:db8::1",
      "2001:2::1",
      "100::1",
    ];
    for (const ip of blocked) {
      assert.equal(isPrivateOrReservedIp(ip), true, `expected blocked: ${ip}`);
    }

    const allowed = [
      "93.184.216.34",
      "1.1.1.1",
      "2606:2800:220:1:248:1893:25c8:1946",
      "::ffff:93.184.216.34",
      "::ffff:0:93.184.216.34",
      "64:ff9b::93.184.216.34",
      "2002:5db8:d822::1", // 93.184.216.34
    ];
    for (const ip of allowed) {
      assert.equal(isPrivateOrReservedIp(ip), false, `expected allowed: ${ip}`);
    }
  });
});

describe("image magic bytes validation", () => {
  it("accepts valid raster signatures and rejects spoofed HTML/XML/SVG payloads", () => {
    assert.equal(isValidImageMagicBytes(VALID_PNG, "image/png"), true);
    assert.equal(isValidImageMagicBytes(VALID_JPEG, "image/jpeg"), true);
    assert.equal(isValidImageMagicBytes(VALID_GIF, "image/gif"), true);
    assert.equal(isValidImageMagicBytes(VALID_WEBP, "image/webp"), true);
    assert.equal(isValidImageMagicBytes(VALID_BMP, "image/bmp"), true);
    assert.equal(isValidImageMagicBytes(VALID_ICO, "image/x-icon"), true);
    assert.equal(isValidImageMagicBytes(VALID_AVIF, "image/avif"), true);

    assert.equal(
      isValidImageMagicBytes(Buffer.from("<html><script>alert(1)</script></html>"), "image/png"),
      false,
    );
    assert.equal(
      isValidImageMagicBytes(Buffer.from("  <!DOCTYPE html><body>x</body>"), "image/jpeg"),
      false,
    );
    assert.equal(
      isValidImageMagicBytes(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/png"),
      false,
    );
    assert.equal(isValidImageMagicBytes(VALID_JPEG, "image/png"), false);
    assert.equal(isValidImageMagicBytes(Buffer.alloc(0), "image/png"), false);
  });
});

describe("image proxy HTTP enforcement", () => {
  let server: http.Server;
  let baseUrl = "";

  before(async () => {
    server = http.createServer((req, res) => {
      const path = req.url ?? "/";
      if (path === "/valid.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(VALID_PNG);
        return;
      }
      if (path === "/vector.svg") {
        res.writeHead(200, { "Content-Type": "image/svg+xml" });
        res.end('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
        return;
      }
      if (path === "/spoofed.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end("<html><body><script>alert(1)</script></body></html>");
        return;
      }
      if (path === "/redirect-loop") {
        res.writeHead(302, { Location: "/redirect-loop" });
        res.end();
        return;
      }
      if (path === "/redirect-private") {
        res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
        res.end();
        return;
      }
      if (path === "/too-big-header") {
        res.writeHead(200, {
          "Content-Type": "image/png",
          "Content-Length": String(21 * 1024 * 1024),
        });
        res.end();
        return;
      }
      if (path === "/too-big-stream") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.write(VALID_PNG);
        res.end(Buffer.alloc(2048));
        return;
      }
      if (path === "/slow") {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { "Content-Type": "image/png" });
            res.end(VALID_PNG);
          }
        }, 400);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const localAllowedDeps = {
    isBlockedIp: (address: string) => address === "169.254.169.254",
    isBlockedHost: () => false,
  };

  it("blocks direct private URLs through public proxyImage entrypoint", async () => {
    const result = await proxyImage(`${baseUrl}/valid.png`);
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /本机|内网|保留/u);
  });

  it("accepts a valid PNG and returns its SHA-256 hash", async () => {
    const result = await executeProxyImage(
      `${baseUrl}/valid.png`,
      {},
      localAllowedDeps,
    );
    assert.equal(result.ok, true);
    assert.equal(result.contentType, "image/png");
    assert.equal(result.byteLength, VALID_PNG.byteLength);
    assert.match(result.contentHash ?? "", /^[a-f0-9]{64}$/u);
  });

  it("rejects image/svg+xml by default", async () => {
    const result = await executeProxyImage(
      `${baseUrl}/vector.svg`,
      {},
      localAllowedDeps,
    );
    assert.equal(result.ok, false);
    assert.equal(result.contentType, "image/svg+xml");
    assert.match(result.error ?? "", /SVG/u);
  });

  it("rejects HTML disguised as image/png", async () => {
    const result = await executeProxyImage(
      `${baseUrl}/spoofed.png`,
      {},
      localAllowedDeps,
    );
    assert.equal(result.ok, false);
    assert.match(result.error ?? "", /签名|伪装/u);
  });

  it("validates redirect targets and caps redirect hops", async () => {
    const privateRedirect = await executeProxyImage(
      `${baseUrl}/redirect-private`,
      {},
      localAllowedDeps,
    );
    assert.equal(privateRedirect.ok, false);
    assert.match(privateRedirect.error ?? "", /本机|内网|保留/u);

    const loopRedirect = await executeProxyImage(
      `${baseUrl}/redirect-loop`,
      {},
      { ...localAllowedDeps, maxRedirects: 2 },
    );
    assert.equal(loopRedirect.ok, false);
    assert.match(loopRedirect.error ?? "", /重定向次数/u);
  });

  it("enforces byte limits (header & stream) and request timeout", async () => {
    const headerTooBig = await executeProxyImage(
      `${baseUrl}/too-big-header`,
      {},
      localAllowedDeps,
    );
    assert.equal(headerTooBig.ok, false);
    assert.match(headerTooBig.error ?? "", /上限/u);

    const streamTooBig = await executeProxyImage(
      `${baseUrl}/too-big-stream`,
      {},
      { ...localAllowedDeps, maxBytes: 1024 },
    );
    assert.equal(streamTooBig.ok, false);
    assert.match(streamTooBig.error ?? "", /上限/u);

    const timedOut = await executeProxyImage(
      `${baseUrl}/slow`,
      {},
      { ...localAllowedDeps, timeoutMs: 80 },
    );
    assert.equal(timedOut.ok, false);
    assert.match(timedOut.error ?? "", /超时/u);
  });
});
