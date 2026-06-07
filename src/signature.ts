import { HttpError } from "./errors";
import type { Env } from "./types";

function hexToBytes(hex: string): Uint8Array | undefined {
  if (!/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) return undefined;

  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;

  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index]! ^ b[index]!;
  }
  return diff === 0;
}

async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return [...new Uint8Array(signature)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifySmsGateSignature(
  request: Request,
  env: Env,
  rawBody: string,
): Promise<void> {
  const requireSignature = env.REQUIRE_SMS_GATE_SIGNATURE === "true";
  const signingKey = env.SMS_GATE_SIGNING_KEY;

  if (!signingKey) {
    if (requireSignature) {
      throw new HttpError(
        500,
        "signature_key_missing",
        "SMS_GATE_SIGNING_KEY is required when signature verification is enabled.",
      );
    }
    return;
  }

  const timestamp = request.headers.get("x-timestamp");
  const signature = request.headers.get("x-signature");
  if (!timestamp || !signature) {
    if (!requireSignature) return;

    throw new HttpError(
      401,
      "signature_missing",
      "Missing SMS Gate signature headers.",
    );
  }

  const expectedHex = await hmacSha256Hex(signingKey, `${rawBody}${timestamp}`);
  const expectedBytes = hexToBytes(expectedHex);
  const actualBytes = hexToBytes(signature);

  if (!expectedBytes || !actualBytes || !constantTimeEqual(expectedBytes, actualBytes)) {
    throw new HttpError(
      401,
      "signature_invalid",
      "Invalid SMS Gate webhook signature.",
    );
  }
}
