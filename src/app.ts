import { HttpError } from "./errors";
import {
  clearIdempotency,
  idempotencyKey,
  isDuplicate,
  markPosted,
  markProcessing,
} from "./idempotency";
import { parseSms } from "./parser";
import { jsonResponse } from "./response";
import { categorizeTransaction, routeAccount } from "./routing";
import { normalizeSmsGatePayload } from "./smsGate";
import { verifySmsGateSignature } from "./signature";
import type { Env } from "./types";
import { buildWalletRecord, postToWallet } from "./wallet";

export async function handleRequest(
  request: Request,
  env: Env,
): Promise<Response> {
  const url = new URL(request.url);

  if (request.method === "GET" && url.pathname === "/health") {
    return jsonResponse({ ok: true });
  }

  if (url.pathname !== "/sms-webhook") {
    return jsonResponse({ error: "not_found" }, 404);
  }

  if (request.method !== "POST") {
    return jsonResponse({ error: "method_not_allowed" }, 405);
  }

  return handleSmsWebhook(request, env);
}

async function handleSmsWebhook(request: Request, env: Env): Promise<Response> {
  const rawBody = await request.text();
  await verifySmsGateSignature(request, env, rawBody);

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }

  const sms = normalizeSmsGatePayload(payload);

  if (sms.event && sms.event !== "sms:received") {
    return jsonResponse({
      ok: true,
      status: "skipped",
      reason: "unsupported_event",
      event: sms.event,
    });
  }

  const key = await idempotencyKey(sms);
  if (await isDuplicate(env, key)) {
    return jsonResponse({
      ok: true,
      status: "duplicate",
      idempotencyKey: key,
    });
  }

  await markProcessing(env, key);

  try {
    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const walletRecord = buildWalletRecord(categorized);
    const walletResponse = await postToWallet(env, walletRecord);
    await markPosted(env, key);

    return jsonResponse({
      ok: true,
      status: "posted",
      idempotencyKey: key,
      parseRuleId: parsed.parseRuleId,
      accountRouteId: routed.accountRouteId,
      categorizationRuleId: categorized.categorizationRuleId ?? null,
      walletRecord,
      walletResponse,
    });
  } catch (error) {
    await clearIdempotency(env, key);
    throw error;
  }
}

export async function handleError(error: unknown): Promise<Response> {
  if (error instanceof HttpError) {
    if (error.status === 200) {
      return jsonResponse({
        ok: true,
        status: "skipped",
        reason: error.code,
        message: error.message,
        details: error.details,
      });
    }

    return jsonResponse(
      {
        ok: false,
        error: error.code,
        message: error.message,
        details: error.details,
      },
      error.status,
    );
  }

  const message = error instanceof Error ? error.message : "Unknown error";
  return jsonResponse(
    {
      ok: false,
      error: "internal_error",
      message,
    },
    500,
  );
}
