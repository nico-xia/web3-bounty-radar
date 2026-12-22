import { formatUsdcFromAtomic, type AppConfig } from "../config.ts";
import type {
  FetchLike,
  X402BazaarExtension,
  X402DiscoveryDocument,
  X402Extensions,
  X402PaymentPayload,
  X402PaymentRequirements,
  X402VerificationResult
} from "../types.ts";

export type PaidBountyRoute = "verified" | "search";

export const SERVICE_VERSION = "1.1.0";

export const ROUTE_DESCRIPTIONS: Record<PaidBountyRoute, string> = {
  verified:
    "Structured JSON feed of scored, deduplicated, anti-honeypot Web3 and OSS bounties aggregated from Immunefi and GitHub USDC/Wave.",
  search:
    "Filtered search across verified Web3 and OSS bounties by keyword, source, ecosystem, language, minimum reward, score, and KYC-free flag."
};

export class PaymentReplayCache {
  private readonly seen = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs = 300_000) {
    this.ttlMs = ttlMs;
  }

  has(key: string, nowMs = Date.now()): boolean {
    this.prune(nowMs);
    const exp = this.seen.get(key);
    return typeof exp === "number" && exp > nowMs;
  }

  add(key: string, nowMs = Date.now()): void {
    this.prune(nowMs);
    this.seen.set(key, nowMs + this.ttlMs);
  }

  private prune(nowMs: number): void {
    for (const [k, exp] of this.seen.entries()) {
      if (exp <= nowMs) this.seen.delete(k);
    }
  }
}

const QUERY_PARAM_SCHEMAS: Record<PaidBountyRoute, Record<string, unknown>> = {
  verified: {
    source: {
      type: "string",
      enum: ["immunefi", "github-wave", "github-usdc"],
      description: "Filter bounties by upstream source"
    },
    ecosystem: {
      type: "string",
      description: "Ecosystem name filter (for example Ethereum, Base, Solana, Stellar)"
    },
    language: {
      type: "string",
      description: "Programming language filter (for example Solidity, Rust, TypeScript)"
    },
    minReward: {
      type: "number",
      minimum: 0,
      description: "Minimum reward in USD"
    },
    minScore: {
      type: "number",
      minimum: 0,
      maximum: 100,
      description: "Minimum structured quality score (0-100)"
    },
    kycFree: {
      type: "boolean",
      description: "When true, return only bounties that do not require KYC"
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Maximum number of bounty records to return"
    }
  },
  search: {
    q: {
      type: "string",
      description: "Free-text keyword query across title, project, description, and labels"
    },
    source: {
      type: "string",
      enum: ["immunefi", "github-wave", "github-usdc"],
      description: "Filter bounties by upstream source"
    },
    ecosystem: {
      type: "string",
      description: "Ecosystem name filter (for example Ethereum, Base, Solana, Stellar)"
    },
    language: {
      type: "string",
      description: "Programming language filter (for example Solidity, Rust, TypeScript)"
    },
    minReward: {
      type: "number",
      minimum: 0,
      description: "Minimum reward in USD"
    },
    minScore: {
      type: "number",
      minimum: 0,
      maximum: 100,
      description: "Minimum structured quality score (0-100)"
    },
    kycFree: {
      type: "boolean",
      description: "When true, return only bounties that do not require KYC"
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 200,
      description: "Maximum number of bounty records to return"
    }
  }
};

const OUTPUT_OBJECT_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["endpoint", "filter", "generatedAt", "totalMatched", "items", "metrics", "paymentReceipt"],
  properties: {
    endpoint: { type: "string" },
    filter: { type: "object" },
    generatedAt: { type: "string", format: "date-time" },
    totalMatched: { type: "integer", minimum: 0 },
    items: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "source", "title", "project", "url", "rewardUsd", "currency", "kycRequired", "score", "tier"],
        properties: {
          id: { type: "string" },
          source: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] },
          title: { type: "string" },
          project: { type: "string" },
          url: { type: "string", format: "uri" },
          rewardUsd: { type: "number" },
          currency: { type: "string" },
          kycRequired: { type: "boolean" },
          ecosystems: { type: "array", items: { type: "string" } },
          languages: { type: "array", items: { type: "string" } },
          score: { type: "number", minimum: 0, maximum: 100 },
          tier: { type: "string", enum: ["S", "A", "B", "C"] },
          scoreBreakdown: {
            type: "object",
            properties: {
              rewardScore: { type: "number" },
              freshnessScore: { type: "number" },
              competitionScore: { type: "number" },
              trustScore: { type: "number" },
              kycFreeBonus: { type: "number" }
            }
          }
        }
      }
    },
    metrics: {
      type: "object",
      properties: {
        totalIngested: { type: "integer" },
        verifiedCount: { type: "integer" },
        rejectedCount: { type: "integer" }
      }
    },
    paymentReceipt: {
      type: "object",
      properties: {
        success: { type: "boolean" },
        network: { type: "string" },
        payer: { type: "string" },
        transaction: { type: "string" },
        settled: { type: "boolean" }
      }
    }
  }
};

export function buildBazaarExtension(route: PaidBountyRoute): X402BazaarExtension {
  const isSearch = route === "search";
  const endpointPath = isSearch ? "/v1/bounties/search" : "/v1/bounties/verified";
  const exampleQueryParams = isSearch
    ? { q: "solidity", ecosystem: "Ethereum", kycFree: true, minReward: 10000, limit: 5 }
    : { source: "immunefi", kycFree: true, minScore: 70, limit: 10 };

  const exampleOutput: Record<string, unknown> = {
    endpoint: endpointPath,
    filter: exampleQueryParams,
    generatedAt: "2026-12-22T00:00:00.000Z",
    totalMatched: 1,
    items: [
      {
        id: "immunefi:lido-lend",
        source: "immunefi",
        title: "Lido Lend Smart Contract Bug Bounty",
        project: "Lido Lend",
        url: "https://immunefi.com/bug-bounty/lido-lend/information/",
        rewardUsd: 2000000,
        currency: "USDC",
        kycRequired: false,
        ecosystems: ["Ethereum"],
        languages: ["Solidity"],
        score: 92,
        tier: "S",
        scoreBreakdown: {
          rewardScore: 35,
          freshnessScore: 18,
          competitionScore: 15,
          trustScore: 14,
          kycFreeBonus: 10
        }
      }
    ],
    metrics: {
      totalIngested: 240,
      verifiedCount: 68,
      rejectedCount: 172
    },
    paymentReceipt: {
      success: true,
      network: "eip155:8453",
      payer: "0x1111111111111111111111111111111111111111",
      transaction: "0x0000000000000000000000000000000000000000000000000000000000000001",
      settled: true
    }
  };

  return {
    info: {
      input: {
        type: "http",
        method: "GET",
        queryParams: exampleQueryParams
      },
      output: {
        type: "json",
        example: exampleOutput
      }
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        input: {
          type: "object",
          properties: {
            type: { type: "string", const: "http" },
            method: { type: "string", enum: ["GET"] },
            queryParams: {
              type: "object",
              properties: QUERY_PARAM_SCHEMAS[route],
              additionalProperties: false
            }
          },
          required: ["type", "method"]
        },
        output: {
          type: "object",
          properties: {
            type: { type: "string", const: "json" },
            example: OUTPUT_OBJECT_SCHEMA
          },
          required: ["type", "example"]
        }
      },
      required: ["input", "output"]
    }
  };
}

export function buildPaymentRequirements(
  config: AppConfig,
  resourceUrl: string,
  priceAtomic: string,
  description: string
): X402PaymentRequirements {
  return {
    scheme: "exact",
    network: config.network,
    maxAmountRequired: priceAtomic,
    resource: resourceUrl,
    description,
    mimeType: "application/json",
    payTo: config.payTo,
    maxTimeoutSeconds: 60,
    asset: config.asset,
    extra: {
      name: "USD Coin",
      version: "2",
      chainId: config.chainId,
      networkAlias: config.networkAlias,
      assetSymbol: config.assetSymbol,
      assetDecimals: config.assetDecimals
    }
  };
}

export function buildDiscoveryDocument(config: AppConfig, baseUrl = config.publicBaseUrl): X402DiscoveryDocument {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const verifiedUrl = `${normalizedBase}/v1/bounties/verified`;
  const searchUrl = `${normalizedBase}/v1/bounties/search`;

  const verifiedReq = buildPaymentRequirements(
    config,
    verifiedUrl,
    config.priceVerifiedAtomic,
    ROUTE_DESCRIPTIONS.verified
  );
  const searchReq = buildPaymentRequirements(
    config,
    searchUrl,
    config.priceSearchAtomic,
    ROUTE_DESCRIPTIONS.search
  );

  return {
    x402Version: 1,
    service: {
      name: "web3-bounty-radar",
      version: SERVICE_VERSION,
      description: "KYC-free real-time Web3 & OSS bounty intelligence API with x402 Base USDC micropayments",
      ...(config.iconUrl ? { iconUrl: config.iconUrl } : {}),
      openapiUrl: `${normalizedBase}/openapi.json`,
      mcpEndpoint: `${normalizedBase}/mcp`,
      mcpServerCardUrl: `${normalizedBase}/.well-known/mcp/server-card.json`
    },
    payment: {
      scheme: "exact",
      payTo: config.payTo,
      network: config.network,
      networkAlias: config.networkAlias,
      chainId: config.chainId,
      asset: config.asset,
      assetSymbol: config.assetSymbol,
      assetDecimals: config.assetDecimals,
      facilitatorUrl: config.facilitatorUrl
    },
    resources: [
      {
        path: "/v1/bounties/verified",
        method: "GET",
        priceAtomic: config.priceVerifiedAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceVerifiedAtomic),
        description: verifiedReq.description,
        accepts: [verifiedReq],
        extensions: { bazaar: buildBazaarExtension("verified") }
      },
      {
        path: "/v1/bounties/search",
        method: "GET",
        priceAtomic: config.priceSearchAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceSearchAtomic),
        description: searchReq.description,
        accepts: [searchReq],
        extensions: { bazaar: buildBazaarExtension("search") }
      }
    ]
  };
}

export function build402Body(
  requirements: X402PaymentRequirements,
  error = "X-PAYMENT header is required",
  extensions?: X402Extensions
): {
  x402Version: number;
  error: string;
  resource: { url: string; description: string; mimeType: string };
  accepts: X402PaymentRequirements[];
  extensions?: X402Extensions;
} {
  return {
    x402Version: 1,
    error,
    resource: {
      url: requirements.resource,
      description: requirements.description,
      mimeType: requirements.mimeType
    },
    accepts: [requirements],
    ...(extensions ? { extensions } : {})
  };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function decodeUtf8Base64(base64: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function encodeBase64Json(value: unknown): string {
  return encodeUtf8Base64(JSON.stringify(value));
}

export function parsePaymentHeader(rawHeader: string): { ok: true; payload: X402PaymentPayload } | { ok: false; error: string } {
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return { ok: false, error: "Empty X-PAYMENT header" };
  }

  let parsed: unknown;
  try {
    // Support standard base64-encoded JSON as well as raw JSON fallback
    const jsonText = trimmed.startsWith("{")
      ? trimmed
      : decodeUtf8Base64(trimmed);
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "Malformed X-PAYMENT header: expected base64-encoded JSON" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "Invalid X-PAYMENT payload object" };
  }

  const candidate = parsed as Record<string, unknown>;
  if (typeof candidate.scheme !== "string" || candidate.scheme !== "exact") {
    return { ok: false, error: `Unsupported payment scheme: ${String(candidate.scheme)}` };
  }
  if (typeof candidate.network !== "string" || !candidate.network) {
    return { ok: false, error: "Missing network in X-PAYMENT payload" };
  }
  if (!candidate.payload || typeof candidate.payload !== "object") {
    return { ok: false, error: "Missing signed payload object in X-PAYMENT" };
  }

  return {
    ok: true,
    payload: {
      x402Version: typeof candidate.x402Version === "number" ? candidate.x402Version : 1,
      scheme: candidate.scheme,
      network: candidate.network,
      payload: candidate.payload as Record<string, unknown>
    }
  };
}

function networksMatch(submitted: string, config: AppConfig): boolean {
  const norm = submitted.trim().toLowerCase();
  return norm === config.network.toLowerCase() || norm === config.networkAlias.toLowerCase();
}

async function fingerprintPayment(rawHeader: string, payload: X402PaymentPayload): Promise<string> {
  const auth = payload.payload.authorization as Record<string, unknown> | undefined;
  const nonce = typeof auth?.nonce === "string" ? auth.nonce : "";
  const sig = typeof payload.payload.signature === "string" ? payload.payload.signature : "";
  const basis = nonce || sig ? `${payload.network}:${nonce}:${sig}` : rawHeader;
  return sha256Hex(basis);
}

function buildFacilitatorHeaders(config: AppConfig): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (config.facilitatorAuthHeader) {
    headers.Authorization = config.facilitatorAuthHeader;
  }
  return headers;
}

export async function verifyAndSettlePayment(
  rawHeader: string,
  requirements: X402PaymentRequirements,
  config: AppConfig,
  options: { fetchFn?: FetchLike; replayCache?: PaymentReplayCache } = {}
): Promise<X402VerificationResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const replayCache = options.replayCache;

  const parsed = parsePaymentHeader(rawHeader);
  if (!parsed.ok) {
    return { ok: false, statusCode: 402, error: parsed.error };
  }

  const paymentPayload = parsed.payload;
  if (!networksMatch(paymentPayload.network, config)) {
    return {
      ok: false,
      statusCode: 402,
      error: `Invalid network "${paymentPayload.network}". Expected ${config.network} (${config.networkAlias})`
    };
  }

  const replayKey = await fingerprintPayment(rawHeader, paymentPayload);
  if (replayCache?.has(replayKey)) {
    return {
      ok: false,
      statusCode: 402,
      error: "Payment credential already used (replay detected)"
    };
  }

  const headers = buildFacilitatorHeaders(config);

  // Step 1: Verify signature & amount via x402 Facilitator
  let verifyJson: { isValid?: boolean; invalidReason?: string; payer?: string };
  try {
    const verifyRes = await fetchFn(`${config.facilitatorUrl}/verify`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        x402Version: 1,
        paymentPayload,
        paymentRequirements: requirements
      }),
      signal: AbortSignal.timeout(config.upstreamTimeoutMs)
    });

    if (!verifyRes.ok) {
      return {
        ok: false,
        statusCode: 402,
        error: `Facilitator verification rejected (HTTP ${verifyRes.status})`
      };
    }

    verifyJson = (await verifyRes.json()) as { isValid?: boolean; invalidReason?: string; payer?: string };
  } catch (err) {
    return {
      ok: false,
      statusCode: 503,
      error: `x402 Facilitator unreachable: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  if (!verifyJson.isValid) {
    return {
      ok: false,
      statusCode: 402,
      error: verifyJson.invalidReason || "Payment signature verification failed"
    };
  }

  // Step 2: Settle payment on-chain via Facilitator (when autoSettle is enabled)
  let txHash: string | undefined;
  let settled = false;
  let payer = verifyJson.payer;

  if (config.autoSettle) {
    try {
      const settleRes = await fetchFn(`${config.facilitatorUrl}/settle`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          x402Version: 1,
          paymentPayload,
          paymentRequirements: requirements
        }),
        signal: AbortSignal.timeout(config.upstreamTimeoutMs)
      });

      if (!settleRes.ok) {
        return {
          ok: false,
          statusCode: 402,
          error: `Facilitator settlement failed (HTTP ${settleRes.status})`
        };
      }

      const settleJson = (await settleRes.json()) as {
        success?: boolean;
        errorReason?: string;
        transaction?: string;
        txHash?: string;
        payer?: string;
      };

      if (settleJson.success === false) {
        return {
          ok: false,
          statusCode: 402,
          error: settleJson.errorReason || "On-chain payment settlement rejected"
        };
      }

      settled = true;
      txHash = settleJson.transaction || settleJson.txHash;
      payer = settleJson.payer || payer;
    } catch (err) {
      return {
        ok: false,
        statusCode: 503,
        error: `x402 Facilitator settlement error: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  replayCache?.add(replayKey);

  return {
    ok: true,
    statusCode: 200,
    payer,
    txHash,
    network: config.network,
    settled
  };
}
