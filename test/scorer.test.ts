import test from "node:test";
import assert from "node:assert/strict";
import { computeScore, processBounties, redactForPreview } from "../src/engine/scorer.ts";
import { parseUsdRewardFromText } from "../src/engine/sources.ts";
import type { RawBounty } from "../src/types.ts";

const NOW = Date.parse("2026-12-22T12:00:00.000Z");

function makeRaw(overrides: Partial<RawBounty> = {}): RawBounty {
  return {
    id: "github-wave:101",
    source: "github-wave",
    title: "Implement Soroban USDC escrow contract ($1,500 USDC)",
    project: "stellar-org/soroban-escrow",
    url: "https://github.com/stellar-org/soroban-escrow/issues/101",
    repo: "stellar-org/soroban-escrow",
    description: "Build a clean Soroban escrow contract with unit tests.",
    rewardUsd: 1500,
    currency: "USDC",
    kycRequired: false,
    isPaused: false,
    inviteOnly: false,
    isAssigned: false,
    commentsCount: 2,
    ecosystems: ["Stellar"],
    languages: ["Rust"],
    labels: ["drips wave", "bounty"],
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    ...overrides
  };
}

test("parseUsdRewardFromText extracts USD and USDC amounts accurately", () => {
  assert.equal(parseUsdRewardFromText("Reward: $1,500 for completion"), 1500);
  assert.equal(parseUsdRewardFromText("Pays 750 USDC on Base"), 750);
  assert.equal(parseUsdRewardFromText("Up to $2.5k bounty"), 2500);
  assert.equal(parseUsdRewardFromText("No reward specified", ["$300"]), 300);
  assert.equal(parseUsdRewardFromText("Fix typo in docs"), 0);
});

test("processBounties rejects honeypots, no-budget, paused, high-competition, and stale items", () => {
  const items: RawBounty[] = [
    makeRaw({ id: "good-1" }),
    makeRaw({
      id: "honeypot-seed",
      url: "https://github.com/scam/repo/issues/1",
      title: "Claim $5000 USDC - verify wallet with mnemonic seed phrase"
    }),
    makeRaw({
      id: "honeypot-unrealistic",
      url: "https://github.com/scam/repo/issues/2",
      rewardUsd: 900_000
    }),
    makeRaw({
      id: "no-budget-zero",
      url: "https://github.com/oss/repo/issues/3",
      rewardUsd: 0
    }),
    makeRaw({
      id: "no-budget-volunteer",
      url: "https://github.com/oss/repo/issues/4",
      description: "Volunteer only, exposure only"
    }),
    makeRaw({
      id: "high-comp-comments",
      url: "https://github.com/oss/repo/issues/5",
      commentsCount: 22
    }),
    makeRaw({
      id: "high-comp-assigned",
      url: "https://github.com/oss/repo/issues/6",
      isAssigned: true
    }),
    makeRaw({
      id: "stale-issue",
      url: "https://github.com/oss/repo/issues/7",
      updatedAt: "2026-01-01T00:00:00.000Z"
    }),
    makeRaw({
      id: "paused-immunefi",
      source: "immunefi",
      url: "https://immunefi.com/bug-bounty/paused/information/",
      isPaused: true
    })
  ];

  const result = processBounties(items, { nowMs: NOW });
  assert.equal(result.verified.length, 1);
  assert.equal(result.verified[0].id, "good-1");
  assert.equal(result.rejectionBreakdown.honeypot, 2);
  assert.equal(result.rejectionBreakdown.no_budget, 2);
  assert.equal(result.rejectionBreakdown.high_competition, 2);
  assert.equal(result.rejectionBreakdown.stale, 1);
  assert.equal(result.rejectionBreakdown.paused_or_closed, 1);
});

test("processBounties deduplicates by canonical URL and retains higher-scored entry", () => {
  const lower = makeRaw({
    id: "dup-low",
    url: "https://github.com/org/repo/issues/42/",
    rewardUsd: 500,
    commentsCount: 10
  });
  const higher = makeRaw({
    id: "dup-high",
    url: "http://github.com/org/repo/issues/42",
    rewardUsd: 2000,
    commentsCount: 1
  });

  const result = processBounties([lower, higher], { nowMs: NOW });
  assert.equal(result.verified.length, 1);
  assert.equal(result.verified[0].id, "dup-high");
  assert.equal(result.rejectionBreakdown.duplicate, 1);
});

test("computeScore awards KYC-free bonus and assigns S tier to high-value fresh Immunefi bounty", () => {
  const sTier = makeRaw({
    id: "immunefi:raydium",
    source: "immunefi",
    rewardUsd: 505_000,
    kycRequired: false,
    assetsCount: 74,
    updatedAt: "2026-12-22T10:00:00.000Z"
  });
  const scored = computeScore(sTier, NOW);
  assert.equal(scored.tier, "S");
  assert.equal(scored.breakdown.kycFreeBonus, 10);
  assert.ok(scored.score >= 85);

  const kycBounty = computeScore({ ...sTier, kycRequired: true }, NOW);
  assert.equal(kycBounty.breakdown.kycFreeBonus, 0);
  assert.ok(scored.score > kycBounty.score);
});

test("redactForPreview strips direct URLs and formats reward band", () => {
  const result = processBounties([
    makeRaw({
      title: "Fix vault bug at https://github.com/secret/repo/issues/99 with huge reward",
      rewardUsd: 12_000
    })
  ], { nowMs: NOW });

  const preview = redactForPreview(result.verified[0]);
  assert.equal(preview.redacted, true);
  assert.equal(preview.rewardBand, "$10k - $50k");
  assert.equal("url" in preview, false);
  assert.equal(preview.teaserTitle.includes("https://"), false);
});
