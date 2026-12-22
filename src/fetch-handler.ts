import { formatUsdcFromAtomic, loadConfig, type AppConfig } from "./config.ts";
import { BountyRadar } from "./engine/radar.ts";
import { buildMcpServerCard, createMcpHandler, MCP_PROTOCOL_VERSION } from "./mcp-handler.ts";
import { buildOpenApiDocument } from "./openapi.ts";
import type { BountyFilterQuery, BountySource, FetchLike } from "./types.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  encodeBase64Json,
  PaymentReplayCache,
  ROUTE_DESCRIPTIONS,
  SERVICE_VERSION,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export type FetchHandlerEnv = Record<string, string | undefined>;

export interface CreateFetchHandlerOptions {
  config?: AppConfig;
  radar?: BountyRadar;
  fetchFn?: FetchLike;
  replayCache?: PaymentReplayCache;
  startedAt?: number;
}

export const MAX_JSON_BODY_BYTES = 1_048_576;

export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, X-PAYMENT, PAYMENT-SIGNATURE, Mcp-Session-Id, MCP-Protocol-Version",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE, MCP-Protocol-Version"
};

const MODULE_STARTED_AT = Date.now();
const sharedRadarByKey = new Map<string, BountyRadar>();
const sharedReplayCache = new PaymentReplayCache();

function jsonResponse(
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...CORS_HEADERS,
      ...extraHeaders
    }
  });
}

function resolveRequestBaseUrl(request: Request, config: AppConfig): string {
  try {
    const reqUrl = new URL(request.url);
    const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
    const host = forwardedHost || request.headers.get("host")?.trim() || reqUrl.host;
    if (!host) return config.publicBaseUrl;
    const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const proto = forwardedProto || reqUrl.protocol.replace(/:$/, "") || "https";
    return `${proto}://${host}`;
  } catch {
    return config.publicBaseUrl;
  }
}

function parseQueryFilter(searchParams: URLSearchParams): BountyFilterQuery {
  const validSources = new Set<BountySource>(["immunefi", "github-wave", "github-usdc"]);
  const rawSource = searchParams.get("source")?.trim() as BountySource | undefined;
  const source = rawSource && validSources.has(rawSource) ? rawSource : undefined;

  const parseNum = (key: string): number | undefined => {
    const v = searchParams.get(key);
    if (!v) return undefined;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  };

  const kycFreeParam = searchParams.get("kycFree");
  const kycFree = kycFreeParam === "true" || kycFreeParam === "1" ? true : undefined;

  return {
    q: searchParams.get("q") || undefined,
    source,
    ecosystem: searchParams.get("ecosystem") || undefined,
    language: searchParams.get("language") || undefined,
    minReward: parseNum("minReward"),
    minScore: parseNum("minScore"),
    kycFree,
    limit: parseNum("limit")
  };
}

async function readBoundedTextBody(request: Request, maxBytes = MAX_JSON_BODY_BYTES): Promise<string> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new Error("Payload too large");
    }
  }

  const rawBody = await request.text();
  if (new TextEncoder().encode(rawBody).byteLength > maxBytes) {
    throw new Error("Payload too large");
  }
  return rawBody;
}

function getSharedRadar(config: AppConfig, fetchFn?: FetchLike): BountyRadar {
  if (fetchFn) {
    return new BountyRadar({
      cacheTtlMs: config.cacheTtlMs,
      githubToken: config.githubToken,
      upstreamTimeoutMs: config.upstreamTimeoutMs,
      fetchFn
    });
  }
  const key = `${config.cacheTtlMs}|${config.upstreamTimeoutMs}|${config.githubToken ?? ""}`;
  let radar = sharedRadarByKey.get(key);
  if (!radar) {
    radar = new BountyRadar({
      cacheTtlMs: config.cacheTtlMs,
      githubToken: config.githubToken,
      upstreamTimeoutMs: config.upstreamTimeoutMs
    });
    sharedRadarByKey.set(key, radar);
  }
  return radar;
}

export function createFetchHandler(options: CreateFetchHandlerOptions = {}): (request: Request) => Promise<Response> {
  const config = options.config ?? loadConfig();
  const radar =
    options.radar ??
    new BountyRadar({
      cacheTtlMs: config.cacheTtlMs,
      githubToken: config.githubToken,
      upstreamTimeoutMs: config.upstreamTimeoutMs,
      fetchFn: options.fetchFn
    });
  const replayCache = options.replayCache ?? new PaymentReplayCache();
  const mcpHandler = createMcpHandler({
    config,
    radar,
    replayCache,
    fetchFn: options.fetchFn
  });
  const startedAt = options.startedAt ?? Date.now();

  return async (request: Request): Promise<Response> => {
    try {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const baseUrl = resolveRequestBaseUrl(request, config);
      const url = new URL(request.url, baseUrl);
      const pathname = url.pathname;

      // Streamable HTTP MCP JSON-RPC 2.0 endpoint
      if (pathname === "/mcp") {
        if (request.method !== "POST") {
          return jsonResponse(405, { error: "Method Not Allowed", allowed: ["POST", "OPTIONS"] });
        }

        let rawBody: string;
        try {
          rawBody = await readBoundedTextBody(request);
        } catch (err) {
          const status = err instanceof Error && err.message === "Payload too large" ? 413 : 400;
          return jsonResponse(status, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: err instanceof Error ? err.message : "Failed to read body" }
          });
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          return jsonResponse(400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" }
          });
        }

        const rpcResponse = await mcpHandler.handlePayload(parsed, baseUrl);
        if (rpcResponse === null) {
          return new Response(null, {
            status: 202,
            headers: {
              ...CORS_HEADERS,
              "MCP-Protocol-Version": MCP_PROTOCOL_VERSION
            }
          });
        }

        return jsonResponse(200, rpcResponse, {
          "MCP-Protocol-Version": MCP_PROTOCOL_VERSION
        });
      }

      if (request.method !== "GET") {
        return jsonResponse(405, { error: "Method Not Allowed", allowed: ["GET", "OPTIONS"] });
      }

      if (pathname === "/") {
        return jsonResponse(200, {
          service: "web3-bounty-radar",
          version: SERVICE_VERSION,
          description: "KYC-free real-time Web3 & OSS bounty intelligence API with x402 Base USDC micropayments",
          endpoints: {
            health: "/health",
            x402Discovery: "/.well-known/x402",
            openApi: "/openapi.json",
            mcpServerCard: "/.well-known/mcp/server-card.json",
            mcpStreamableHttp: "/mcp",
            previewFree: "/v1/bounties/preview",
            verifiedPaid: "/v1/bounties/verified",
            searchPaid: "/v1/bounties/search"
          },
          payment: {
            protocol: "x402",
            network: config.network,
            asset: config.asset,
            assetSymbol: config.assetSymbol,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/health") {
        return jsonResponse(200, {
          status: "ok",
          service: "web3-bounty-radar",
          version: SERVICE_VERSION,
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          cache: radar.getCacheStatus(),
          x402: {
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            facilitatorUrl: config.facilitatorUrl
          }
        });
      }

      if (pathname === "/.well-known/x402") {
        const doc = buildDiscoveryDocument(config, baseUrl);
        return jsonResponse(200, doc, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/openapi.json") {
        const spec = buildOpenApiDocument(config, baseUrl);
        return jsonResponse(200, spec, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/.well-known/mcp/server-card.json") {
        const card = buildMcpServerCard(config, baseUrl);
        return jsonResponse(200, card, { "Cache-Control": "public, max-age=60" });
      }

      if (pathname === "/v1/bounties/preview") {
        const preview = await radar.getPreview(3);
        return jsonResponse(200, {
          ...preview,
          upgrade: {
            message: "Unlock direct URLs, full descriptions, exact reward breakdowns, and search via x402 Base USDC micropayments.",
            discovery: `${baseUrl}/.well-known/x402`,
            openapi: `${baseUrl}/openapi.json`,
            verifiedEndpoint: `${baseUrl}/v1/bounties/verified`,
            searchEndpoint: `${baseUrl}/v1/bounties/search`,
            pricingUsdc: {
              verified: formatUsdcFromAtomic(config.priceVerifiedAtomic),
              search: formatUsdcFromAtomic(config.priceSearchAtomic)
            },
            payTo: config.payTo,
            network: config.network,
            asset: config.asset
          }
        });
      }

      if (pathname === "/v1/bounties/verified" || pathname === "/v1/bounties/search") {
        const isSearch = pathname === "/v1/bounties/search";
        const route = isSearch ? "search" : "verified";
        const priceAtomic = isSearch ? config.priceSearchAtomic : config.priceVerifiedAtomic;
        const description = ROUTE_DESCRIPTIONS[route];

        const resourceUrl = `${baseUrl}${pathname}`;
        const requirements = buildPaymentRequirements(config, resourceUrl, priceAtomic, description);
        const extensions = { bazaar: buildBazaarExtension(route) };

        const paymentHeader =
          request.headers.get("x-payment") ||
          request.headers.get("payment-signature") ||
          undefined;

        if (!paymentHeader) {
          const body402 = build402Body(requirements, "X-PAYMENT header is required", extensions);
          return jsonResponse(402, body402, {
            "PAYMENT-REQUIRED": encodeBase64Json(body402)
          });
        }

        const verification = await verifyAndSettlePayment(paymentHeader, requirements, config, {
          fetchFn: options.fetchFn,
          replayCache
        });

        if (!verification.ok) {
          const body = build402Body(requirements, verification.error || "Payment verification failed", extensions);
          return jsonResponse(verification.statusCode, body, {
            "PAYMENT-REQUIRED": encodeBase64Json(body)
          });
        }

        const filter = parseQueryFilter(url.searchParams);
        const result = await radar.queryVerified(filter);
        const receipt = {
          success: true,
          network: verification.network || config.network,
          payer: verification.payer,
          transaction: verification.txHash,
          settled: Boolean(verification.settled)
        };

        return jsonResponse(
          200,
          {
            endpoint: pathname,
            filter,
            ...result,
            paymentReceipt: receipt
          },
          {
            "X-PAYMENT-RESPONSE": encodeBase64Json(receipt)
          }
        );
      }

      return jsonResponse(404, {
        error: "Not Found",
        path: pathname,
        availableEndpoints: [
          "/",
          "/health",
          "/.well-known/x402",
          "/openapi.json",
          "/.well-known/mcp/server-card.json",
          "/mcp",
          "/v1/bounties/preview",
          "/v1/bounties/verified",
          "/v1/bounties/search"
        ]
      });
    } catch (err) {
      return jsonResponse(500, {
        error: "Internal Server Error",
        message: err instanceof Error ? err.message : String(err)
      });
    }
  };
}

export async function handleFetchRequest(
  request: Request,
  env?: FetchHandlerEnv,
  options: CreateFetchHandlerOptions = {}
): Promise<Response> {
  const config = options.config ?? loadConfig(env);
  const radar = options.radar ?? getSharedRadar(config, options.fetchFn);
  const replayCache = options.replayCache ?? sharedReplayCache;
  const handler = createFetchHandler({
    config,
    radar,
    fetchFn: options.fetchFn,
    replayCache,
    startedAt: options.startedAt ?? MODULE_STARTED_AT
  });
  return handler(request);
}
