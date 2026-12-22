import type {
  BountyFilterQuery,
  FetchLike,
  PreviewBounty,
  RadarSnapshot,
  RawBounty,
  ScoredBounty
} from "../types.ts";
import { processBounties, redactForPreview } from "./scorer.ts";
import { fetchAllSources, type SourceFetchResult } from "./sources.ts";

export interface BountyRadarOptions {
  cacheTtlMs?: number;
  githubToken?: string;
  upstreamTimeoutMs?: number;
  fetchFn?: FetchLike;
  sourceFetcher?: () => Promise<SourceFetchResult[]>;
}

export class BountyRadar {
  private readonly cacheTtlMs: number;
  private readonly sourceFetcher: () => Promise<SourceFetchResult[]>;
  private snapshot: RadarSnapshot | null = null;
  private snapshotAtMs = 0;
  private inflight: Promise<RadarSnapshot> | null = null;

  constructor(options: BountyRadarOptions = {}) {
    this.cacheTtlMs = options.cacheTtlMs ?? 300_000;
    this.sourceFetcher =
      options.sourceFetcher ??
      (() =>
        fetchAllSources({
          fetchFn: options.fetchFn,
          githubToken: options.githubToken,
          timeoutMs: options.upstreamTimeoutMs
        }));
  }

  async getSnapshot(forceRefresh = false): Promise<RadarSnapshot> {
    const now = Date.now();
    if (!forceRefresh && this.snapshot && now - this.snapshotAtMs < this.cacheTtlMs) {
      return this.snapshot;
    }

    if (this.inflight) {
      return this.inflight;
    }

    this.inflight = this.refresh().finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async refresh(): Promise<RadarSnapshot> {
    const results = await this.sourceFetcher();
    const rawBounties: RawBounty[] = [];
    const sourcesStatus: Record<string, { ok: boolean; count: number; error?: string }> = {};

    let anyOk = false;
    for (const r of results) {
      if (r.ok) anyOk = true;
      sourcesStatus[r.source] = {
        ok: r.ok,
        count: r.items.length,
        ...(r.error ? { error: r.error } : {})
      };
      rawBounties.push(...r.items);
    }

    // If all upstream sources failed and we have a previous good snapshot, preserve it
    if (!anyOk && this.snapshot) {
      return this.snapshot;
    }

    const processed = processBounties(rawBounties);
    const nextSnapshot: RadarSnapshot = {
      generatedAt: new Date().toISOString(),
      bounties: processed.verified,
      rejected: processed.rejected,
      metrics: {
        totalIngested: rawBounties.length,
        verifiedCount: processed.verified.length,
        rejectedCount: processed.rejected.length,
        rejectionBreakdown: processed.rejectionBreakdown,
        sourcesStatus
      }
    };

    this.snapshot = nextSnapshot;
    this.snapshotAtMs = Date.now();
    return nextSnapshot;
  }

  async getPreview(limit = 3): Promise<{ generatedAt: string; totalVerified: number; preview: PreviewBounty[] }> {
    const snap = await this.getSnapshot();
    const capped = Math.max(1, Math.min(limit, 3));
    return {
      generatedAt: snap.generatedAt,
      totalVerified: snap.bounties.length,
      preview: snap.bounties.slice(0, capped).map(redactForPreview)
    };
  }

  async queryVerified(filter: BountyFilterQuery = {}): Promise<{ generatedAt: string; totalMatched: number; items: ScoredBounty[]; metrics: RadarSnapshot["metrics"] }> {
    const snap = await this.getSnapshot();
    const q = filter.q?.trim().toLowerCase();
    const eco = filter.ecosystem?.trim().toLowerCase();
    const lang = filter.language?.trim().toLowerCase();

    const matched = snap.bounties.filter((b) => {
      if (filter.source && b.source !== filter.source) return false;
      if (typeof filter.minReward === "number" && b.rewardUsd < filter.minReward) return false;
      if (typeof filter.minScore === "number" && b.score < filter.minScore) return false;
      if (filter.kycFree === true && b.kycRequired) return false;
      if (eco && !b.ecosystems.some((e) => e.toLowerCase().includes(eco))) return false;
      if (lang && !b.languages.some((l) => l.toLowerCase().includes(lang))) return false;
      if (q) {
        const haystack = `${b.title} ${b.project} ${b.description} ${b.ecosystems.join(" ")} ${b.languages.join(" ")} ${b.labels.join(" ")}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
    return {
      generatedAt: snap.generatedAt,
      totalMatched: matched.length,
      items: matched.slice(0, limit),
      metrics: snap.metrics
    };
  }

  getCacheStatus(): { cached: boolean; ageMs: number | null; verifiedCount: number } {
    if (!this.snapshot) {
      return { cached: false, ageMs: null, verifiedCount: 0 };
    }
    return {
      cached: true,
      ageMs: Date.now() - this.snapshotAtMs,
      verifiedCount: this.snapshot.bounties.length
    };
  }
}
