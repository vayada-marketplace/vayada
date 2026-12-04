import { z } from "zod";

import type {
  FinanceFolioKmsDecryptPort,
  FinanceFolioKmsWritePort,
} from "../domains/financeFolioRecipientCodec.js";

/**
 * A connected channel account's access token under KMS (VAY-2537). The ciphertext is bound to the
 * property, the connection and the token revision, so a stored token can't be moved to another
 * hotel or replayed after a reconnect. Every failure is the same opaque error: the token, KMS's
 * messages and the reason never reach a log or a response.
 */
type Scope = { propertyId: string; connectionId: string; revision: number };
const scopeSchema = z.object({
  propertyId: z.uuid(),
  connectionId: z.uuid(),
  revision: z.int().positive(),
});
const tokenSchema = z.string().min(16).max(2048);
const arnSchema = z.string().regex(/^arn:[a-z0-9-]+:kms:[a-z0-9-]+:\d{12}:key\/[a-z0-9-]+$/);
const PURPOSE = "concierge-channel-token-v1";
const MIN_CIPHERTEXT = 29;
const MAX_CIPHERTEXT = 6144;

export type ConciergeTokenCodecConfig = {
  kms: Pick<FinanceFolioKmsWritePort, "encrypt"> & FinanceFolioKmsDecryptPort;
  currentKeyArn: string;
  /** Keys that may still decrypt older rows, the current one included. */
  allowedKeyArns: readonly string[];
};

export type SealedToken = { ciphertext: Buffer; keyArn: string };
export type ConciergeTokenCodec = ReturnType<typeof createConciergeTokenCodec>;

export function createConciergeTokenCodec(config: ConciergeTokenCodecConfig) {
  const unavailable = () => new Error("Concierge channel token unavailable.");
  if (
    !arnSchema.safeParse(config.currentKeyArn).success ||
    !config.allowedKeyArns.includes(config.currentKeyArn) ||
    config.allowedKeyArns.some((arn) => !arnSchema.safeParse(arn).success)
  )
    throw unavailable();
  const context = (scope: Scope) => {
    const parsed = scopeSchema.parse(scope);
    return {
      purpose: PURPOSE,
      propertyId: parsed.propertyId,
      connectionId: parsed.connectionId,
      revision: String(parsed.revision),
    };
  };
  return {
    async seal(scope: Scope, token: string): Promise<SealedToken> {
      try {
        const result = await config.kms.encrypt({
          Plaintext: Buffer.from(tokenSchema.parse(token), "utf8"),
          KeyId: config.currentKeyArn,
          EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
          EncryptionContext: context(scope),
        });
        const blob = result.CiphertextBlob;
        if (
          !(blob instanceof Uint8Array) ||
          result.KeyId !== config.currentKeyArn ||
          blob.length < MIN_CIPHERTEXT ||
          blob.length > MAX_CIPHERTEXT
        )
          throw unavailable();
        return { ciphertext: Buffer.from(blob), keyArn: config.currentKeyArn };
      } catch {
        throw unavailable();
      }
    },
    async open(scope: Scope, sealed: SealedToken): Promise<string> {
      try {
        if (
          !config.allowedKeyArns.includes(sealed.keyArn) ||
          !Buffer.isBuffer(sealed.ciphertext) ||
          sealed.ciphertext.length < MIN_CIPHERTEXT ||
          sealed.ciphertext.length > MAX_CIPHERTEXT
        )
          throw unavailable();
        const result = await config.kms.decrypt({
          CiphertextBlob: sealed.ciphertext,
          KeyId: sealed.keyArn,
          EncryptionAlgorithm: "SYMMETRIC_DEFAULT",
          EncryptionContext: context(scope),
        });
        if (!(result.Plaintext instanceof Uint8Array) || result.KeyId !== sealed.keyArn)
          throw unavailable();
        return tokenSchema.parse(Buffer.from(result.Plaintext).toString("utf8"));
      } catch {
        throw unavailable();
      }
    },
  };
}
