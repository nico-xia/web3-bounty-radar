import type { FetchLike, RawBounty } from "../types.ts";

const IMMUNEFI_API_URL = "https://immunefi.com/public-api/bounties.json";
const GITHUB_SEARCH_API = "https://api.github.com/search/issues";

export interface SourceFetchResult {
  source: string;
  ok: boolean;
  items: RawBounty[];
  error?: string;
}

export function parseUsdRewardFromText(text: string, labels: string[] = []): number {
  const haystack = `${labels.join(" ")} ${text}`;
  const candidates: number[] = [];

  // Match patterns like "$1,500", "$500", "$2.5k"
  for (const match of haystack.matchAll(/\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]+)?)\s*([kK])?/g)) {
    const rawNum = Number.parseFloat(match[1].replace(/,/g, ""));
    if (Number.isFinite(rawNum) && rawNum > 0) {
      candidates.push(match[2] ? rawNum * 1000 : rawNum);
    }
  }

  // Match patterns like "500 USDC", "1,200 USD", "250 usdt", "300 xlm-usdc"
  for (const match of haystack.matchAll(/\b([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+(?:\.[0-9]+)?)\s*([kK])?\s*(?:USDC|USDT|USD)\b/gi)) {
    const rawNum = Number.parseFloat(match[1].replace(/,/g, ""));
    if (Number.isFinite(rawNum) && rawNum > 0) {
      candidates.push(match[2] ? rawNum * 1000 : rawNum);
    }
  }

  if (candidates.length === 0) return 0;
  // Prefer the largest stated reward in the issue/labels
  return Math.round(Math.max(...candidates));
}

interface ImmunefiItem {
  slug?: string;
  project?: string;
  maxBounty?: number;
  kyc?: boolean;
  isPaused?: boolean;
  inviteOnly?: boolean;
  ecosystem?: string[];
  language?: string[];
  programType?: string[];
  assets?: unknown[];
  rewards?: { maxReward?: number; minReward?: number; severity?: string }[];
  description?: string;
  launchDate?: string;
  updatedDate?: string;
  githubUrl?: string;
}

export async function fetchImmunefiBounties(
  fetchFn: FetchLike = fetch,
  timeoutMs = 12_000
): Promise<SourceFetchResult> {
  try {
    const res = await fetchFn(IMMUNEFI_API_URL, {
      headers: {
        "User-Agent": "web3-bounty-radar/1.0",
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      return { source: "immunefi", ok: false, items: [], error: `HTTP ${res.status}` };
    }

    const data = (await res.json()) as unknown;
    if (!Array.isArray(data)) {
      return { source: "immunefi", ok: false, items: [], error: "Unexpected payload shape" };
    }

    const items: RawBounty[] = [];
    for (const entry of data as ImmunefiItem[]) {
      if (!entry || !entry.slug || !entry.project) continue;
      const rewardUsd = typeof entry.maxBounty === "number" ? entry.maxBounty : 0;
      const minRewards = (entry.rewards ?? [])
        .map((r) => r.minReward)
        .filter((n): n is number => typeof n === "number" && n > 0);
      const minRewardUsd = minRewards.length > 0 ? Math.min(...minRewards) : undefined;

      items.push({
        id: `immunefi:${entry.slug}`,
        source: "immunefi",
        title: `${entry.project} Bug Bounty (${(entry.programType ?? ["Web3"]).join(", ")})`,
        project: entry.project,
        url: `https://immunefi.com/bug-bounty/${entry.slug}/information/`,
        repo: entry.githubUrl || undefined,
        description: typeof entry.description === "string" ? entry.description.slice(0, 500) : "",
        rewardUsd,
        minRewardUsd,
        currency: "USDC/USD",
        kycRequired: Boolean(entry.kyc),
        isPaused: Boolean(entry.isPaused),
        inviteOnly: Boolean(entry.inviteOnly),
        isAssigned: false,
        commentsCount: 0,
        assetsCount: Array.isArray(entry.assets) ? entry.assets.length : 0,
        ecosystems: Array.isArray(entry.ecosystem) ? entry.ecosystem : [],
        languages: Array.isArray(entry.language) ? entry.language : [],
        labels: Array.isArray(entry.programType) ? entry.programType : [],
        createdAt: entry.launchDate || new Date().toISOString(),
        updatedAt: entry.updatedDate || entry.launchDate || new Date().toISOString()
      });
    }

    return { source: "immunefi", ok: true, items };
  } catch (err) {
    return {
      source: "immunefi",
      ok: false,
      items: [],
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

interface GitHubIssueItem {
  id: number;
  title: string;
  html_url: string;
  repository_url?: string;
  body?: string | null;
  comments?: number;
  assignee?: unknown;
  assignees?: unknown[];
  labels?: { name?: string }[];
  created_at?: string;
  updated_at?: string;
}

function extractRepoFromUrl(repositoryUrl?: string, htmlUrl?: string): string {
  if (repositoryUrl) {
    const match = repositoryUrl.match(/repos\/([^/]+\/[^/]+)$/);
    if (match) return match[1];
  }
  if (htmlUrl) {
    const match = htmlUrl.match(/github\.com\/([^/]+\/[^/]+)\/issues/);
    if (match) return match[1];
  }
  return "unknown/repo";
}

function inferEcosystems(text: string, labels: string[]): string[] {
  const lower = `${text} ${labels.join(" ")}`.toLowerCase();
  const found: string[] = [];
  if (lower.includes("stellar") || lower.includes("soroban") || lower.includes("drips wave")) found.push("Stellar");
  if (lower.includes("base") || lower.includes("eip155:8453")) found.push("Base");
  if (lower.includes("ethereum") || lower.includes("solidity") || lower.includes("evm")) found.push("Ethereum");
  if (lower.includes("solana") || lower.includes("anchor")) found.push("Solana");
  if (lower.includes("arbitrum")) found.push("Arbitrum");
  if (lower.includes("optimism")) found.push("Optimism");
  return found.length > 0 ? found : ["Web3"];
}

function inferLanguages(text: string, labels: string[]): string[] {
  const lower = `${text} ${labels.join(" ")}`.toLowerCase();
  const found: string[] = [];
  if (lower.includes("rust") || lower.includes("soroban")) found.push("Rust");
  if (lower.includes("typescript") || lower.includes("node.js") || lower.includes("next.js")) found.push("TypeScript");
  if (lower.includes("solidity")) found.push("Solidity");
  if (lower.includes("python")) found.push("Python");
  if (lower.includes("golang") || /\bgo\b/.test(lower)) found.push("Go");
  return found;
}

async function runGitHubSearch(
  query: string,
  source: "github-wave" | "github-usdc",
  fetchFn: FetchLike,
  githubToken: string | undefined,
  timeoutMs: number
): Promise<SourceFetchResult> {
  const url = `${GITHUB_SEARCH_API}?q=${encodeURIComponent(query)}&sort=updated&order=desc&per_page=30`;
  const headers: Record<string, string> = {
    "User-Agent": "web3-bounty-radar/1.0",
    Accept: "application/vnd.github+json"
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  try {
    const res = await fetchFn(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
      return { source, ok: false, items: [], error: `HTTP ${res.status}` };
    }

    const payload = (await res.json()) as { items?: GitHubIssueItem[] };
    const rawItems = Array.isArray(payload.items) ? payload.items : [];

    const items: RawBounty[] = rawItems.map((it) => {
      const labels = (it.labels ?? [])
        .map((l) => l.name)
        .filter((n): n is string => Boolean(n));
      const body = (it.body ?? "").slice(0, 1200);
      const repo = extractRepoFromUrl(it.repository_url, it.html_url);
      const combined = `${it.title}\n${body}`;
      const rewardUsd = parseUsdRewardFromText(combined, labels);
      const isAssigned = Boolean(it.assignee) || (Array.isArray(it.assignees) && it.assignees.length > 0);

      return {
        id: `${source}:${it.id}`,
        source,
        title: it.title,
        project: repo,
        url: it.html_url,
        repo,
        description: body.slice(0, 500),
        rewardUsd,
        currency: "USDC",
        kycRequired: false,
        isPaused: false,
        inviteOnly: false,
        isAssigned,
        commentsCount: it.comments ?? 0,
        ecosystems: inferEcosystems(combined, labels),
        languages: inferLanguages(combined, labels),
        labels,
        createdAt: it.created_at || new Date().toISOString(),
        updatedAt: it.updated_at || it.created_at || new Date().toISOString()
      };
    });

    return { source, ok: true, items };
  } catch (err) {
    return {
      source,
      ok: false,
      items: [],
      error: err instanceof Error ? err.message : String(err)
    };
  }
}

export async function fetchAllSources(
  options: { fetchFn?: FetchLike; githubToken?: string; timeoutMs?: number } = {}
): Promise<SourceFetchResult[]> {
  const fetchFn = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 12_000;

  return Promise.all([
    fetchImmunefiBounties(fetchFn, timeoutMs),
    runGitHubSearch(
      '("drips wave" OR "stellar wave") is:issue is:open',
      "github-wave",
      fetchFn,
      options.githubToken,
      timeoutMs
    ),
    runGitHubSearch(
      '("USDC" OR "USD") label:bounty is:issue is:open',
      "github-usdc",
      fetchFn,
      options.githubToken,
      timeoutMs
    )
  ]);
}
