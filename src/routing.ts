import { HttpError } from "./errors";
import { findAccountRoute, findCategorizationRule } from "./rules";
import type {
  CategorizedTransaction,
  NamedWalletEntity,
  ParsedTransaction,
  RoutedTransaction,
  SmsMessage,
} from "./types";

const DEFAULT_LABEL: NamedWalletEntity = {
  id: "00000000-0000-4000-8000-900000000021",
  name: "Mi",
};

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
    labels: rule?.assign.labels?.length ? rule.assign.labels : [DEFAULT_LABEL],
  };

  if (rule) {
    categorized.category = rule.assign.category;
    categorized.categorizationRuleId = rule.id;
  }

  return categorized;
}
