import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import process from "process";

const DEFAULT_API_BASE = "https://rest.budgetbakers.com/wallet";
const RECORDS_ENDPOINT = "/v1/api/records";
const DEFAULT_START_DATE = "2024-12-07";
const PAGE_LIMIT = 200;
const OUTPUT_DIR = path.join(process.cwd(), "data", "temp", "wallet-records");
const ACCOUNTS_FILE = path.join(process.cwd(), "data", "wallet", "accounts.json");

const SELECTED_ACCOUNTS = [
  {
    name: "Credit",
    id: "00000000-0000-4000-8000-900000000001",
    fileName: "credit.json",
  },
  {
    name: "HSBC",
    id: "00000000-0000-4000-8000-900000000002",
    fileName: "hsbc.json",
  },
  {
    name: "HSBC Cash back",
    id: "00000000-0000-4000-8000-900000000003",
    fileName: "hsbc-cash-back.json",
  },
  {
    name: "HSBC credit",
    id: "00000000-0000-4000-8000-900000000004",
    fileName: "hsbc-credit.json",
  },
  {
    name: "HSBC USD",
    id: "00000000-0000-4000-8000-900000000005",
    fileName: "hsbc-usd.json",
  },
  {
    name: "Savings",
    id: "00000000-0000-4000-8000-900000000006",
    fileName: "savings.json",
  },
];

function parseEnvFile(content) {
  const values = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const equalsIndex = line.indexOf("=");
    if (equalsIndex === -1) continue;

    const key = line.slice(0, equalsIndex).trim();
    let value = line.slice(equalsIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

async function loadEnv() {
  let fileEnv = {};

  try {
    fileEnv = parseEnvFile(await readFile(path.join(process.cwd(), ".env"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  return {
    ...fileEnv,
    ...process.env,
  };
}

async function validateSelectedAccounts() {
  const snapshot = JSON.parse(await readFile(ACCOUNTS_FILE, "utf8"));
  const accountsById = new Map(
    (snapshot.items || []).map((account) => [account.id, account]),
  );

  for (const selected of SELECTED_ACCOUNTS) {
    const account = accountsById.get(selected.id);

    if (!account) {
      throw new Error(
        `Selected account "${selected.name}" was not found in data/wallet/accounts.json.`,
      );
    }

    if (account.name !== selected.name) {
      throw new Error(
        `Selected account ID ${selected.id} is named "${account.name}", expected "${selected.name}".`,
      );
    }
  }
}

function getHeaders(response) {
  return {
    xLastDataChangeAt: response.headers.get("x-last-data-change-at"),
    xLastDataChangeRev: response.headers.get("x-last-data-change-rev"),
    xSyncInProgress: response.headers.get("x-sync-in-progress"),
    xRateLimitLimit: response.headers.get("x-ratelimit-limit"),
    xRateLimitRemaining: response.headers.get("x-ratelimit-remaining"),
  };
}

function buildUrl(baseUrl, endpoint, params = {}) {
  const url = new URL(`${baseUrl.replace(/\/$/, "")}${endpoint}`);

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, String(value));
    }
  }

  return url;
}

async function parseResponseBody(response) {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { rawBody: text };
  }
}

function formatApiError(endpoint, response, body) {
  const detail =
    body && typeof body === "object"
      ? body.message || body.error || JSON.stringify(body)
      : String(body || "");

  return `${endpoint} failed with HTTP ${response.status}${detail ? `: ${detail}` : ""}`;
}

async function fetchJson({ baseUrl, token, endpoint, params }) {
  const response = await fetch(buildUrl(baseUrl, endpoint, params), {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
  });

  const body = await parseResponseBody(response);
  const headers = getHeaders(response);

  if (response.status === 409 && body?.error === "init_sync_in_progress") {
    throw new Error(
      `Wallet initial sync is still in progress. Retry later${
        body.retry_after_minutes ? ` in about ${body.retry_after_minutes} minutes` : ""
      }.`,
    );
  }

  if (!response.ok) {
    throw new Error(formatApiError(endpoint, response, body));
  }

  return { body, headers };
}

function mergeHeaders(headersList) {
  return headersList.reduce(
    (merged, headers) => ({
      xLastDataChangeAt: headers.xLastDataChangeAt ?? merged.xLastDataChangeAt,
      xLastDataChangeRev: headers.xLastDataChangeRev ?? merged.xLastDataChangeRev,
      xSyncInProgress: headers.xSyncInProgress ?? merged.xSyncInProgress,
      xRateLimitLimit: headers.xRateLimitLimit ?? merged.xRateLimitLimit,
      xRateLimitRemaining:
        headers.xRateLimitRemaining ?? merged.xRateLimitRemaining,
    }),
    {
      xLastDataChangeAt: null,
      xLastDataChangeRev: null,
      xSyncInProgress: null,
      xRateLimitLimit: null,
      xRateLimitRemaining: null,
    },
  );
}

async function syncAccountRecords({ baseUrl, token, syncedAt, account, startDate }) {
  const records = [];
  const offsets = [];
  const headersList = [];
  let offset = 0;
  let requests = 0;

  while (offset !== undefined && offset !== null) {
    offsets.push(offset);

    const query = {
      accountId: account.id,
      recordDate: `gte.${startDate}`,
      limit: PAGE_LIMIT,
      offset,
      sortBy: "-recordDate",
    };

    const { body, headers } = await fetchJson({
      baseUrl,
      token,
      endpoint: RECORDS_ENDPOINT,
      params: query,
    });

    if (!Array.isArray(body?.records)) {
      throw new Error(
        `${RECORDS_ENDPOINT} response did not include expected array property "records".`,
      );
    }

    requests += 1;
    headersList.push(headers);
    records.push(...body.records);
    offset = body.nextOffset;
  }

  const headers = mergeHeaders(headersList);
  const query = {
    accountId: account.id,
    recordDate: `gte.${startDate}`,
    limit: PAGE_LIMIT,
    sortBy: "-recordDate",
  };

  return {
    output: {
      syncedAt,
      endpoint: RECORDS_ENDPOINT,
      account: {
        name: account.name,
        id: account.id,
      },
      query,
      count: records.length,
      records,
      headers,
    },
    manifestEntry: {
      account: {
        name: account.name,
        id: account.id,
      },
      endpoint: RECORDS_ENDPOINT,
      status: "success",
      count: records.length,
      requests,
      offsets,
      limit: PAGE_LIMIT,
      query,
      headers,
    },
  };
}

async function writeJson(fileName, data) {
  await writeFile(
    path.join(OUTPUT_DIR, fileName),
    `${JSON.stringify(data, null, 2)}\n`,
    "utf8",
  );
}

async function main() {
  const env = await loadEnv();
  const token = env.WALLET_TOKEN || env.WALLET_API_TOKEN;
  const baseUrl = env.WALLET_API_BASE || DEFAULT_API_BASE;
  const startDate = env.WALLET_RECORDS_START_DATE || DEFAULT_START_DATE;

  if (!token || token === "replace_me" || token === "my_token") {
    throw new Error(
      "Missing Wallet API token. Set WALLET_TOKEN or WALLET_API_TOKEN in .env.",
    );
  }

  await validateSelectedAccounts();
  await mkdir(OUTPUT_DIR, { recursive: true });

  const syncedAt = new Date().toISOString();
  const manifestEntries = [];

  for (const account of SELECTED_ACCOUNTS) {
    console.log(
      `Syncing ${RECORDS_ENDPOINT} for ${account.name} with limit=${PAGE_LIMIT}`,
    );

    const result = await syncAccountRecords({
      baseUrl,
      token,
      syncedAt,
      account,
      startDate,
    });

    await writeJson(account.fileName, result.output);
    manifestEntries.push(result.manifestEntry);
  }

  await writeJson("sync-manifest.json", {
    syncedAt,
    baseUrl,
    startDate,
    selectedAccounts: SELECTED_ACCOUNTS.map(({ name, id }) => ({ name, id })),
    endpoints: manifestEntries,
  });

  console.log(
    `Wallet records synced to ${path.relative(process.cwd(), OUTPUT_DIR)}`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
