import rulesData from "../config/sms-rules.json";
import type {
  AccountRoute,
  CategorizationRule,
  IgnoreRule,
  MatchRule,
  ParsedTransaction,
  SmsMessage,
  SmsRules,
} from "./types";

export const rules = rulesData as SmsRules;

export function sortByPriority<T extends { priority: number }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.priority - b.priority);
}

export function matchesRule(
  match: MatchRule,
  sms: Pick<SmsMessage, "sender" | "message">,
  transaction?: Partial<ParsedTransaction>,
): boolean {
  if (match.senderEquals && sms.sender !== match.senderEquals) return false;
  if (match.senderIn && !match.senderIn.includes(sms.sender)) return false;

  if (
    match.bodyIncludes &&
    !match.bodyIncludes.every((value) => sms.message.includes(value))
  ) {
    return false;
  }

  if (
    match.bodyExcludes &&
    match.bodyExcludes.some((value) => sms.message.includes(value))
  ) {
    return false;
  }

  if (match.bodyRegex && !new RegExp(match.bodyRegex, "u").test(sms.message)) {
    return false;
  }

  if (
    match.cardLast4In &&
    (!transaction?.cardLast4 || !match.cardLast4In.includes(transaction.cardLast4))
  ) {
    return false;
  }

  if (
    match.currencyCodes &&
    (!transaction?.currency || !match.currencyCodes.includes(transaction.currency))
  ) {
    return false;
  }

  if (
    match.directionIn &&
    (!transaction?.direction || !match.directionIn.includes(transaction.direction))
  ) {
    return false;
  }

  const merchant = transaction?.merchant?.toUpperCase();
  if (
    match.merchantContains &&
    (!merchant ||
      !match.merchantContains.some((value) =>
        merchant.includes(value.toUpperCase()),
      ))
  ) {
    return false;
  }

  if (
    match.merchantRegex &&
    (!transaction?.merchant ||
      !new RegExp(match.merchantRegex, "iu").test(transaction.merchant))
  ) {
    return false;
  }

  return true;
}

export function findIgnoreRule(sms: SmsMessage): IgnoreRule | undefined {
  return sortByPriority(rules.ignoreRules).find(
    (rule) => rule.enabled && matchesRule(rule.match, sms),
  );
}

export function findAccountRoute(
  sms: SmsMessage,
  transaction: ParsedTransaction,
): AccountRoute | undefined {
  return sortByPriority(rules.accountRoutes).find(
    (route) => route.enabled && matchesRule(route.match, sms, transaction),
  );
}

export function findCategorizationRule(
  sms: SmsMessage,
  transaction: ParsedTransaction,
): CategorizationRule | undefined {
  return sortByPriority(rules.categorizationRules).find(
    (rule) => rule.enabled && matchesRule(rule.match, sms, transaction),
  );
}
