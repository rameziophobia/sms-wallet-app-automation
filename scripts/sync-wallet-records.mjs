import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import process from "process";

const DEFAULT_API_BASE = "https://rest.budgetbakers.com/wallet";
const RECORDS_ENDPOINT = "/v1/api/records";
const DEFAULT_START_DATE = "2024-12-07";
const PAGE_LIMIT = 200;
const OUTPUT_DIR = path.join(process.cwd(), "data", "temp", "wallet-records");
const ACCOUNTS_FILE = path.join(process.cwd(), "data", "wallet", "accounts.json");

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

function parseList(value) {
  return (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function slugify(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function resolveSelectedAccounts(env) {
  const selectedNames = parseList(env.WALLET_RECORD_ACCOUNT_NAMES);
  const selectedIds = parseList(env.WALLET_RECORD_ACCOUNT_IDS);

  if (selectedNames.length === 0 && selectedIds.length === 0) {
    throw new Error(
      "No record-sync accounts configured. Set WALLET_RECORD_ACCOUNT_NAMES or WALLET_RECORD_ACCOUNT_IDS in .env.",
    );
  }

  let snapshot;
  try {
    snapshot = JSON.parse(await readFile(ACCOUNTS_FILE, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(
        "Missing data/wallet/accounts.json. Run npm run sync:wallet before npm run sync:records.",
      );
    }

    throw error;
  }

  if (!Array.isArray(snapshot.items)) {
    throw new Error("data/wallet/accounts.json did not include an items array.");
  }

  const accountsById = new Map(
    snapshot.items.map((account) => [account.id, account]),
  );
  const accountsByName = new Map(
    snapshot.items.map((account) => [account.name, account]),
  );
  const selectedAccounts = [];

  for (const [index, id] of selectedIds.entries()) {
    const account = accountsById.get(id);

    if (!account) {
      throw new Error(
        `Selected account ID at WALLET_RECORD_ACCOUNT_IDS position ${index + 1} was not found in data/wallet/accounts.json.`,
      );
    }

    if (selectedNames[index] && account.name !== selectedNames[index]) {
      throw new Error(
        `Selected account ID ${id} is named "${account.name}", expected "${selectedNames[index]}".`,
      );
    }

    selectedAccounts.push(account);
  }

  for (const name of selectedNames.slice(selectedIds.length)) {
    const account = accountsByName.get(name);

    if (!account) {
      throw new Error(
        `Selected account "${name}" was not found in data/wallet/accounts.json.`,
      );
    }

    selectedAccounts.push(account);
  }

  const seenIds = new Set();
  const seenFileNames = new Set();

  return selectedAccounts.map((account) => {
    if (seenIds.has(account.id)) {
      throw new Error(`Duplicate selected account "${account.name}".`);
    }

    seenIds.add(account.id);
    const fileName = `${slugify(account.name) || account.id}.json`;

    if (seenFileNames.has(fileName)) {
      throw new Error(`Selected accounts produce duplicate output file ${fileName}.`);
    }

    seenFileNames.add(fileName);

    return {
      name: account.name,
      id: account.id,
      fileName,
    };
  });
}

async function validateSelectedAccounts(selectedAccounts) {
  if (selectedAccounts.length === 0) {
    throw new Error("No record-sync accounts selected.");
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

  const selectedAccounts = await resolveSelectedAccounts(env);
  await validateSelectedAccounts(selectedAccounts);
  await mkdir(OUTPUT_DIR, { recursive: true });

  const syncedAt = new Date().toISOString();
  const manifestEntries = [];

  for (const account of selectedAccounts) {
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
    selectedAccounts: selectedAccounts.map(({ name, id }) => ({ name, id })),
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
