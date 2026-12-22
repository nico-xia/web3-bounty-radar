import type {
  BountyTier,
  PreviewBounty,
  RawBounty,
  RejectedBounty,
  RejectionReason,
  ScoreBreakdown,
  ScoredBounty
} from "../types.ts";

const HONEYPOT_PATTERNS: RegExp[] = [
  /\bseed\s*phrase\b/i,
  /\bprivate\s*key\b/i,
  /\bconnect\s+wallet\s+to\s+claim\b/i,
  /\bsend\s+(?:eth|usdc|btc|sol)\s+first\b/i,
  /\bupfront\s+(?:deposit|fee|gas)\b/i,
  /\bdouble\s+your\s+(?:eth|usdc|crypto)\b/i,
  /\bfree\s+airdrop\s+claim\b/i,
  /\bverify\s+wallet\s+with\s+mnemonic\b/i,
  /\bdrainer\b/i
];

const NO_BUDGET_PATTERNS: RegExp[] = [
  /\bvolunteer\s+only\b/i,
  /\bno\s+monetary\s+reward\b/i,
  /\bunpaid\b/i,
  /\bexposure\s+only\b/i,
  /\bpoints\s+only\b/i,
  /\bswag\s+only\b/i,
  /\bkarma\s+only\b/i
];

const NO_BUDGET_LABELS = new Set([
  "no-budget",
  "unpaid",
  "volunteer",
  "good first issue",
  "swag-only"
]);

export interface ScoreOptions {
  nowMs?: number;
  maxGithubComments?: number;
  maxApplicants?: number;
  maxGithubStaleDays?: number;
}

export interface ProcessResult {
  verified: ScoredBounty[];
  rejected: RejectedBounty[];
  rejectionBreakdown: Record<RejectionReason, number>;
}

export function buildCanonicalKey(bounty: RawBounty): string {
  const normalizedUrl = bounty.url
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/+$/, "");
  if (normalizedUrl) {
    return normalizedUrl;
  }
  const normalizedTitle = bounty.title.trim().toLowerCase().replace(/\s+/g, " ");
  const normalizedProject = (bounty.repo || bounty.project).trim().toLowerCase();
  return `${bounty.source}:${normalizedProject}:${normalizedTitle}`;
}

export function detectRejection(bounty: RawBounty, options: ScoreOptions = {}): { reason: RejectionReason; detail: string } | null {
  const nowMs = options.nowMs ?? Date.now();
  const maxGithubComments = options.maxGithubComments ?? 15;
  const maxApplicants = options.maxApplicants ?? 8;
  const maxGithubStaleDays = options.maxGithubStaleDays ?? 180;

  if (bounty.isPaused || bounty.inviteOnly) {
    return {
      reason: "paused_or_closed",
      detail: bounty.isPaused ? "Program is currently paused" : "Program is invite-only"
    };
  }

  const combinedText = `${bounty.title}\n${bounty.description}`;
  for (const pattern of HONEYPOT_PATTERNS) {
    if (pattern.test(combinedText)) {
      return {
        reason: "honeypot",
        detail: `Matched honeypot heuristic: ${pattern.source}`
      };
    }
  }

  // Unrealistic reward from unverified GitHub issue (e.g. > $500k on a single GitHub issue with 0 stars)
  if (bounty.source !== "immunefi" && bounty.rewardUsd > 500_000) {
    return {
      reason: "honeypot",
      detail: `Unrealistic GitHub bounty reward ($${bounty.rewardUsd}) without verified escrow`
    };
  }

  const lowerLabels = bounty.labels.map((l) => l.toLowerCase().trim());
  const hasNoBudgetLabel = lowerLabels.some((l) => NO_BUDGET_LABELS.has(l) && l !== "good first issue");
  const matchesNoBudgetText = NO_BUDGET_PATTERNS.some((p) => p.test(combinedText));

  if (!Number.isFinite(bounty.rewardUsd) || bounty.rewardUsd <= 0 || hasNoBudgetLabel || matchesNoBudgetText) {
    return {
      reason: "no_budget",
      detail: bounty.rewardUsd <= 0
        ? "No verified monetary reward amount"
        : "Marked as unpaid / volunteer / non-monetary"
    };
  }

  // High competition ("高卷") detection for OSS / GitHub bounties
  if (bounty.source !== "immunefi") {
    if (bounty.isAssigned) {
      return {
        reason: "high_competition",
        detail: "Issue already has an assignee"
      };
    }
    if (bounty.commentsCount >= maxGithubComments) {
      return {
        reason: "high_competition",
        detail: `Too many comments (${bounty.commentsCount} >= ${maxGithubComments})`
      };
    }
    if ((bounty.applicantsCount ?? 0) >= maxApplicants) {
      return {
        reason: "high_competition",
        detail: `Too many applicants (${bounty.applicantsCount} >= ${maxApplicants})`
      };
    }

    const updatedMs = Date.parse(bounty.updatedAt);
    if (Number.isFinite(updatedMs)) {
      const ageDays = (nowMs - updatedMs) / (1000 * 60 * 60 * 24);
      if (ageDays > maxGithubStaleDays) {
        return {
          reason: "stale",
          detail: `Issue stale for ${Math.round(ageDays)} days (> ${maxGithubStaleDays}d)`
        };
      }
    }
  }

  return null;
}

export function computeScore(bounty: RawBounty, nowMs = Date.now()): { score: number; tier: BountyTier; breakdown: ScoreBreakdown } {
  // 1. Reward score (0 - 35): log10 scaled from $50 to $1,000,000+
  const clampedReward = Math.max(10, Math.min(bounty.rewardUsd, 5_000_000));
  const rewardScore = Math.round(Math.min(35, Math.max(5, ((Math.log10(clampedReward) - 1.5) / 4.5) * 35)));

  // 2. Freshness score (0 - 20)
  const updatedMs = Date.parse(bounty.updatedAt);
  let freshnessScore = 10;
  if (Number.isFinite(updatedMs)) {
    const ageDays = Math.max(0, (nowMs - updatedMs) / (1000 * 60 * 60 * 24));
    if (ageDays <= 3) freshnessScore = 20;
    else if (ageDays <= 14) freshnessScore = 17;
    else if (ageDays <= 30) freshnessScore = 14;
    else if (ageDays <= 90) freshnessScore = 10;
    else freshnessScore = 6;
  }

  // 3. Competition score (0 - 20): lower competition => higher score
  let competitionScore = 15;
  if (bounty.source === "immunefi") {
    const assets = bounty.assetsCount ?? 5;
    // More assets in scope gives broader attack surface and better odds
    competitionScore = assets >= 20 ? 18 : assets >= 5 ? 15 : 12;
  } else {
    const comments = Math.max(0, bounty.commentsCount);
    competitionScore = Math.max(2, Math.round(20 - comments * 1.3));
  }

  // 4. Trust score (0 - 15)
  let trustScore = 8;
  if (bounty.source === "immunefi") {
    trustScore = 15;
  } else if (bounty.source === "github-wave") {
    trustScore = 13;
  } else {
    const stars = bounty.repoStars ?? 0;
    trustScore = stars >= 500 ? 14 : stars >= 50 ? 11 : 8;
  }

  // 5. KYC-free bonus (0 - 10)
  const kycFreeBonus = bounty.kycRequired ? 0 : 10;

  const score = Math.min(100, rewardScore + freshnessScore + competitionScore + trustScore + kycFreeBonus);
  const tier: BountyTier = score >= 80 ? "S" : score >= 65 ? "A" : score >= 50 ? "B" : "C";

  return {
    score,
    tier,
    breakdown: {
      rewardScore,
      freshnessScore,
      competitionScore,
      trustScore,
      kycFreeBonus
    }
  };
}

export function processBounties(rawBounties: RawBounty[], options: ScoreOptions = {}): ProcessResult {
  const nowMs = options.nowMs ?? Date.now();
  const rejected: RejectedBounty[] = [];
  const rejectionBreakdown: Record<RejectionReason, number> = {
    paused_or_closed: 0,
    no_budget: 0,
    honeypot: 0,
    high_competition: 0,
    stale: 0,
    duplicate: 0
  };

  const deduped = new Map<string, ScoredBounty>();

  for (const raw of rawBounties) {
    const rejection = detectRejection(raw, options);
    if (rejection) {
      rejectionBreakdown[rejection.reason] += 1;
      rejected.push({
        id: raw.id,
        source: raw.source,
        title: raw.title,
        reason: rejection.reason,
        detail: rejection.detail
      });
      continue;
    }

    const canonicalKey = buildCanonicalKey(raw);
    const { score, tier, breakdown } = computeScore(raw, nowMs);
    const candidate: ScoredBounty = {
      ...raw,
      score,
      tier,
      scoreBreakdown: breakdown,
      canonicalKey
    };

    const existing = deduped.get(canonicalKey);
    if (existing) {
      rejectionBreakdown.duplicate += 1;
      // Keep higher score or higher reward or more recent update
      const replace =
        candidate.score > existing.score ||
        (candidate.score === existing.score && candidate.rewardUsd > existing.rewardUsd);
      if (replace) {
        rejected.push({
          id: existing.id,
          source: existing.source,
          title: existing.title,
          reason: "duplicate",
          detail: `Superseded by higher-scored duplicate ${candidate.id}`
        });
        deduped.set(canonicalKey, candidate);
      } else {
        rejected.push({
          id: candidate.id,
          source: candidate.source,
          title: candidate.title,
          reason: "duplicate",
          detail: `Duplicate of ${existing.id}`
        });
      }
      continue;
    }

    deduped.set(canonicalKey, candidate);
  }

  const verified = Array.from(deduped.values()).sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.rewardUsd !== a.rewardUsd) return b.rewardUsd - a.rewardUsd;
    return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  });

  return { verified, rejected, rejectionBreakdown };
}

export function formatRewardBand(rewardUsd: number): string {
  if (rewardUsd >= 1_000_000) return "$1M+";
  if (rewardUsd >= 250_000) return "$250k - $1M";
  if (rewardUsd >= 50_000) return "$50k - $250k";
  if (rewardUsd >= 10_000) return "$10k - $50k";
  if (rewardUsd >= 1_000) return "$1k - $10k";
  if (rewardUsd >= 250) return "$250 - $1k";
  return "$50 - $250";
}

export function redactForPreview(bounty: ScoredBounty): PreviewBounty {
  const cleanTitle = bounty.title.replace(/https?:\/\/\S+/gi, "[redacted-url]").trim();
  const teaserTitle =
    cleanTitle.length > 48 ? `${cleanTitle.slice(0, 45).trimEnd()}...` : cleanTitle;

  return {
    id: bounty.id,
    source: bounty.source,
    teaserTitle,
    rewardBand: formatRewardBand(bounty.rewardUsd),
    currency: bounty.currency,
    kycRequired: bounty.kycRequired,
    ecosystems: bounty.ecosystems.slice(0, 3),
    languages: bounty.languages.slice(0, 3),
    score: bounty.score,
    tier: bounty.tier,
    updatedAt: bounty.updatedAt,
    redacted: true
  };
}
