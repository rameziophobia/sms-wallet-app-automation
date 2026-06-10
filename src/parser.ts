import { HttpError } from "./errors";
import { deriveRecordDate } from "./dates";
import { findIgnoreRule, matchesRule, rules, sortByPriority } from "./rules";
import type { ParseRule, ParsedTransaction, SmsMessage } from "./types";

function normalizeBody(message: string): string {
  return message.replace(/\s+/g, " ").trim();
}

function readGroup(
  matchGroups: Record<string, string | undefined>,
  groupName?: string,
): string | undefined {
  if (!groupName) return undefined;
  const value = matchGroups[groupName];
  return value?.trim() || undefined;
}

function parseAmount(value: string | undefined, rule: ParseRule): number {
  if (!value) {
    throw new HttpError(
      422,
      "parse_amount_missing",
      `Parse rule ${rule.id} did not extract an amount.`,
    );
  }

  const amount = Number(value.replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new HttpError(
      422,
      "parse_amount_invalid",
      `Parse rule ${rule.id} extracted an invalid amount.`,
    );
  }

  return amount;
}

export function parseSms(sms: SmsMessage): ParsedTransaction {
  const ignored = findIgnoreRule(sms);
  if (ignored) {
    throw new HttpError(200, "sms_ignored", ignored.reason, {
      ignoreRuleId: ignored.id,
    });
  }

  const body = normalizeBody(sms.message);

  for (const rule of sortByPriority(rules.parseRules)) {
    if (!rule.enabled || !matchesRule(rule.match, sms)) continue;

    const regex = new RegExp(rule.extract.regex, rule.extract.flags);
    const match = body.match(regex);
    if (!match?.groups) continue;

    const groups = match.groups;
    const amount = parseAmount(readGroup(groups, rule.extract.groups.amount), rule);
    const currency =
      readGroup(groups, rule.extract.groups.currency) ??
      rule.extract.defaults?.currency;

    if (!currency) {
      throw new HttpError(
        422,
        "parse_currency_missing",
        `Parse rule ${rule.id} did not extract a currency.`,
      );
    }

    const cardLast4 = readGroup(groups, rule.extract.groups.cardLast4);
    const merchant =
      readGroup(groups, rule.extract.groups.merchant) ??
      rule.extract.defaults?.merchant;
    const counterParty = readGroup(groups, rule.extract.groups.counterParty);
    const transaction: ParsedTransaction = {
      sender: sms.sender,
      rawMessage: sms.message,
      amount,
      currency,
      direction: rule.transaction.direction,
      paymentType: rule.transaction.paymentType,
      recordState: rule.transaction.recordState ?? "cleared",
      recordDate: deriveRecordDate(
        {
          day: readGroup(groups, rule.extract.groups.day),
          month: readGroup(groups, rule.extract.groups.month),
          year: readGroup(groups, rule.extract.groups.year),
          dateToken: readGroup(groups, rule.extract.groups.dateToken),
          numericDate: readGroup(groups, rule.extract.groups.numericDate),
        },
        sms.receivedAt,
      ),
      parseRuleId: rule.id,
    };

    if (cardLast4) transaction.cardLast4 = cardLast4;
    if (merchant) transaction.merchant = merchant;
    if (counterParty) transaction.counterParty = counterParty;

    return transaction;
  }

  throw new HttpError(422, "sms_parse_unsupported", "No SMS parse rule matched.");
}
