import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { createConciergeTokenCodec } from "./tokenCodec.js";

const keyArn = "arn:aws:kms:eu-west-1:269416271598:key/12345678-abcd";
const scope = {
  propertyId: "11111111-1111-4111-8111-111111111111",
  connectionId: "22222222-2222-4222-8222-222222222222",
  revision: 1,
};
const TOKEN = "EAAG-test-page-access-token-not-real";

/** A stand-in for KMS: AES-GCM with the encryption context as associated data, like KMS binds it. */
function codec(options: { keyId?: (keyId: string) => string } = {}) {
  const key = randomBytes(32);
  return createConciergeTokenCodec({
    currentKeyArn: keyArn,
    allowedKeyArns: [keyArn],
    kms: {
      async encrypt(input) {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(JSON.stringify(input.EncryptionContext)));
        const encrypted = Buffer.concat([cipher.update(input.Plaintext), cipher.final()]);
        return {
          KeyId: options.keyId?.(input.KeyId) ?? input.KeyId,
          CiphertextBlob: Buffer.concat([iv, cipher.getAuthTag(), encrypted]),
        };
      },
      async decrypt(input) {
        const bytes = Buffer.from(input.CiphertextBlob);
        const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        cipher.setAuthTag(bytes.subarray(12, 28));
        cipher.setAAD(Buffer.from(JSON.stringify(input.EncryptionContext)));
        return {
          KeyId: input.KeyId,
          Plaintext: Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]),
        };
      },
    },
  });
}

describe("Concierge channel token encryption (VAY-2537)", () => {
  it("opens a sealed token only for the same property, connection and revision", async () => {
    const tokens = codec();
    const sealed = await tokens.seal(scope, TOKEN);

    expect(sealed.ciphertext.includes(Buffer.from(TOKEN))).toBe(false);
    await expect(tokens.open(scope, sealed)).resolves.toBe(TOKEN);
    for (const other of [
      { ...scope, propertyId: "33333333-3333-4333-8333-333333333333" },
      { ...scope, connectionId: "33333333-3333-4333-8333-333333333333" },
      { ...scope, revision: 2 },
    ])
      await expect(tokens.open(other, sealed)).rejects.toThrow(
        "Concierge channel token unavailable.",
      );
  });

  it("refuses unknown keys, odd ciphertext and a KMS answer from another key, with one opaque error", async () => {
    const tokens = codec();
    const sealed = await tokens.seal(scope, TOKEN);

    await expect(
      tokens.open(scope, { ...sealed, keyArn: "arn:aws:kms:eu-west-1:269416271598:key/other" }),
    ).rejects.toThrow("Concierge channel token unavailable.");
    await expect(tokens.open(scope, { ...sealed, ciphertext: Buffer.alloc(8) })).rejects.toThrow(
      "Concierge channel token unavailable.",
    );
    await expect(
      codec({ keyId: () => "arn:aws:kms:eu-west-1:269416271598:key/other" }).seal(scope, TOKEN),
    ).rejects.toThrow("Concierge channel token unavailable.");
    await expect(tokens.seal(scope, "short")).rejects.toThrow(
      "Concierge channel token unavailable.",
    );
  });

  it("refuses a configuration whose current key is not allowed", () => {
    expect(() =>
      createConciergeTokenCodec({
        currentKeyArn: keyArn,
        allowedKeyArns: [],
        kms: { encrypt: async () => ({}), decrypt: async () => ({}) },
      }),
    ).toThrow("Concierge channel token unavailable.");
  });
});
