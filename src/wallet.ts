import { HttpError } from "./errors";
import type { CategorizedTransaction, Env, WalletRecordInput } from "./types";

const DEFAULT_WALLET_API_BASE = "https://rest.budgetbakers.com/wallet";
const WALLET_SYSTEM_TRANSFER_CATEGORY_ID = "5c5c4e21-00c8-8000-8000-000000000000";
// Wallet enforces its field limits on UTF-8 byte length, so Arabic notes (2
// bytes per character) overflow well before reaching 255 characters.
const WALLET_FIELD_MAX_BYTES = 255;

const utf8Encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

function clipToBytes(
  value: string | undefined,
  maxBytes: number,
): string | undefined {
  if (!value) return undefined;
  if (utf8ByteLength(value) <= maxBytes) return value;

  let bytes = 0;
  let result = "";
  for (const char of value) {
    const charBytes = utf8ByteLength(char);
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    result += char;
  }
  return result;
}

function compactJoin(parts: Array<string | undefined>, separator: string): string {
  return parts.filter(Boolean).join(separator);
}

// Strip constant boilerplate (contact lines, running balances) so the useful
// part of the SMS survives clipping into the note.
function cleanMessageForNote(message: string): string {
  return message
    .replace(/\s*للمزيد[\s\S]*$/u, "")
    .replace(/\s*المتاح\s+[\d.,]+\s*جم/u, "")
    .replace(/\.?\s*Your available (?:limit|balance) is\s+[A-Z]{3}\s*[\d.,]+\.?/iu, "")
    .replace(/\.?\s*For further details,?\s*please contact HSBC call centre\.?/iu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function formatAmount(transaction: CategorizedTransaction): string {
  const signedAmount =
    transaction.direction === "expense"
      ? -Math.abs(transaction.amount)
      : Math.abs(transaction.amount);

  return signedAmount.toFixed(2);
}

function buildNote(transaction: CategorizedTransaction): string | undefined {
  const head = transaction.merchant ?? transaction.counterParty;
  const tail = compactJoin(
    [`parse ${transaction.parseRuleId}`, `route ${transaction.accountRouteId}`],
    " | ",
  );
  const message = cleanMessageForNote(transaction.rawMessage);

  const compose = (body: string | undefined): string | undefined =>
    compactJoin([head, body, tail], " | ") || undefined;

  const full = compose(message || undefined);
  if (!full || utf8ByteLength(full) <= WALLET_FIELD_MAX_BYTES) return full;

  // The message is the flexible part: shrink it to whatever byte budget the
  // fixed head/tail leave behind, then hard-clip as a final guarantee.
  const skeleton = compose(undefined) ?? "";
  const separatorBytes = skeleton ? utf8ByteLength(" | ") : 0;
  const budget = WALLET_FIELD_MAX_BYTES - utf8ByteLength(skeleton) - separatorBytes;
  const clippedMessage = budget > 0 ? clipToBytes(message, budget) : undefined;

  return clipToBytes(compose(clippedMessage) ?? skeleton, WALLET_FIELD_MAX_BYTES);
}

function assignableCategoryId(transaction: CategorizedTransaction): string | undefined {
  if (!transaction.category) return undefined;
  if (transaction.category.id === WALLET_SYSTEM_TRANSFER_CATEGORY_ID) return undefined;

  return transaction.category.id;
}

export function buildWalletRecord(
  transaction: CategorizedTransaction,
): WalletRecordInput {
  const counterParty = clipToBytes(
    transaction.merchant ?? transaction.counterParty,
    WALLET_FIELD_MAX_BYTES,
  );
  const note = buildNote(transaction);
  const categoryId = assignableCategoryId(transaction);
  const record: WalletRecordInput = {
    accountId: transaction.account.id,
    amount: formatAmount(transaction),
    recordDate: transaction.recordDate,
    paymentType: transaction.paymentType,
    recordState: transaction.recordState,
    ...(categoryId ? { categoryId } : {}),
    ...(transaction.labels.length
      ? { labelIds: transaction.labels.map((label) => label.id) }
      : {}),
  };

  if (counterParty) record.counterParty = counterParty;
  if (note) record.note = note;

  return record;
}

export async function postToWallet(
  env: Env,
  record: WalletRecordInput,
): Promise<unknown> {
  const token = env.WALLET_API_TOKEN || env.WALLET_TOKEN;
  if (!token) {
    throw new HttpError(
      500,
      "wallet_token_missing",
      "WALLET_API_TOKEN or WALLET_TOKEN is required.",
    );
  }

  const apiBase = env.WALLET_API_BASE || DEFAULT_WALLET_API_BASE;
  const response = await fetch(`${apiBase.replace(/\/$/, "")}/v1/api/records`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify([record]),
  });

  const text = await response.text();
  let body: unknown = text;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!response.ok) {
    throw new HttpError(
      502,
      "wallet_post_failed",
      `Wallet API returned HTTP ${response.status}.`,
      body,
    );
  }

  if (
    response.status === 207 &&
    body &&
    typeof body === "object" &&
    "results" in body &&
    Array.isArray(body.results) &&
    body.results[0]?.success === false
  ) {
    throw new HttpError(
      502,
      "wallet_post_partial_failure",
      "Wallet API returned a partial failure.",
      body,
    );
  }

  return body;
}
