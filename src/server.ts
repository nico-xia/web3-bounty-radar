import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { formatUsdcFromAtomic, loadConfig, type AppConfig } from "./config.ts";
import { BountyRadar } from "./engine/radar.ts";
import type { BountyFilterQuery, BountySource, FetchLike } from "./types.ts";
import {
  build402Body,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  encodeBase64Json,
  PaymentReplayCache,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export interface CreateServerOptions {
  config?: AppConfig;
  radar?: BountyRadar;
  fetchFn?: FetchLike;
  replayCache?: PaymentReplayCache;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
  extraHeaders: Record<string, string> = {}
): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT, PAYMENT-SIGNATURE",
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE",
    ...extraHeaders
  });
  res.end(payload);
}

function resolveRequestBaseUrl(req: IncomingMessage, config: AppConfig): string {
  const host = req.headers.host;
  if (!host) return config.publicBaseUrl;
  const proto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0]?.trim() || "http";
  return `${proto}://${host}`;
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

export function createRadarServer(options: CreateServerOptions = {}): http.Server {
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
  const startedAt = Date.now();

  return http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, X-PAYMENT, PAYMENT-SIGNATURE",
          "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, X-PAYMENT-RESPONSE"
        });
        res.end();
        return;
      }

      if (req.method !== "GET") {
        sendJson(res, 405, { error: "Method Not Allowed", allowed: ["GET", "OPTIONS"] });
        return;
      }

      const baseUrl = resolveRequestBaseUrl(req, config);
      const url = new URL(req.url || "/", baseUrl);
      const pathname = url.pathname;

      if (pathname === "/") {
        sendJson(res, 200, {
          service: "web3-bounty-radar",
          version: "1.0.0",
          description: "KYC-free real-time Web3 & OSS bounty intelligence API with x402 Base USDC micropayments",
          endpoints: {
            health: "/health",
            x402Discovery: "/.well-known/x402",
            previewFree: "/v1/bounties/preview",
            verifiedPaid: "/v1/bounties/verified",
            searchPaid: "/v1/bounties/search"
          },
          payment: {
            protocol: "x402",
            network: config.network,
            asset: config.asset,
            assetSymbol: config.assetSymbol,
            payTo: config.payTo
          }
        });
        return;
      }

      if (pathname === "/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "web3-bounty-radar",
          version: "1.0.0",
          uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
          cache: radar.getCacheStatus(),
          x402: {
            network: config.network,
            asset: config.asset,
            payTo: config.payTo
          }
        });
        return;
      }

      if (pathname === "/.well-known/x402") {
        const doc = buildDiscoveryDocument(config, baseUrl);
        sendJson(res, 200, doc, { "Cache-Control": "public, max-age=60" });
        return;
      }

      if (pathname === "/v1/bounties/preview") {
        const preview = await radar.getPreview(3);
        sendJson(res, 200, {
          ...preview,
          upgrade: {
            message: "Unlock direct URLs, full descriptions, exact reward breakdowns, and search via x402 Base USDC micropayments.",
            discovery: `${baseUrl}/.well-known/x402`,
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
        return;
      }

      if (pathname === "/v1/bounties/verified" || pathname === "/v1/bounties/search") {
        const isSearch = pathname === "/v1/bounties/search";
        const priceAtomic = isSearch ? config.priceSearchAtomic : config.priceVerifiedAtomic;
        const description = isSearch
          ? "Search verified Web3 & OSS bounties with anti-honeypot and low-competition filtering"
          : "Full verified Web3 & OSS bounty intelligence feed with structured scores";

        const resourceUrl = `${baseUrl}${pathname}`;
        const requirements = buildPaymentRequirements(config, resourceUrl, priceAtomic, description);

        const paymentHeader =
          (req.headers["x-payment"] as string | undefined) ||
          (req.headers["payment-signature"] as string | undefined);

        if (!paymentHeader) {
          const body402 = build402Body(requirements, "X-PAYMENT header is required");
          sendJson(res, 402, body402, {
            "PAYMENT-REQUIRED": encodeBase64Json(body402)
          });
          return;
        }

        const verification = await verifyAndSettlePayment(paymentHeader, requirements, config, {
          fetchFn: options.fetchFn,
          replayCache
        });

        if (!verification.ok) {
          const body = build402Body(requirements, verification.error || "Payment verification failed");
          sendJson(res, verification.statusCode, body, {
            "PAYMENT-REQUIRED": encodeBase64Json(body)
          });
          return;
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

        sendJson(
          res,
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
        return;
      }

      sendJson(res, 404, {
        error: "Not Found",
        path: pathname,
        availableEndpoints: [
          "/",
          "/health",
          "/.well-known/x402",
          "/v1/bounties/preview",
          "/v1/bounties/verified",
          "/v1/bounties/search"
        ]
      });
    } catch (err) {
      sendJson(res, 500, {
        error: "Internal Server Error",
        message: err instanceof Error ? err.message : String(err)
      });
    }
  });
}
