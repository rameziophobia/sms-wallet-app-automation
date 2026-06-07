import { HttpError } from "./errors";
import type { SmsMessage } from "./types";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? (value as UnknownRecord) : {};
}

function readString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function normalizeSmsGatePayload(input: unknown): SmsMessage {
  const root = asRecord(input);
  const payload = asRecord(root.payload);
  const sender = readString(payload.sender) ?? readString(payload.phoneNumber);
  const message = readString(payload.message);

  if (!sender || !message) {
    throw new HttpError(
      400,
      "invalid_sms_payload",
      "Expected payload.sender and payload.message.",
    );
  }

  const normalized: SmsMessage = {
    sender,
    message,
  };
  const event = readString(root.event);
  const webhookId = readString(root.webhookId);
  const deliveryId = readString(root.id);
  const messageId = readString(payload.messageId);
  const receivedAt = readString(payload.receivedAt);

  if (event) normalized.event = event;
  if (webhookId) normalized.webhookId = webhookId;
  if (deliveryId) normalized.deliveryId = deliveryId;
  if (messageId) normalized.messageId = messageId;
  if (receivedAt) normalized.receivedAt = receivedAt;

  return normalized;
}
