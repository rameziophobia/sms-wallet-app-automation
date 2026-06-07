import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import process from "process";

const DEFAULT_API_BASE = "https://rest.budgetbakers.com/wallet";
const DEFAULT_USAGE_PERIOD = "30days";
const PAGE_LIMIT = 200;
const OUTPUT_DIR = path.join(process.cwd(), "data", "wallet");

const LIST_ENDPOINTS = [
  {
    endpoint: "/v1/api/accounts",
    fileName: "accounts.json",
    itemKey: "accounts",
  },
  {
    endpoint: "/v1/api/categories",
    fileName: "categories.json",
    itemKey: "categories",
  },
  {
    endpoint: "/v1/api/labels",
    fileName: "labels.json",
    itemKey: "labels",
  },
  {
    endpoint: "/v1/api/record-rules",
    fileName: "record-rules.json",
    itemKey: "recordRules",
  },
  {
    endpoint: "/v1/api/budgets",
    fileName: "budgets.json",
    itemKey: "budgets",
  },
  {
    endpoint: "/v1/api/goals",
    fileName: "goals.json",
    itemKey: "goals",
  },
  {
    endpoint: "/v1/api/standing-orders",
    fileName: "standing-orders.json",
    itemKey: "standingOrders",
  },
  {
    endpoint: "/v1/api/standing-orders/items",
    fileName: "standing-order-items.json",
    itemKey: "items",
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

function readItems(body, itemKey, endpoint) {
  const items = body?.[itemKey];

  if (!Array.isArray(items)) {
    throw new Error(
      `${endpoint} response did not include expected array property "${itemKey}".`,
    );
  }

  return items;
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

async function syncListEndpoint({ baseUrl, token, syncedAt, endpoint, itemKey }) {
  const items = [];
  const offsets = [];
  const headersList = [];
  let offset = 0;
  let requests = 0;

  while (offset !== undefined && offset !== null) {
    offsets.push(offset);

    const { body, headers } = await fetchJson({
      baseUrl,
      token,
      endpoint,
      params: {
        limit: PAGE_LIMIT,
        offset,
      },
    });

    requests += 1;
    headersList.push(headers);
    items.push(...readItems(body, itemKey, endpoint));

    offset = body?.nextOffset;
  }

  const headers = mergeHeaders(headersList);

  return {
    output: {
      syncedAt,
      endpoint,
      count: items.length,
      items,
      headers,
    },
    manifestEntry: {
      endpoint,
      status: "success",
      count: items.length,
      requests,
      offsets,
      limit: PAGE_LIMIT,
      headers,
    },
  };
}

async function syncUsageStats({ baseUrl, token, syncedAt, period }) {
  const endpoint = "/v1/api/api-usage/stats";
  const { body, headers } = await fetchJson({
    baseUrl,
    token,
    endpoint,
    params: {
      period,
    },
  });

  const count = Array.isArray(body?.usage) ? body.usage.length : 0;

  return {
    output: {
      syncedAt,
      endpoint,
      count,
      data: body,
      headers,
    },
    manifestEntry: {
      endpoint,
      status: "success",
      count,
      requests: 1,
      period,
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
  const usagePeriod = env.WALLET_USAGE_PERIOD || DEFAULT_USAGE_PERIOD;

  if (!token || token === "replace_me" || token === "my_token") {
    throw new Error(
      "Missing Wallet API token. Set WALLET_TOKEN or WALLET_API_TOKEN in .env.",
    );
  }

  await mkdir(OUTPUT_DIR, { recursive: true });

  const syncedAt = new Date().toISOString();
  const manifestEntries = [];

  for (const definition of LIST_ENDPOINTS) {
    console.log(`Syncing ${definition.endpoint} with limit=${PAGE_LIMIT}`);
    const result = await syncListEndpoint({
      baseUrl,
      token,
      syncedAt,
      endpoint: definition.endpoint,
      itemKey: definition.itemKey,
    });

    await writeJson(definition.fileName, result.output);
    manifestEntries.push(result.manifestEntry);
  }

  console.log(`Syncing /v1/api/api-usage/stats for period=${usagePeriod}`);
  const usageResult = await syncUsageStats({
    baseUrl,
    token,
    syncedAt,
    period: usagePeriod,
  });

  await writeJson("api-usage-stats.json", usageResult.output);
  manifestEntries.push(usageResult.manifestEntry);

  await writeJson("sync-manifest.json", {
    syncedAt,
    baseUrl,
    endpoints: manifestEntries,
  });

  console.log(`Wallet settings synced to ${path.relative(process.cwd(), OUTPUT_DIR)}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
