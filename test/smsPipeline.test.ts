import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app";
import { parseSms } from "../src/parser";
import { categorizeTransaction, routeAccount } from "../src/routing";
import { normalizeSmsGatePayload } from "../src/smsGate";
import type { Env, SmsMessage } from "../src/types";
import { buildWalletRecord } from "../src/wallet";

const hsbcSecondCupSms: SmsMessage = {
  sender: "HSBC",
  message:
    "Your Credit Card ending with *** 6538 has been used for EGP 120 on 05/06/2026 at SECOND CUP. Your available limit is EGP 65287.00",
  receivedAt: "2026-06-05T10:47:59.496Z",
};

const nbeCreditSms: SmsMessage = {
  sender: "BanK-AlAhly",
  message:
    "تم خصم 140 جم من بطاقة الائتمان رقم 3432 عند COSTA CAFE 607 يوم 04-06 الساعة 10:49 المتاح 10000 جم للمزيد اتصل ب 19623.",
  receivedAt: "2026-06-04T10:49:37.520Z",
};

function webhookPayload(sms: SmsMessage): string {
  return JSON.stringify({
    event: "sms:received",
    payload: {
      sender: sms.sender,
      message: sms.message,
      receivedAt: sms.receivedAt,
      messageId: sms.messageId,
    },
  });
}

function createMemoryKv() {
  const entries = new Map<string, string>();
  const get = vi.fn(async (key: string) => entries.get(key) ?? null);
  const put = vi.fn(async (key: string, value: string, _options?: unknown) => {
    entries.set(key, value);
  });
  const deleteKey = vi.fn(async (key: string) => {
    entries.delete(key);
  });

  return {
    kv: {
      get,
      put,
      delete: deleteKey,
    } as unknown as KVNamespace,
    put,
  };
}

describe("SMS payload normalization", () => {
  it("normalizes the README/SMS Gate payload shape", () => {
    expect(
      normalizeSmsGatePayload({
        payload: {
          sender: "HSBC",
          message: "hello",
        },
      }),
    ).toEqual({
      sender: "HSBC",
      message: "hello",
    });
  });
});

describe("rule-driven SMS parsing", () => {
  it("parses, routes, categorizes, and builds a Wallet record for HSBC purchases", () => {
    const parsed = parseSms(hsbcSecondCupSms);
    const routed = routeAccount(hsbcSecondCupSms, parsed);
    const categorized = categorizeTransaction(hsbcSecondCupSms, routed);
    const record = buildWalletRecord(categorized);

    expect(parsed).toMatchObject({
      amount: 120,
      currency: "EGP",
      cardLast4: "6538",
      merchant: "SECOND CUP",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "hsbc-egp-credit-card-purchase",
    });
    expect(routed.account.name).toBe("HSBC credit");
    expect(categorized.category?.name).toBe("Coffee");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Mi"]);
    expect(record).toMatchObject({
      accountId: "5e4c5563-eac7-462a-92fd-716af1ff5b55",
      amount: "-120.00",
      paymentType: "credit_card",
      categoryId: "ce84b78a-a670-411d-90cf-e06f8b29dc0b",
      labelIds: ["7d38000a-a023-401a-b306-4614cdcc0970"],
      counterParty: "SECOND CUP",
    });
  });

  it("routes BanK-AlAhly credit-card purchases to the Credit account", () => {
    const parsed = parseSms(nbeCreditSms);
    const routed = routeAccount(nbeCreditSms, parsed);
    const categorized = categorizeTransaction(nbeCreditSms, routed);

    expect(parsed).toMatchObject({
      amount: 140,
      currency: "EGP",
      cardLast4: "3432",
      merchant: "COSTA CAFE 607",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "nbe-credit-card-purchase",
    });
    expect(routed.account.name).toBe("Credit");
    expect(categorized.category?.name).toBe("Coffee");
  });

  it("reads dash-separated BanK-AlAhly dates as MM-DD", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم خصم 400 جم من بطاقة الائتمان رقم 3432  عند KFC ECOMMERCE يوم 06-09 الساعة 17:56 المتاح 2693.82 جم للمزيد اتصل ب 19623.",
      receivedAt: "2026-06-09T17:56:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);

    expect(parsed).toMatchObject({
      amount: 400,
      cardLast4: "3432",
      merchant: "KFC ECOMMERCE",
      parseRuleId: "nbe-credit-card-purchase",
      recordDate: "2026-06-09T17:56:00.000Z",
    });
    expect(routed.account.name).toBe("Credit");
    expect(categorized.category?.name).toBe("Eat out");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Mi"]);
  });

  it("reads slash-separated BanK-AlAhly dates as DD/MM", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم خصم 33.85EGP من البطاقه المنتهية برقم 7902 عند PAYPAL *EARTHVERSIO يوم 30/12 الساعه 08:28 المتاح 2000.84 جم للمزيد",
      receivedAt: "2024-12-30T08:28:00.000Z",
    };

    const parsed = parseSms(sms);

    expect(parsed).toMatchObject({
      amount: 33.85,
      cardLast4: "7902",
      merchant: "PAYPAL *EARTHVERSIO",
      parseRuleId: "nbe-debit-card-purchase",
      recordDate: "2024-12-30T08:28:00.000Z",
    });
  });

  it("keeps the Wallet note within 255 UTF-8 bytes for Arabic SMS", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم خصم 400 جم من بطاقة الائتمان رقم 3432  عند KFC ECOMMERCE يوم 06-09 الساعة 17:56 المتاح 2693.82 جم للمزيد اتصل ب 19623.",
      receivedAt: "2026-06-09T17:56:00.000Z",
    };

    const record = buildWalletRecord(
      categorizeTransaction(sms, routeAccount(sms, parseSms(sms))),
    );

    const noteBytes = new TextEncoder().encode(record.note ?? "").length;
    expect(noteBytes).toBeLessThanOrEqual(255);
    // Boilerplate is stripped, structured head/tail survive.
    expect(record.note).toContain("KFC ECOMMERCE");
    expect(record.note).toContain("parse nbe-credit-card-purchase");
    expect(record.note).toContain("route nbe-credit-card-to-credit");
    expect(record.note).not.toContain("للمزيد");
  });

  it("clips very long Arabic merchant notes to 255 UTF-8 bytes", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message: `تم خصم 400 جم من بطاقة الائتمان رقم 3432 عند ${"محل".repeat(
        120,
      )} يوم 06-09 الساعة 17:56 المتاح 2693.82 جم للمزيد اتصل ب 19623.`,
      receivedAt: "2026-06-09T17:56:00.000Z",
    };

    const record = buildWalletRecord(
      categorizeTransaction(sms, routeAccount(sms, parseSms(sms))),
    );

    expect(new TextEncoder().encode(record.note ?? "").length).toBeLessThanOrEqual(
      255,
    );
    expect(
      new TextEncoder().encode(record.counterParty ?? "").length,
    ).toBeLessThanOrEqual(255);
  });

  it("categorizes Temu purchases as Online shopping", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 6538 has been used for EGP 390.05 on 10/06/2026 at Temu.com. Your available limit is EGP 57050.17",
      receivedAt: "2026-06-10T08:00:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(parsed).toMatchObject({
      amount: 390.05,
      currency: "EGP",
      cardLast4: "6538",
      merchant: "Temu.com",
      parseRuleId: "hsbc-egp-credit-card-purchase",
    });
    expect(routed.account.name).toBe("HSBC credit");
    expect(categorized.category?.name).toBe("Online shopping");
    expect(categorized.categorizationRuleId).toBe("merchant-online-shopping");
    expect(record.categoryId).toBe("5c5c07d8-0014-8000-8000-000000000000");
    expect(record.labelIds).toEqual(["7d38000a-a023-401a-b306-4614cdcc0970"]);
  });

  it("parses BanK-AlAhly debit 'By Mobile payment' purchases to Savings", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم خصم 29.00EGP من بطاقة الخصم المباشر رقم 2811 By Mobile payment عند AMAZON Prime EG يوم 08/06 الساعه 23:26 المتاح 5230.08 للمزيد إتصل ب 19623",
      receivedAt: "2026-06-08T23:26:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const record = buildWalletRecord(categorizeTransaction(sms, routed));

    expect(parsed).toMatchObject({
      amount: 29,
      currency: "EGP",
      cardLast4: "2811",
      merchant: "AMAZON Prime EG",
      direction: "expense",
      paymentType: "debit_card",
      parseRuleId: "nbe-debit-card-purchase",
      recordDate: "2026-06-08T23:26:00.000Z",
    });
    expect(routed.account.name).toBe("Savings");
    expect(record.accountId).toBe("ba8b57e8-e119-492a-8583-056112af2e2c");
  });

  it("routes old BanK-AlAhly 0220 instant transfers to NBE2", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم تنفيذ تحويل لحظي من حسابكم رقم 0220 بمبلغ 500 جم إلى RAMEZ N**** W***** B**** رقم مرجعي 123456 يوم 19-11 الساعة 10:00 للمزيد اتصل بـ 19623",
      receivedAt: "2023-11-19T08:00:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(parsed).toMatchObject({
      amount: 500,
      currency: "EGP",
      cardLast4: "0220",
      merchant: "Instant transfer",
      direction: "expense",
      paymentType: "transfer",
      parseRuleId: "nbe-instant-transfer-out",
    });
    expect(routed.account.name).toBe("NBE2");
    expect(categorized.category?.name).toBeUndefined();
    expect(record).toMatchObject({
      accountId: "9e573b52-c8f0-477f-9fc2-a0a65b8f5536",
      amount: "-500.00",
      paymentType: "transfer",
    });
  });

  it("routes old BanK-AlAhly 0016 instant transfers to Savings", () => {
    const sms: SmsMessage = {
      sender: "BanK-AlAhly",
      message:
        "تم إضافة تحويل لحظي لحسابكم رقم 0016 بمبلغ 185268 جم من محمود فراج محمد جنيدى رقم مرجعي 123456 يوم 12-02 الساعة 10:00 للمزيد اتصل بـ 19623",
      receivedAt: "2024-02-12T08:00:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const record = buildWalletRecord(categorizeTransaction(sms, routed));

    expect(parsed).toMatchObject({
      amount: 185268,
      currency: "EGP",
      cardLast4: "0016",
      merchant: "Instant transfer",
      direction: "income",
      paymentType: "transfer",
      parseRuleId: "nbe-instant-transfer-in",
    });
    expect(routed.account.name).toBe("Savings");
    expect(record).toMatchObject({
      accountId: "ba8b57e8-e119-492a-8583-056112af2e2c",
      amount: "185268.00",
      paymentType: "transfer",
    });
  });

  it("parses HSBC outward account transfers", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your HSBC Account ********9001 was debited with IPN outward transfer for EGP 245.50 on 06-06-2026 22:29 to HADY EHAB AHMED MOHAMED ALY with reference 0fc4e5cc. For further details, please contact HSBC call centre",
      receivedAt: "2026-06-06T19:32:45.249Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const record = buildWalletRecord(categorizeTransaction(sms, routed));

    expect(parsed).toMatchObject({
      amount: 245.5,
      currency: "EGP",
      cardLast4: "9001",
      counterParty: "HADY EHAB AHMED MOHAMED ALY",
      direction: "expense",
      paymentType: "transfer",
      parseRuleId: "hsbc-account-outward-transfer",
    });
    expect(routed.account.name).toBe("HSBC");
    expect(record).toMatchObject({
      accountId: "26eece85-5c2c-41b0-9aa5-7ffd4d514f24",
      amount: "-245.50",
      paymentType: "transfer",
      labelIds: ["7d38000a-a023-401a-b306-4614cdcc0970"],
    });
    expect(record.note?.length).toBeLessThanOrEqual(255);
    expect(record.note).not.toContain("SMS HSBC");
    expect(record.note).not.toContain("card 9001");
    expect(record.note).not.toContain("category");
  });

  it("parses legacy HSBC account transfers", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "From HSBC: 09SEP24 Internet Banking Transfer from 001-551***-001 EGP 11274- Your available balance is EGP 1000",
      receivedAt: "2024-09-09T10:00:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(parsed).toMatchObject({
      amount: 11274,
      currency: "EGP",
      cardLast4: "001",
      merchant: "Internet Banking Transfer",
      direction: "expense",
      paymentType: "transfer",
      parseRuleId: "hsbc-legacy-account-transfer-out",
    });
    expect(routed.account.name).toBe("HSBC");
    expect(categorized.category).toBeUndefined();
    expect(record).toMatchObject({
      accountId: "26eece85-5c2c-41b0-9aa5-7ffd4d514f24",
      amount: "-11274.00",
      paymentType: "transfer",
    });
    expect(record.categoryId).toBeUndefined();
  });

  it("does not post Wallet system Transfer category IDs", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "From HSBC: 09SEP24 Internet Banking Transfer from 001-551***-001 EGP 11274- Your available balance is EGP 1000",
      receivedAt: "2024-09-09T10:00:00.000Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord({
      ...categorized,
      category: {
        id: "5c5c4e21-00c8-8000-8000-000000000000",
        name: "Transfer",
      },
    });

    expect(record).toMatchObject({
      accountId: "26eece85-5c2c-41b0-9aa5-7ffd4d514f24",
      amount: "-11274.00",
      paymentType: "transfer",
    });
    expect(record.categoryId).toBeUndefined();
  });

  it("labels veggies and fruit records as Us", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 3945 has been used for EGP 517.50 on 05/06/2026 at MALL AL BARAKA. Your available limit is EGP 26145.43",
      receivedAt: "2026-06-05T20:30:46.817Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(categorized.category?.name).toBe("Veggies, fruits");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Us"]);
    expect(record).toMatchObject({
      categoryId: "7369e8f9-145b-484c-a88c-4d355dee8ac2",
      labelIds: ["798ed2c6-d314-40de-973b-3117eea7176c"],
    });
  });

  it("labels grocery records as Us", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 3945 has been used for EGP 500.49 on 24/11/2024 at METRO MARKET. Your available limit is EGP 26145.43",
      receivedAt: "2024-11-24T20:30:46.817Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(categorized.category?.name).toBe("General groceries");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Us"]);
    expect(record).toMatchObject({
      categoryId: "93d89f6a-d10e-4dff-8f1d-3f95cd3243a1",
      labelIds: ["798ed2c6-d314-40de-973b-3117eea7176c"],
    });
  });

  it("skips HSBC PIN authorization prompts", () => {
    expect(() =>
      parseSms({
        sender: "HSBC",
        message:
          "Use PIN 123456 to pay EGP 82.00 at Uber with HSBC card ending 6538. Call the number on the card's back if you didn't do this transaction. T&C apply",
        receivedAt: "2026-06-05T20:30:46.817Z",
      }),
    ).toThrow(/PIN\/3DS authorization prompts/);
  });

  it("routes confirmed HSBC USD purchases to the USD account", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "From HSBC: 22OCT24 EXPRESSVPN.COM Purchase from 3945-****-**** USD 12.95- Your available balance is USD 100.00",
      receivedAt: "2026-06-05T20:30:46.817Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);

    expect(parsed).toMatchObject({
      amount: 12.95,
      currency: "USD",
      cardLast4: "3945",
      merchant: "EXPRESSVPN.COM",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "hsbc-usd-card-purchase",
    });
    expect(routed.account.name).toBe("HSBC USD");
    expect(categorized.category?.name).toBe("Internet");
  });

  it("routes HSBC HKD purchases on card 3945 to the cash-back card account", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 3945 has been used for HKD 41.00 on 13/06/2026 at Nintendo CC1647369615. Your available limit is EGP 27424.86",
      receivedAt: "2026-06-13T12:36:59.031Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const record = buildWalletRecord(categorizeTransaction(sms, routed));

    expect(parsed).toMatchObject({
      amount: 41,
      currency: "HKD",
      cardLast4: "3945",
      merchant: "Nintendo CC1647369615",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "hsbc-egp-credit-card-purchase",
    });
    expect(routed.account.name).toBe("HSBC Cash back");
    expect(record).toMatchObject({
      accountId: "d6739a81-4187-43a9-bf30-4160c26d0de4",
      amount: "-41.00",
      counterParty: "Nintendo CC1647369615",
    });
  });

  it("creates HSBC cashback credits as income in the card account", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message: "Cashback of EGP 42.50 credited to your card ending with *** 3945",
      receivedAt: "2026-06-13T12:36:59.031Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(parsed).toMatchObject({
      amount: 42.5,
      currency: "EGP",
      cardLast4: "3945",
      merchant: "HSBC Cashback",
      direction: "income",
      paymentType: "credit_card",
      parseRuleId: "hsbc-cashback-credit",
    });
    expect(routed.account.name).toBe("HSBC Cash back");
    expect(categorized.category?.name).toBe("Credit cash back");
    expect(record).toMatchObject({
      accountId: "d6739a81-4187-43a9-bf30-4160c26d0de4",
      amount: "42.50",
      counterParty: "HSBC Cashback",
      categoryId: "39fcfd35-2692-41d0-9c71-c69d25152535",
    });
  });

  it("defaults matched records without explicit labels to Mi", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 6538 has been used for EGP 570.00 on 05/06/2026 at PAYMOB-*Jan fathi. Your available limit is EGP 65422.44",
      receivedAt: "2026-06-05T20:16:34.324Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(categorized.category?.name).toBeUndefined();
    expect(categorized.labels.map((label) => label.name)).toEqual(["Mi"]);
    expect(record.labelIds).toEqual(["7d38000a-a023-401a-b306-4614cdcc0970"]);
  });

  it("skips OTP/security messages", () => {
    expect(() =>
      parseSms({
        sender: "BanK-AlAhly",
        message: "NBE OTP:123456.\nللبطاقة المنتهية برقم:(4444)",
        receivedAt: "2026-06-04T10:49:37.520Z",
      }),
    ).toThrow(/Security and login messages/);
  });

  it("skips reminders and failed attempts", () => {
    expect(() =>
      parseSms({
        sender: "BanK-AlAhly",
        message: "رجاء سداد 100 جم كحد ادني قبل10/06 لبطاقة1234 من رصيد1000 جم",
        receivedAt: "2026-06-04T10:49:37.520Z",
      }),
    ).toThrow(/Credit-card payment reminders/);

    expect(() =>
      parseSms({
        sender: "HSBC",
        message:
          "From HSBC: Transaction of EGP 42 from Example Merchant using HSBC card ending with *** 6538 was declined. Please call HSBC Contact Center for more details.",
        receivedAt: "2026-06-04T10:49:37.520Z",
      }),
    ).toThrow(/Declined card attempts/);
  });
});

describe("Worker webhook", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("posts parsed SMS records to Wallet", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ records: [{ id: "wallet-record-id" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://worker.test/sms-webhook", {
        method: "POST",
        body: webhookPayload(hsbcSecondCupSms),
      }),
      {
        WALLET_API_BASE: "https://wallet.test",
        WALLET_API_TOKEN: "token",
      } satisfies Env,
    );

    expect(response.status).toBe(200);
    const body = await response.json<Record<string, unknown>>();
    expect(body.status).toBe("posted");
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      "https://wallet.test/v1/api/records",
    );

    const firstCall = fetchMock.mock.calls[0];
    expect(firstCall).toBeDefined();
    const walletRequestInit = firstCall![1] as RequestInit;
    const walletRequest = JSON.parse(
      String(walletRequestInit.body),
    ) as Array<Record<string, unknown>>;
    expect(walletRequest[0]).toMatchObject({
      accountId: "5e4c5563-eac7-462a-92fd-716af1ff5b55",
      amount: "-120.00",
      categoryId: "ce84b78a-a670-411d-90cf-e06f8b29dc0b",
    });
  });

  it("allows unsigned local webhooks when signature verification is disabled", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ records: [{ id: "wallet-record-id" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(
      new Request("https://worker.test/sms-webhook", {
        method: "POST",
        body: webhookPayload(hsbcSecondCupSms),
      }),
      {
        WALLET_API_BASE: "https://wallet.test",
        WALLET_API_TOKEN: "token",
        SMS_GATE_SIGNING_KEY: "local-secret",
        REQUIRE_SMS_GATE_SIGNATURE: "false",
      } satisfies Env,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not post the same SMS twice when delivery IDs differ", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ records: [{ id: "wallet-record-id" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { kv } = createMemoryKv();
    const env = {
      WALLET_API_BASE: "https://wallet.test",
      WALLET_API_TOKEN: "token",
      IDEMPOTENCY: kv,
    } satisfies Env;

    const firstResponse = await handleRequest(
      new Request("https://worker.test/sms-webhook", {
        method: "POST",
        body: webhookPayload({
          ...hsbcSecondCupSms,
          messageId: "android-inbox-id-1",
        }),
      }),
      env,
    );
    const secondResponse = await handleRequest(
      new Request("https://worker.test/sms-webhook", {
        method: "POST",
        body: webhookPayload({
          ...hsbcSecondCupSms,
          messageId: "sms-gate-id-2",
        }),
      }),
      env,
    );

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);
    await expect(firstResponse.json()).resolves.toMatchObject({
      status: "posted",
    });
    await expect(secondResponse.json()).resolves.toMatchObject({
      status: "duplicate",
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("keeps posted idempotency markers for one month by default", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ records: [{ id: "wallet-record-id" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const { kv, put } = createMemoryKv();

    await handleRequest(
      new Request("https://worker.test/sms-webhook", {
        method: "POST",
        body: webhookPayload(hsbcSecondCupSms),
      }),
      {
        WALLET_API_BASE: "https://wallet.test",
        WALLET_API_TOKEN: "token",
        IDEMPOTENCY: kv,
      } satisfies Env,
    );

    expect(put).toHaveBeenCalledTimes(2);
    expect(put.mock.calls[0]?.[2]).toMatchObject({ expirationTtl: 600 });
    expect(put.mock.calls[1]?.[2]).toMatchObject({ expirationTtl: 2592000 });
  });
});
