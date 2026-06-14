export type Env = {
  WALLET_API_BASE?: string;
  WALLET_API_TOKEN?: string;
  WALLET_TOKEN?: string;
  SMS_GATE_SIGNING_KEY?: string;
  REQUIRE_SMS_GATE_SIGNATURE?: string;
  IDEMPOTENCY_TTL_SECONDS?: string;
  IDEMPOTENCY_PROCESSING_TTL_SECONDS?: string;
  IDEMPOTENCY?: KVNamespace;
};

export type SmsMessage = {
  event?: string;
  webhookId?: string;
  deliveryId?: string;
  messageId?: string;
  sender: string;
  message: string;
  receivedAt?: string;
};

export type PaymentType =
  | "cash"
  | "debit_card"
  | "credit_card"
  | "transfer"
  | "voucher"
  | "mobile_payment"
  | "web_payment";

export type RecordState = "cleared" | "reconciled" | "uncleared";
export type Direction = "expense" | "income";

export type NamedWalletEntity = {
  id: string;
  name: string;
};

export type ParsedTransaction = {
  sender: string;
  rawMessage: string;
  amount: number;
  currency: string;
  direction: Direction;
  paymentType: PaymentType;
  recordState: RecordState;
  recordDate: string;
  cardLast4?: string;
  merchant?: string;
  counterParty?: string;
  parseRuleId: string;
};

export type RoutedTransaction = ParsedTransaction & {
  account: NamedWalletEntity;
  accountRouteId: string;
};

export type CategorizedTransaction = RoutedTransaction & {
  category?: NamedWalletEntity;
  labels: NamedWalletEntity[];
  categorizationRuleId?: string;
};

export type WalletRecordInput = {
  accountId: string;
  amount: string;
  recordDate: string;
  paymentType: PaymentType;
  recordState?: RecordState;
  categoryId?: string;
  labelIds?: string[];
  note?: string;
  counterParty?: string;
};

export type MatchRule = {
  senderEquals?: string;
  senderIn?: string[];
  bodyIncludes?: string[];
  bodyExcludes?: string[];
  bodyRegex?: string;
  merchantContains?: string[];
  merchantRegex?: string;
  cardLast4In?: string[];
  currencyCodes?: string[];
  directionIn?: Direction[];
};

export type IgnoreRule = {
  id: string;
  enabled: boolean;
  priority: number;
  match: MatchRule;
  reason: string;
};

export type ParseRule = {
  id: string;
  enabled: boolean;
  priority: number;
  description: string;
  match: MatchRule;
  transaction: {
    direction: Direction;
    paymentType: PaymentType;
    recordState?: RecordState;
  };
  extract: {
    regex: string;
    flags?: string;
    groups: {
      amount?: string;
      currency?: string;
      cardLast4?: string;
      merchant?: string;
      day?: string;
      month?: string;
      year?: string;
      dateToken?: string;
      numericDate?: string;
      counterParty?: string;
    };
    defaults?: Record<string, string>;
  };
};

export type AccountRoute = {
  id: string;
  enabled: boolean;
  priority: number;
  match: MatchRule;
  account: NamedWalletEntity;
};

export type CategorizationRule = {
  id: string;
  enabled: boolean;
  priority: number;
  match: MatchRule;
  assign: {
    category: NamedWalletEntity;
    labels?: NamedWalletEntity[];
  };
};

export type SmsRules = {
  defaults: {
    defaultLabel: NamedWalletEntity;
  };
  ignoreRules: IgnoreRule[];
  parseRules: ParseRule[];
  accountRoutes: AccountRoute[];
  categorizationRules: CategorizationRule[];
};
