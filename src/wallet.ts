import { HttpError } from "./errors";
import type { CategorizedTransaction, Env, WalletRecordInput } from "./types";

const DEFAULT_WALLET_API_BASE = "https://rest.budgetbakers.com/wallet";
const WALLET_SYSTEM_TRANSFER_CATEGORY_ID = "5c5c4e21-00c8-8000-8000-000000000000";

function truncate(value: string | undefined, maxLength: number): string | undefined {
  if (!value) return undefined;
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

function compactJoin(parts: Array<string | undefined>, separator: string): string {
  return parts.filter(Boolean).join(separator);
}

function formatAmount(transaction: CategorizedTransaction): string {
  const signedAmount =
    transaction.direction === "expense"
      ? -Math.abs(transaction.amount)
      : Math.abs(transaction.amount);

  return signedAmount.toFixed(2);
}

function buildNote(transaction: CategorizedTransaction): string | undefined {
  return truncate(
    compactJoin(
      [
        transaction.merchant ?? transaction.counterParty,
        transaction.rawMessage,
        compactJoin(
          [
            `parse ${transaction.parseRuleId}`,
            `route ${transaction.accountRouteId}`,
          ],
          " | ",
        ),
      ],
      " | ",
    ),
    255,
  );
}

function assignableCategoryId(transaction: CategorizedTransaction): string | undefined {
  if (!transaction.category) return undefined;
  if (transaction.category.id === WALLET_SYSTEM_TRANSFER_CATEGORY_ID) return undefined;

  return transaction.category.id;
}

export function buildWalletRecord(
  transaction: CategorizedTransaction,
): WalletRecordInput {
  const counterParty = truncate(
    transaction.merchant ?? transaction.counterParty,
    255,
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
