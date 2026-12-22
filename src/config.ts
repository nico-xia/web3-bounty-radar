export interface AppConfig {
  host: string;
  port: number;
  publicBaseUrl: string;
  payTo: string;
  network: string;
  networkAlias: string;
  chainId: number;
  asset: string;
  assetSymbol: string;
  assetDecimals: number;
  facilitatorUrl: string;
  autoSettle: boolean;
  priceVerifiedAtomic: string;
  priceSearchAtomic: string;
  githubToken?: string;
  cacheTtlMs: number;
  upstreamTimeoutMs: number;
}

export const DEFAULT_PAY_TO = "0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc";
export const DEFAULT_NETWORK = "eip155:8453";
export const DEFAULT_ASSET_BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseAtomicAmount(value: string | undefined, fallback: string): string {
  if (!value) return fallback;
  return /^[1-9][0-9]*$/.test(value.trim()) ? value.trim() : fallback;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const port = parsePositiveInt(env.PORT, 8787);
  const host = env.HOST?.trim() || "0.0.0.0";
  const publicBaseUrl = (env.PUBLIC_BASE_URL?.trim() || `http://localhost:${port}`).replace(/\/+$/, "");

  return {
    host,
    port,
    publicBaseUrl,
    payTo: env.PAY_TO_ADDRESS?.trim() || DEFAULT_PAY_TO,
    network: env.X402_NETWORK?.trim() || DEFAULT_NETWORK,
    networkAlias: "base",
    chainId: 8453,
    asset: env.X402_ASSET?.trim() || DEFAULT_ASSET_BASE_USDC,
    assetSymbol: "USDC",
    assetDecimals: 6,
    facilitatorUrl: (env.X402_FACILITATOR_URL?.trim() || "https://x402.org/facilitator").replace(/\/+$/, ""),
    autoSettle: env.X402_AUTO_SETTLE !== "false",
    priceVerifiedAtomic: parseAtomicAmount(env.PRICE_VERIFIED_USDC_ATOMIC, "50000"),
    priceSearchAtomic: parseAtomicAmount(env.PRICE_SEARCH_USDC_ATOMIC, "20000"),
    githubToken: env.GITHUB_TOKEN?.trim() || undefined,
    cacheTtlMs: parsePositiveInt(env.CACHE_TTL_MS, 300_000),
    upstreamTimeoutMs: parsePositiveInt(env.UPSTREAM_TIMEOUT_MS, 12_000)
  };
}

export function formatUsdcFromAtomic(atomic: string): string {
  const num = BigInt(atomic);
  const whole = num / 1_000_000n;
  const frac = (num % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}.00`;
}
