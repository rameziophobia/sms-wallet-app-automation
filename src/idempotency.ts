import type { Env, SmsMessage } from "./types";

const defaultProcessingTtlSeconds = 60 * 10;
const defaultPostedTtlSeconds = 60 * 60 * 24 * 30;

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

function normalizeReceivedAt(value: string | undefined): string {
  if (!value) return "";

  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value.trim() : parsed.toISOString();
}

export async function idempotencyKey(sms: SmsMessage): Promise<string> {
  // Delivery IDs can differ between SMS Gate and manual Android backfills.
  // The durable identity is the SMS content itself.
  const stableParts = [
    normalizeText(sms.sender),
    normalizeReceivedAt(sms.receivedAt),
    normalizeText(sms.message),
  ];

  return `sms:${await sha256Hex(stableParts.join("|"))}`;
}

export async function isDuplicate(env: Env, key: string): Promise<boolean> {
  if (!env.IDEMPOTENCY) return false;
  return (await env.IDEMPOTENCY.get(key)) !== null;
}

export async function markProcessing(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.put(key, "processing", {
    expirationTtl: readProcessingTtl(env),
  });
}

export async function markPosted(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.put(key, "posted", {
    expirationTtl: readPostedTtl(env),
  });
}

export async function clearIdempotency(env: Env, key: string): Promise<void> {
  if (!env.IDEMPOTENCY) return;
  await env.IDEMPOTENCY.delete(key);
}

function readProcessingTtl(env: Env): number {
  const ttl = Number(env.IDEMPOTENCY_PROCESSING_TTL_SECONDS ?? defaultProcessingTtlSeconds);
  return Number.isFinite(ttl) && ttl > 0
    ? Math.floor(ttl)
    : defaultProcessingTtlSeconds;
}

function readPostedTtl(env: Env): number {
  const ttl = Number(env.IDEMPOTENCY_TTL_SECONDS ?? defaultPostedTtlSeconds);
  return Number.isFinite(ttl) && ttl > 0 ? Math.floor(ttl) : defaultPostedTtlSeconds;
}
