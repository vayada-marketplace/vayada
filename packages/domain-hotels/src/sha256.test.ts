import { createHash, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { sha256Hex } from "./sha256.js";

const node = (text: string) => createHash("sha256").update(text).digest("hex");

describe("sha256Hex (VAY-2595)", () => {
  it("matches the published test vectors", () => {
    expect(sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("is exactly node:crypto's createHash('sha256') of the text, at every block boundary", () => {
    for (let length = 0; length <= 200; length += 1) {
      const text = "x".repeat(length);
      expect(sha256Hex(text), String(length)).toBe(node(text));
    }
  });

  it("encodes the text as UTF-8 as node:crypto does, lone surrogates included", () => {
    for (const text of [
      "Ä Ω 漢字 😀 é",
      '{"name":"Hôtel Señor","price":"1.545.000,00"}',
      "\ud800",
      "a\udc00b",
      "\u0000\u007f\u0080߿ࠀ￿",
    ]) {
      expect(sha256Hex(text), JSON.stringify(text)).toBe(node(text));
    }
  });

  it("matches node:crypto on random JSON and on a long text", () => {
    for (let i = 0; i < 300; i += 1) {
      const text = JSON.stringify({
        id: randomBytes(16).toString("hex"),
        note: randomBytes(1 + (i % 97)).toString("base64"),
        n: i,
      });
      expect(sha256Hex(text)).toBe(node(text));
    }
    const long = JSON.stringify(Array.from({ length: 20_000 }, (_, i) => [i, `room ${i}`]));
    expect(sha256Hex(long)).toBe(node(long));
  });
});
