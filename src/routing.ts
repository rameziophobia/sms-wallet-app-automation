import { HttpError } from "./errors";
import { findAccountRoute, findCategorizationRule, rules } from "./rules";
import type {
  CategorizedTransaction,
  ParsedTransaction,
  RoutedTransaction,
  SmsMessage,
} from "./types";

export function routeAccount(
  sms: SmsMessage,
  transaction: ParsedTransaction,
): RoutedTransaction {
  const route = findAccountRoute(sms, transaction);
  if (!route) {
    throw new HttpError(422, "account_route_missing", "No account route matched.", {
      sender: sms.sender,
      cardLast4: transaction.cardLast4,
      currency: transaction.currency,
      parseRuleId: transaction.parseRuleId,
    });
  }

  return {
    ...transaction,
    account: route.account,
    accountRouteId: route.id,
  };
}

export function categorizeTransaction(
  sms: SmsMessage,
  transaction: RoutedTransaction,
): CategorizedTransaction {
  const rule = findCategorizationRule(sms, transaction);
  const categorized: CategorizedTransaction = {
    ...transaction,
    labels: rule?.assign.labels?.length
      ? rule.assign.labels
      : [rules.defaults.defaultLabel],
  };

  if (rule) {
    categorized.category = rule.assign.category;
    categorized.categorizationRuleId = rule.id;
  }

  return categorized;
}
