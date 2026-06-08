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
    "Your Credit Card ending with *** 7777 has been used for EGP 12.34 on 05/06/2026 at EXAMPLE COFFEE. Your available limit is EGP 9999.00",
  receivedAt: "2026-06-05T10:47:59.496Z",
};

const nbeCreditSms: SmsMessage = {
  sender: "BanK-AlAhly",
  message:
    "تم خصم 14 جم من بطاقة الائتمان رقم 1111 عند DEMO CAFE يوم 04-06 الساعة 10:49 المتاح 9999 جم للمزيد اتصل ب 19623.",
  receivedAt: "2026-06-04T10:49:37.520Z",
};

function webhookPayload(sms: SmsMessage): string {
  return JSON.stringify({
    event: "sms:received",
    payload: {
      sender: sms.sender,
      message: sms.message,
      receivedAt: sms.receivedAt,
    },
  });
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
      amount: 12.34,
      currency: "EGP",
      cardLast4: "7777",
      merchant: "EXAMPLE COFFEE",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "hsbc-egp-credit-card-purchase",
    });
    expect(routed.account.name).toBe("Example Primary Credit Card");
    expect(categorized.category?.name).toBe("Coffee");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Personal"]);
    expect(record).toMatchObject({
      accountId: "00000000-0000-4000-8000-000000000104",
      amount: "-12.34",
      paymentType: "credit_card",
      categoryId: "00000000-0000-4000-8000-000000000205",
      labelIds: ["00000000-0000-4000-8000-000000000301"],
      counterParty: "EXAMPLE COFFEE",
    });
  });

  it("routes BanK-AlAhly credit-card purchases to the example credit account", () => {
    const parsed = parseSms(nbeCreditSms);
    const routed = routeAccount(nbeCreditSms, parsed);
    const categorized = categorizeTransaction(nbeCreditSms, routed);

    expect(parsed).toMatchObject({
      amount: 14,
      currency: "EGP",
      cardLast4: "1111",
      merchant: "DEMO CAFE",
      direction: "expense",
      paymentType: "credit_card",
      parseRuleId: "nbe-credit-card-purchase",
    });
    expect(routed.account.name).toBe("Example Credit Card");
    expect(categorized.category?.name).toBe("Coffee");
  });

  it("parses HSBC outward account transfers", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your HSBC Account ********6666 was debited with IPN outward transfer for EGP 24.50 on 06-06-2026 22:29 to EXAMPLE RECIPIENT with reference abc12345. For further details, please contact HSBC call centre",
      receivedAt: "2026-06-06T19:32:45.249Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const record = buildWalletRecord(categorizeTransaction(sms, routed));

    expect(parsed).toMatchObject({
      amount: 24.5,
      currency: "EGP",
      cardLast4: "6666",
      counterParty: "EXAMPLE RECIPIENT",
      direction: "expense",
      paymentType: "transfer",
      parseRuleId: "hsbc-account-outward-transfer",
    });
    expect(routed.account.name).toBe("Example Checking");
    expect(record).toMatchObject({
      accountId: "00000000-0000-4000-8000-000000000102",
      amount: "-24.50",
      paymentType: "transfer",
      labelIds: ["00000000-0000-4000-8000-000000000301"],
    });
    expect(record.note?.length).toBeLessThanOrEqual(255);
    expect(record.note).not.toContain("SMS HSBC");
    expect(record.note).not.toContain("card 6666");
    expect(record.note).not.toContain("category");
  });

  it("labels veggies and fruit records as Shared", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 5555 has been used for EGP 51.75 on 05/06/2026 at EXAMPLE PRODUCE. Your available limit is EGP 9999.00",
      receivedAt: "2026-06-05T20:30:46.817Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(categorized.category?.name).toBe("Veggies and fruits");
    expect(categorized.labels.map((label) => label.name)).toEqual(["Shared"]);
    expect(record).toMatchObject({
      categoryId: "00000000-0000-4000-8000-000000000214",
      labelIds: ["00000000-0000-4000-8000-000000000302"],
    });
  });

  it("defaults matched records without explicit labels to Personal", () => {
    const sms: SmsMessage = {
      sender: "HSBC",
      message:
        "Your Credit Card ending with *** 7777 has been used for EGP 57.00 on 05/06/2026 at UNMAPPED MERCHANT. Your available limit is EGP 9999.00",
      receivedAt: "2026-06-05T20:16:34.324Z",
    };

    const parsed = parseSms(sms);
    const routed = routeAccount(sms, parsed);
    const categorized = categorizeTransaction(sms, routed);
    const record = buildWalletRecord(categorized);

    expect(categorized.category?.name).toBeUndefined();
    expect(categorized.labels.map((label) => label.name)).toEqual(["Personal"]);
    expect(record.labelIds).toEqual([
      "00000000-0000-4000-8000-000000000301",
    ]);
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
      accountId: "00000000-0000-4000-8000-000000000104",
      amount: "-12.34",
      categoryId: "00000000-0000-4000-8000-000000000205",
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
});
