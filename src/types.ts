export type BountySource = "immunefi" | "github-wave" | "github-usdc";

export type RejectionReason =
  | "paused_or_closed"
  | "no_budget"
  | "honeypot"
  | "high_competition"
  | "stale"
  | "duplicate";

export interface RawBounty {
  id: string;
  source: BountySource;
  title: string;
  project: string;
  url: string;
  repo?: string;
  description: string;
  rewardUsd: number;
  minRewardUsd?: number;
  currency: string;
  kycRequired: boolean;
  isPaused: boolean;
  inviteOnly: boolean;
  isAssigned: boolean;
  commentsCount: number;
  applicantsCount?: number;
  assetsCount?: number;
  repoStars?: number;
  ecosystems: string[];
  languages: string[];
  labels: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ScoreBreakdown {
  rewardScore: number;
  freshnessScore: number;
  competitionScore: number;
  trustScore: number;
  kycFreeBonus: number;
}

export type BountyTier = "S" | "A" | "B" | "C";

export interface ScoredBounty extends RawBounty {
  score: number;
  tier: BountyTier;
  scoreBreakdown: ScoreBreakdown;
  canonicalKey: string;
}

export interface PreviewBounty {
  id: string;
  source: BountySource;
  teaserTitle: string;
  rewardBand: string;
  currency: string;
  kycRequired: boolean;
  ecosystems: string[];
  languages: string[];
  score: number;
  tier: BountyTier;
  updatedAt: string;
  redacted: true;
}

export interface RejectedBounty {
  id: string;
  source: BountySource;
  title: string;
  reason: RejectionReason;
  detail: string;
}

export interface RadarMetrics {
  totalIngested: number;
  verifiedCount: number;
  rejectedCount: number;
  rejectionBreakdown: Record<RejectionReason, number>;
  sourcesStatus: Record<string, { ok: boolean; count: number; error?: string }>;
}

export interface RadarSnapshot {
  generatedAt: string;
  bounties: ScoredBounty[];
  rejected: RejectedBounty[];
  metrics: RadarMetrics;
}

export interface BountyFilterQuery {
  q?: string;
  source?: BountySource;
  ecosystem?: string;
  language?: string;
  minReward?: number;
  minScore?: number;
  kycFree?: boolean;
  limit?: number;
}

export interface X402BazaarExtension {
  info: {
    input: {
      type: "http";
      method: "GET";
      queryParams?: Record<string, unknown>;
    };
    output: {
      type: "json";
      example: Record<string, unknown>;
    };
  };
  schema: Record<string, unknown>;
}

export interface X402Extensions {
  bazaar: X402BazaarExtension;
}

export interface X402PaymentRequirements {
  scheme: "exact";
  network: string;
  maxAmountRequired: string;
  resource: string;
  description: string;
  mimeType: string;
  payTo: string;
  maxTimeoutSeconds: number;
  asset: string;
  extra: {
    name: string;
    version: string;
    chainId: number;
    networkAlias: string;
    assetSymbol: string;
    assetDecimals: number;
  };
}

export interface X402PaymentPayload {
  x402Version: number;
  scheme: string;
  network: string;
  payload: Record<string, unknown>;
}

export interface X402VerificationResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  payer?: string;
  txHash?: string;
  network?: string;
  settled?: boolean;
}

export interface X402DiscoveryDocument {
  x402Version: number;
  service: {
    name: string;
    version: string;
    description: string;
    iconUrl?: string;
    openapiUrl: string;
    mcpEndpoint: string;
    mcpServerCardUrl: string;
  };
  payment: {
    scheme: "exact";
    payTo: string;
    network: string;
    networkAlias: string;
    chainId: number;
    asset: string;
    assetSymbol: string;
    assetDecimals: number;
    facilitatorUrl: string;
  };
  resources: {
    path: string;
    method: "GET";
    priceAtomic: string;
    priceUsdc: string;
    description: string;
    accepts: X402PaymentRequirements[];
    extensions: X402Extensions;
  }[];
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
