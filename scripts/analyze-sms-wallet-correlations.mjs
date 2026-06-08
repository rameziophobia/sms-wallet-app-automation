import { mkdir, readFile, readdir, writeFile } from "fs/promises";
import path from "path";
import process from "process";

const SMS_BACKUP_PATH =
  process.env.SMS_BACKUP_PATH ||
  path.join(process.cwd(), "data", "temp", "sms-20260607161751.xml");
const RECORDS_DIR =
  process.env.WALLET_RECORDS_DIR ||
  path.join(process.cwd(), "data", "temp", "wallet-records");
const OUTPUT_PATH =
  process.env.CORRELATION_REPORT_PATH ||
  path.join(process.cwd(), "data", "temp", "analysis", "sms-wallet-correlation-report.json");
const RULES_PATH = path.join(process.cwd(), "config", "sms-rules.json");
const START_DATE = process.env.SMS_CORRELATION_START_DATE || "2022-06-08";
const SAME_DAY_WINDOW_MS = 24 * 60 * 60 * 1000;

const MONTHS = {
  JAN: 0,
  FEB: 1,
  MAR: 2,
  APR: 3,
  MAY: 4,
  JUN: 5,
  JUL: 6,
  AUG: 7,
  SEP: 8,
  OCT: 9,
  NOV: 10,
  DEC: 11,
};

function decodeXmlAttribute(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function readXmlAttributes(line) {
  const attributes = {};

  for (const match of line.matchAll(/\s([a-zA-Z_]+)="([^"]*)"/g)) {
    attributes[match[1]] = decodeXmlAttribute(match[2]);
  }

  return attributes;
}

function normalize(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function upper(value) {
  return normalize(value).toUpperCase();
}

function sortByPriority(items) {
  return [...items].sort((a, b) => a.priority - b.priority);
}

function matchesRule(match, sms, transaction = {}) {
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
    (!transaction.cardLast4 || !match.cardLast4In.includes(transaction.cardLast4))
  ) {
    return false;
  }
  if (
    match.currencyCodes &&
    (!transaction.currency || !match.currencyCodes.includes(transaction.currency))
  ) {
    return false;
  }
  if (
    match.directionIn &&
    (!transaction.direction || !match.directionIn.includes(transaction.direction))
  ) {
    return false;
  }

  const merchant = upper(transaction.merchant);
  if (
    match.merchantContains &&
    (!merchant ||
      !match.merchantContains.some((value) => merchant.includes(upper(value))))
  ) {
    return false;
  }
  if (
    match.merchantRegex &&
    (!transaction.merchant ||
      !new RegExp(match.merchantRegex, "iu").test(transaction.merchant))
  ) {
    return false;
  }

  return true;
}

function deriveRecordDate(groups, receivedAt) {
  const receivedDate = new Date(receivedAt);

  if (groups.dateToken) {
    const match = groups.dateToken.match(/^(\d{2})([A-Z]{3})(\d{2})$/i);
    const month = match?.[2] ? MONTHS[match[2].toUpperCase()] : undefined;

    if (match?.[1] && match[3] && month !== undefined) {
      return new Date(
        Date.UTC(
          2000 + Number(match[3]),
          month,
          Number(match[1]),
          receivedDate.getUTCHours(),
          receivedDate.getUTCMinutes(),
          receivedDate.getUTCSeconds(),
        ),
      ).toISOString();
    }
  }

  if (groups.day && groups.month) {
    const year = groups.year ? Number(groups.year) : receivedDate.getUTCFullYear();

    return new Date(
      Date.UTC(
        year,
        Number(groups.month) - 1,
        Number(groups.day),
        receivedDate.getUTCHours(),
        receivedDate.getUTCMinutes(),
        receivedDate.getUTCSeconds(),
      ),
    ).toISOString();
  }

  return receivedAt;
}

function parseSms(rules, sms) {
  for (const ignoreRule of sortByPriority(rules.ignoreRules)) {
    if (ignoreRule.enabled && matchesRule(ignoreRule.match, sms)) {
      return { ignored: ignoreRule.id };
    }
  }

  const body = normalize(sms.message);

  for (const rule of sortByPriority(rules.parseRules)) {
    if (!rule.enabled || !matchesRule(rule.match, sms)) continue;

    const regex = new RegExp(rule.extract.regex, rule.extract.flags);
    const match = body.match(regex);
    if (!match?.groups) continue;

    const read = (groupName) =>
      groupName && match.groups[groupName] ? match.groups[groupName].trim() : undefined;
    const amount = Number(
      (read(rule.extract.groups.amount) || "").replace(/,/g, ""),
    );
    const currency =
      read(rule.extract.groups.currency) || rule.extract.defaults?.currency;

    if (!Number.isFinite(amount) || amount <= 0 || !currency) continue;

    const transaction = {
      sender: sms.sender,
      rawMessage: sms.message,
      amount,
      currency,
      direction: rule.transaction.direction,
      paymentType: rule.transaction.paymentType,
      recordState: rule.transaction.recordState || "cleared",
      recordDate: deriveRecordDate(
        {
          day: read(rule.extract.groups.day),
          month: read(rule.extract.groups.month),
          year: read(rule.extract.groups.year),
          dateToken: read(rule.extract.groups.dateToken),
        },
        sms.receivedAt,
      ),
      parseRuleId: rule.id,
    };

    const cardLast4 = read(rule.extract.groups.cardLast4);
    const merchant =
      read(rule.extract.groups.merchant) || rule.extract.defaults?.merchant;
    const counterParty = read(rule.extract.groups.counterParty);

    if (cardLast4) transaction.cardLast4 = cardLast4;
    if (merchant) transaction.merchant = merchant;
    if (counterParty) transaction.counterParty = counterParty;

    return { transaction };
  }

  return { unsupported: true };
}

function findAccountRoute(rules, sms, transaction) {
  return sortByPriority(rules.accountRoutes).find(
    (route) => route.enabled && matchesRule(route.match, sms, transaction),
  );
}

function findCategorizationRule(rules, sms, transaction) {
  return sortByPriority(rules.categorizationRules).find(
    (rule) => rule.enabled && matchesRule(rule.match, sms, transaction),
  );
}

function signedAmount(transaction) {
  return transaction.direction === "expense"
    ? -Math.abs(transaction.amount)
    : Math.abs(transaction.amount);
}

function recordAmount(record) {
  return typeof record.amount === "object"
    ? Number(record.amount.value)
    : Number(record.amount);
}

function recordCurrency(record) {
  return typeof record.amount === "object" ? record.amount.currencyCode : undefined;
}

function dateKey(value) {
  return new Date(value).toISOString().slice(0, 10);
}

function samplePattern(sms) {
  return normalize(sms.message).replace(/[0-9][0-9,.]*/g, "#").slice(0, 180);
}

function normalizedCurrency(value) {
  if (!value) return undefined;
  if (value === "جم") return "EGP";
  return value.toUpperCase();
}

function directionFromMessage(message) {
  const body = upper(message);

  if (
    body.includes("CREDITED") ||
    body.includes("CASH DEPOSIT") ||
    body.includes("DEPOSIT INTEREST") ||
    body.includes("TRANSFER TO") ||
    body.includes("تم رد") ||
    body.includes("تحويل لحظي لحسابكم")
  ) {
    return "income";
  }

  if (
    body.includes("DEBITED") ||
    body.includes("WITHDRAWAL") ||
    body.includes("PURCHASE FROM") ||
    body.includes("TRANSFER FROM") ||
    body.includes("INTERNET BANKING TRANSFER FROM") ||
    body.includes("تم خصم")
  ) {
    return "expense";
  }

  return undefined;
}

function recordDateFromUnsupportedSms(sms) {
  const body = normalize(sms.message);
  const dateToken = body.match(/\b(?<dateToken>\d{2}[A-Z]{3}\d{2})\b/i)?.groups
    ?.dateToken;
  const dayMonthYear = body.match(
    /(?:on|يوم)\s+(?<day>\d{1,2})[-/](?<month>\d{1,2})(?:[-/](?<year>\d{2,4}))?/iu,
  )?.groups;

  return deriveRecordDate(
    {
      dateToken,
      day: dayMonthYear?.day,
      month: dayMonthYear?.month,
      year:
        dayMonthYear?.year?.length === 2
          ? String(2000 + Number(dayMonthYear.year))
          : dayMonthYear?.year,
    },
    sms.receivedAt,
  );
}

function extractUnsupportedAmountCandidates(sms) {
  const body = normalize(sms.message);
  const direction = directionFromMessage(body);

  if (!direction) return [];

  const candidates = new Map();
  const addCandidate = (amountText, currencyText) => {
    const amount = Number(String(amountText).replace(/,/g, ""));
    const currency = normalizedCurrency(currencyText);

    if (!Number.isFinite(amount) || amount <= 0 || !currency) return;
    candidates.set(`${currency}:${amount}`, { amount, currency, direction });
  };

  for (const match of body.matchAll(
    /\b(?<currency>EGP|USD|EUR|AED|CAD)\s*(?<amount>\d[\d,]*(?:\.\d+)?)/giu,
  )) {
    addCandidate(match.groups.amount, match.groups.currency);
  }

  for (const match of body.matchAll(
    /(?<amount>\d[\d,]*(?:\.\d+)?)\s*(?<currency>EGP|USD|EUR|AED|CAD|جم)\b/giu,
  )) {
    addCandidate(match.groups.amount, match.groups.currency);
  }

  const recordDate = recordDateFromUnsupportedSms(sms);
  return [...candidates.values()].map((candidate) => ({
    ...candidate,
    recordDate,
  }));
}

function readSmsBackup(xml, startDate) {
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const messages = [];

  for (const line of xml.split(/\r?\n/)) {
    if (!line.includes("<sms ")) continue;

    const attributes = readXmlAttributes(line);
    if (!["HSBC", "BanK-AlAhly"].includes(attributes.address)) continue;

    const receivedMs = Number(attributes.date);
    if (!Number.isFinite(receivedMs) || receivedMs < startMs) continue;

    messages.push({
      sender: attributes.address,
      message: attributes.body || "",
      receivedAt: new Date(receivedMs).toISOString(),
      readableDate: attributes.readable_date,
    });
  }

  return messages;
}

async function readWalletRecords(recordsDir) {
  const records = [];

  for (const fileName of await readdir(recordsDir)) {
    if (!fileName.endsWith(".json") || fileName === "sync-manifest.json") continue;

    const snapshot = JSON.parse(
      await readFile(path.join(recordsDir, fileName), "utf8"),
    );

    for (const record of snapshot.records || []) {
      records.push({
        ...record,
        accountName: snapshot.account?.name,
      });
    }
  }

  return records;
}

function findWalletRecordMatch({ recordsByAccount, route, transaction }) {
  const targetAmount = signedAmount(transaction);
  const targetDay = dateKey(transaction.recordDate);
  const targetTime = Date.parse(transaction.recordDate);
  const accountRecords = recordsByAccount.get(route.account.id) || [];
  const exactDayMatches = accountRecords
    .filter((record) => {
      const amount = recordAmount(record);
      const currency = recordCurrency(record);

      return (
        dateKey(record.recordDate) === targetDay &&
        Math.abs(amount - targetAmount) < 0.01 &&
        (!currency || currency === transaction.currency)
      );
    })
    .map((record) => ({
      record,
      timestampDistanceMs: Math.abs(Date.parse(record.recordDate) - targetTime),
    }))
    .sort((a, b) => a.timestampDistanceMs - b.timestampDistanceMs);

  if (exactDayMatches[0]) {
    return {
      record: exactDayMatches[0].record,
      strategy: "same-day-amount",
      sameDayCandidateCount: exactDayMatches.length,
      timestampDistanceMs: exactDayMatches[0].timestampDistanceMs,
    };
  }

  const fallbackMatches = accountRecords
    .filter((record) => {
      const amount = recordAmount(record);
      const currency = recordCurrency(record);

      return (
        Math.abs(amount - targetAmount) < 0.01 &&
        (!currency || currency === transaction.currency)
      );
    })
    .map((record) => ({
      record,
      timestampDistanceMs: Math.abs(Date.parse(record.recordDate) - targetTime),
    }))
    .filter(({ timestampDistanceMs }) => timestampDistanceMs <= SAME_DAY_WINDOW_MS)
    .sort((a, b) => a.timestampDistanceMs - b.timestampDistanceMs);

  if (fallbackMatches[0]) {
    return {
      record: fallbackMatches[0].record,
      strategy: "nearby-amount",
      sameDayCandidateCount: 0,
      timestampDistanceMs: fallbackMatches[0].timestampDistanceMs,
    };
  }

  return undefined;
}

function findWalletRecordMatchesAcrossAccounts({ walletRecords, transaction }) {
  const targetAmount = signedAmount(transaction);
  const targetDay = dateKey(transaction.recordDate);

  return walletRecords.filter((record) => {
    const amount = recordAmount(record);
    const currency = recordCurrency(record);

    return (
      dateKey(record.recordDate) === targetDay &&
      Math.abs(amount - targetAmount) < 0.01 &&
      (!currency || currency === transaction.currency)
    );
  });
}

async function main() {
  const rules = JSON.parse(await readFile(RULES_PATH, "utf8"));
  const smsMessages = readSmsBackup(await readFile(SMS_BACKUP_PATH, "utf8"), START_DATE);
  const walletRecords = await readWalletRecords(RECORDS_DIR);
  const recordsByAccount = new Map();

  for (const record of walletRecords) {
    if (!recordsByAccount.has(record.accountId)) {
      recordsByAccount.set(record.accountId, []);
    }

    recordsByAccount.get(record.accountId).push(record);
  }

  const stats = {
    sms: smsMessages.length,
    ignored: 0,
    unsupported: 0,
    parsed: 0,
    routed: 0,
    routeMissing: 0,
    matched: 0,
    unmatched: 0,
    uncategorizedMatched: 0,
  };
  const ignoreStats = new Map();
  const parseStats = new Map();
  const categoryStats = new Map();
  const matchStrategies = new Map();
  const unsupported = [];
  const unsupportedAmountCandidates = new Map();
  const routeMissing = [];
  const routeMissingCandidates = new Map();
  const unmatched = [];
  const correlations = new Map();

  for (const sms of smsMessages) {
    const parsed = parseSms(rules, sms);

    if (parsed.ignored) {
      stats.ignored += 1;
      ignoreStats.set(parsed.ignored, (ignoreStats.get(parsed.ignored) || 0) + 1);
      continue;
    }

    if (parsed.unsupported) {
      stats.unsupported += 1;
      unsupported.push(sms);

      for (const transaction of extractUnsupportedAmountCandidates(sms)) {
        const matches = findWalletRecordMatchesAcrossAccounts({
          walletRecords,
          transaction,
        });

        if (!matches.length) continue;

        const key = `${sms.sender} | ${samplePattern(sms)}`;
        const group = unsupportedAmountCandidates.get(key) || {
          count: 0,
          matchedCandidates: 0,
          sender: sms.sender,
          pattern: samplePattern(sms),
          accounts: new Map(),
          categories: new Map(),
          examples: [],
        };

        group.count += 1;
        group.matchedCandidates += matches.length;

        for (const record of matches) {
          if (record.accountName) {
            group.accounts.set(
              record.accountName,
              (group.accounts.get(record.accountName) || 0) + 1,
            );
          }

          if (record.category?.name) {
            group.categories.set(
              record.category.name,
              (group.categories.get(record.category.name) || 0) + 1,
            );
          }
        }

        if (group.examples.length < 3) {
          group.examples.push({
            amount: transaction.amount,
            currency: transaction.currency,
            direction: transaction.direction,
            date: dateKey(transaction.recordDate),
            matches: matches.slice(0, 3).map((record) => ({
              account: record.accountName,
              amount: recordAmount(record),
              currency: recordCurrency(record),
              category: record.category?.name,
              counterParty: record.counterParty || null,
            })),
          });
        }

        unsupportedAmountCandidates.set(key, group);
      }

      continue;
    }

    const transaction = parsed.transaction;
    stats.parsed += 1;
    parseStats.set(
      transaction.parseRuleId,
      (parseStats.get(transaction.parseRuleId) || 0) + 1,
    );

    const route = findAccountRoute(rules, sms, transaction);
    if (!route) {
      stats.routeMissing += 1;
      routeMissing.push({ sms, transaction });

      const matches = findWalletRecordMatchesAcrossAccounts({
        walletRecords,
        transaction,
      });

      if (matches.length) {
        const key = [
          sms.sender,
          transaction.parseRuleId,
          transaction.cardLast4 || "",
          transaction.currency,
          upper(transaction.merchant || transaction.counterParty || ""),
        ].join(" | ");
        const group = routeMissingCandidates.get(key) || {
          count: 0,
          matchedCandidates: 0,
          sender: sms.sender,
          parseRuleId: transaction.parseRuleId,
          cardLast4: transaction.cardLast4,
          currency: transaction.currency,
          merchant: transaction.merchant,
          counterParty: transaction.counterParty,
          accounts: new Map(),
          categories: new Map(),
          examples: [],
        };

        group.count += 1;
        group.matchedCandidates += matches.length;

        for (const record of matches) {
          if (record.accountName) {
            group.accounts.set(
              record.accountName,
              (group.accounts.get(record.accountName) || 0) + 1,
            );
          }

          if (record.category?.name) {
            group.categories.set(
              record.category.name,
              (group.categories.get(record.category.name) || 0) + 1,
            );
          }
        }

        if (group.examples.length < 3) {
          group.examples.push({
            amount: transaction.amount,
            date: dateKey(transaction.recordDate),
            matches: matches.slice(0, 3).map((record) => ({
              account: record.accountName,
              amount: recordAmount(record),
              currency: recordCurrency(record),
              category: record.category?.name,
              counterParty: record.counterParty || null,
            })),
          });
        }

        routeMissingCandidates.set(key, group);
      }

      continue;
    }

    stats.routed += 1;

    const category = findCategorizationRule(rules, sms, transaction);
    if (category) {
      categoryStats.set(category.id, (categoryStats.get(category.id) || 0) + 1);
    }

    const match = findWalletRecordMatch({
      recordsByAccount,
      route,
      transaction,
    });

    if (!match) {
      stats.unmatched += 1;
      unmatched.push({ sms, transaction, route });
      continue;
    }

    stats.matched += 1;
    matchStrategies.set(
      match.strategy,
      (matchStrategies.get(match.strategy) || 0) + 1,
    );

    if (!category && match.record.category?.name) {
      stats.uncategorizedMatched += 1;

      const key = upper(
        transaction.merchant ||
          transaction.counterParty ||
          match.record.counterParty ||
          "(none)",
      );
      const correlation = correlations.get(key) || {
        merchant: key,
        count: 0,
        categories: new Map(),
        labels: new Map(),
        accounts: new Map(),
        examples: [],
      };

      correlation.count += 1;
      correlation.categories.set(
        match.record.category.name,
        (correlation.categories.get(match.record.category.name) || 0) + 1,
      );
      correlation.accounts.set(
        route.account.name,
        (correlation.accounts.get(route.account.name) || 0) + 1,
      );

      for (const label of match.record.labels || []) {
        correlation.labels.set(
          label.name,
          (correlation.labels.get(label.name) || 0) + 1,
        );
      }

      if (correlation.examples.length < 3) {
        correlation.examples.push({
          sender: sms.sender,
          amount: transaction.amount,
          account: route.account.name,
          recordCategory: match.record.category.name,
          counterParty: match.record.counterParty || null,
          date: dateKey(transaction.recordDate),
          matchStrategy: match.strategy,
          sameDayCandidateCount: match.sameDayCandidateCount,
        });
      }

      correlations.set(key, correlation);
    }
  }

  const unsupportedGroups = new Map();
  for (const sms of unsupported) {
    const key = `${sms.sender} | ${samplePattern(sms)}`;
    const group = unsupportedGroups.get(key) || {
      count: 0,
      sender: sms.sender,
      pattern: samplePattern(sms),
    };

    group.count += 1;
    unsupportedGroups.set(key, group);
  }

  const report = {
    generatedAt: new Date().toISOString(),
    inputs: {
      smsBackupPath: path.relative(process.cwd(), SMS_BACKUP_PATH),
      recordsDir: path.relative(process.cwd(), RECORDS_DIR),
      rulesPath: path.relative(process.cwd(), RULES_PATH),
      startDate: START_DATE,
    },
    matchingPolicy: {
      primary: "same account, same currency, same signed amount, same UTC calendar day",
      tieBreaker: "smallest timestamp distance within same-day candidates",
      fallback:
        "same account, same currency, same signed amount within 24 hours when UTC day differs",
    },
    stats,
    ignoreStats: Object.fromEntries([...ignoreStats.entries()].sort()),
    parseStats: Object.fromEntries([...parseStats.entries()].sort()),
    categoryStats: Object.fromEntries([...categoryStats.entries()].sort()),
    matchStrategies: Object.fromEntries([...matchStrategies.entries()].sort()),
    unsupportedTop: [...unsupportedGroups.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 60),
    unsupportedAmountCandidates: [...unsupportedAmountCandidates.values()]
      .map((value) => ({
        count: value.count,
        matchedCandidates: value.matchedCandidates,
        sender: value.sender,
        pattern: value.pattern,
        accounts: [...value.accounts.entries()].sort((a, b) => b[1] - a[1]),
        categories: [...value.categories.entries()].sort((a, b) => b[1] - a[1]),
        examples: value.examples,
      }))
      .sort((a, b) => b.matchedCandidates - a.matchedCandidates)
      .slice(0, 80),
    routeMissing: routeMissing.slice(0, 60).map(({ sms, transaction }) => ({
      sender: sms.sender,
      parseRuleId: transaction.parseRuleId,
      cardLast4: transaction.cardLast4,
      currency: transaction.currency,
      merchant: transaction.merchant,
      counterParty: transaction.counterParty,
      date: dateKey(transaction.recordDate),
    })),
    routeMissingCandidates: [...routeMissingCandidates.values()]
      .map((value) => ({
        count: value.count,
        matchedCandidates: value.matchedCandidates,
        sender: value.sender,
        parseRuleId: value.parseRuleId,
        cardLast4: value.cardLast4,
        currency: value.currency,
        merchant: value.merchant,
        counterParty: value.counterParty,
        accounts: [...value.accounts.entries()].sort((a, b) => b[1] - a[1]),
        categories: [...value.categories.entries()].sort((a, b) => b[1] - a[1]),
        examples: value.examples,
      }))
      .sort((a, b) => b.matchedCandidates - a.matchedCandidates)
      .slice(0, 80),
    unmatchedSample: unmatched.slice(0, 60).map(({ sms, transaction, route }) => ({
      sender: sms.sender,
      parseRuleId: transaction.parseRuleId,
      route: route.id,
      amount: transaction.amount,
      currency: transaction.currency,
      merchant: transaction.merchant,
      counterParty: transaction.counterParty,
      date: dateKey(transaction.recordDate),
    })),
    remainingCorrelations: [...correlations.values()]
      .map((value) => ({
        merchant: value.merchant,
        count: value.count,
        categories: [...value.categories.entries()].sort((a, b) => b[1] - a[1]),
        labels: [...value.labels.entries()].sort((a, b) => b[1] - a[1]),
        accounts: [...value.accounts.entries()].sort((a, b) => b[1] - a[1]),
        examples: value.examples,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 120),
  };

  await mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(
    JSON.stringify(
      {
        outputPath: path.relative(process.cwd(), OUTPUT_PATH),
        stats: report.stats,
        matchStrategies: report.matchStrategies,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
