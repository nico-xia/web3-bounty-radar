import { createHash } from "node:crypto";
import { formatUsdcFromAtomic, type AppConfig } from "../config.ts";
import type {
  FetchLike,
  X402DiscoveryDocument,
  X402PaymentPayload,
  X402PaymentRequirements,
  X402VerificationResult
} from "../types.ts";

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
    "Full scored, deduplicated, anti-honeypot Web3 & OSS bounty feed (Immunefi + GitHub Wave/USDC)"
  );
  const searchReq = buildPaymentRequirements(
    config,
    searchUrl,
    config.priceSearchAtomic,
    "Filtered search across verified Web3 & OSS bounties by keyword, ecosystem, language, reward, and KYC-free flag"
  );

  return {
    x402Version: 1,
    service: {
      name: "web3-bounty-radar",
      version: "1.0.0",
      description: "KYC-free real-time Web3 & OSS bounty intelligence API with x402 Base USDC micropayments"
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
        accepts: [verifiedReq]
      },
      {
        path: "/v1/bounties/search",
        method: "GET",
        priceAtomic: config.priceSearchAtomic,
        priceUsdc: formatUsdcFromAtomic(config.priceSearchAtomic),
        description: searchReq.description,
        accepts: [searchReq]
      }
    ]
  };
}

export function build402Body(requirements: X402PaymentRequirements, error = "X-PAYMENT header is required"): {
  x402Version: number;
  error: string;
  accepts: X402PaymentRequirements[];
} {
  return {
    x402Version: 1,
    error,
    accepts: [requirements]
  };
}

export function encodeBase64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64");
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
      : Buffer.from(trimmed, "base64").toString("utf8");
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

function fingerprintPayment(rawHeader: string, payload: X402PaymentPayload): string {
  const auth = payload.payload.authorization as Record<string, unknown> | undefined;
  const nonce = typeof auth?.nonce === "string" ? auth.nonce : "";
  const sig = typeof payload.payload.signature === "string" ? payload.payload.signature : "";
  const basis = nonce || sig ? `${payload.network}:${nonce}:${sig}` : rawHeader;
  return createHash("sha256").update(basis).digest("hex");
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

  const replayKey = fingerprintPayment(rawHeader, paymentPayload);
  if (replayCache?.has(replayKey)) {
    return {
      ok: false,
      statusCode: 402,
      error: "Payment credential already used (replay detected)"
    };
  }

  // Step 1: Verify signature & amount via x402 Facilitator
  let verifyJson: { isValid?: boolean; invalidReason?: string; payer?: string };
  try {
    const verifyRes = await fetchFn(`${config.facilitatorUrl}/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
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
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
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
