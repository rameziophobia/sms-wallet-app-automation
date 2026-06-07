import type { Env, SmsMessage } from "./types";

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function idempotencyKey(sms: SmsMessage): Promise<string> {
  const stableParts = [
    sms.messageId,
    sms.deliveryId,
    sms.sender,
    sms.receivedAt,
    sms.message,
  ];

  return `sms:${await sha256Hex(stableParts.filter(Boolean).join("|"))}`;
}

export async function isDuplicate(env: Env, key: string): Promise<boolean> {
  if (!env.IDEMPOTENCY) return false;
  return (await env.IDEMPOTENCY.get(key)) !== null;
}

export async function markProcessing(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.put(key, "processing", {
    expirationTtl: readTtl(env),
  });
}

export async function markPosted(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.put(key, "posted", {
    expirationTtl: readTtl(env),
  });
}

export async function clearIdempotency(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.delete(key);
}

function readTtl(env: Env): number {
  const ttl = Number(env.IDEMPOTENCY_TTL_SECONDS ?? 60 * 60 * 24 * 7);
  return Number.isFinite(ttl) && ttl > 0 ? Math.floor(ttl) : 60 * 60 * 24 * 7;
}
