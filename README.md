# web3-bounty-radar

KYC-free, zero-dependency, **x402-monetized** Web3 & OSS bounty intelligence API and MCP server (stdio + Streamable HTTP).

Aggregates live **Immunefi** bug bounties and **GitHub USDC / Stellar (Drips) Wave** bounties in real time, automatically filters out **high-competition**, **no-budget**, **stale**, **paused**, and **honeypot/scam** listings, and serves structured scored JSON — monetized per request via HTTP `402 Payment Required` (**Base USDC** directly to an EVM wallet, no KYC, no Stripe, no API key signup).

Ready out of the box for **Coinbase CDP x402 Bazaar / Agentic Market**, **x402scan**, **Official MCP Registry**, and **Smithery**.

## Payment & Settlement (x402 on Base)

| Parameter | Mainnet (Production / CDP Facilitator) | Testnet (Base Sepolia / Local Dev) |
| --- | --- | --- |
| Protocol | [x402](https://x402.org) (`scheme: "exact"`) | [x402](https://x402.org) (`scheme: "exact"`) |
| Network | Base Mainnet (`eip155:8453`) | Base Sepolia (`eip155:84532`) |
| Asset | Base USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) | Base Sepolia USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`) |
| Facilitator | `https://api.cdp.coinbase.com/platform/v2/x402` (CDP) | `https://x402.org/facilitator` (testnet only) |
| PayTo | `0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc` | `0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc` |
| Discovery | `GET /.well-known/x402` & `GET /openapi.json` | `GET /.well-known/x402` & `GET /openapi.json` |

> **Important**: `https://x402.org/facilitator` only supports testnets (`eip155:84532` Base Sepolia / Solana Devnet). Mainnet USDC settlement and automatic **Agentic Market / x402 Bazaar** indexing require the **Coinbase CDP Facilitator** (`https://api.cdp.coinbase.com/platform/v2/x402`, 1,000 free mainnet settlements/month).

## Endpoints

| Endpoint | Access | Price | Description |
| --- | --- | --- | --- |
| `GET /health` | Free | — | Service status, uptime, cache metrics, and x402 facilitator metadata |
| `GET /.well-known/x402` | Free | — | Standard x402 discovery document with `extensions.bazaar` schemas & examples |
| `GET /openapi.json` | Free | — | Full **OpenAPI 3.1** specification for automatic **x402scan** registration |
| `GET /.well-known/mcp/server-card.json` | Free | — | Static MCP Server Card for registry & directory discovery |
| `POST /mcp` | Free / x402 per tool | — | **Streamable HTTP MCP** (JSON-RPC 2.0) exposing all 4 radar tools |
| `GET /v1/bounties/preview` | Free | — | Top 3 redacted/desensitized high-score bounties (lead-gen funnel) |
| `GET /v1/bounties/verified` | **x402 Paid** | `$0.05 USDC` (`50000` atomic) | Full verified, deduplicated, scored bounty feed (`402` includes `extensions.bazaar`) |
| `GET /v1/bounties/search` | **x402 Paid** | `$0.02 USDC` (`20000` atomic) | Filtered search (`q`, `source`, `ecosystem`, `language`, `minReward`, `minScore`, `kycFree`, `limit`) |

### x402 Request Flow

1. Client calls `GET /v1/bounties/verified` without `X-PAYMENT`.
2. Server responds `HTTP 402 Payment Required` with `accepts: [PaymentRequirements]`, `extensions.bazaar` (JSON Schema Draft 2020-12 + realistic input/output examples), and base64-encoded `PAYMENT-REQUIRED` header.
3. Client (or x402-enabled AI agent) signs a Base USDC transfer authorization and retries with `X-PAYMENT: <base64-payload>` (or `PAYMENT-SIGNATURE`).
4. Server verifies & settles via the configured x402 Facilitator (`X402_FACILITATOR_URL`), blocks replay, and returns `200 OK` with `X-PAYMENT-RESPONSE` settlement receipt + full intelligence JSON.

## Core Scoring & Anti-Noise Engine

Every ingested bounty passes deterministic filters before scoring:

- **Paused / Invite-Only Rejection**: drops paused Immunefi programs and invite-only scopes.
- **No-Budget Rejection**: drops `$0` rewards and unpaid / volunteer / exposure-only issues.
- **Honeypot Detection**: rejects seed-phrase/private-key phishing, upfront-deposit scams, wallet-drainer lures, and unrealistic unescrowed GitHub rewards (`>$500k`).
- **High-Competition Rejection**: rejects GitHub issues that are already assigned, have `>= 15` comments, `>= 8` applicants, or are stale (`> 180` days).
- **Canonical Deduplication**: deduplicates across sources by normalized URL/fingerprint, keeping the highest-scored record.
- **0–100 Structured Score**: `rewardScore (0-35)` + `freshnessScore (0-20)` + `competitionScore (0-20)` + `trustScore (0-15)` + `kycFreeBonus (0-10)` mapped to tiers `S / A / B / C`.

## Quickstart (Node.js 24+)

Zero external runtime dependencies — runs directly with Node.js 24 native TypeScript support:

```bash
cp .env.example .env
npm start
```

Verify all discovery and 402 endpoints locally:

```bash
curl -s http://localhost:8787/health
curl -s http://localhost:8787/.well-known/x402
curl -s http://localhost:8787/openapi.json
curl -s http://localhost:8787/.well-known/mcp/server-card.json
curl -s http://localhost:8787/v1/bounties/preview
curl -i http://localhost:8787/v1/bounties/verified   # HTTP 402 + extensions.bazaar
```

## MCP Server (stdio + Streamable HTTP)

Exposed MCP tools (identical across stdio and `POST /mcp`):
- `bounty_radar_preview` (free top-3 redacted preview)
- `bounty_radar_x402_info` (x402 discovery, Bazaar schemas & Base USDC pricing)
- `bounty_radar_verified` (x402-gated full feed)
- `bounty_radar_search` (x402-gated filtered search)

Run over **stdio**:

```bash
npm run mcp
```

Call over **Streamable HTTP (`POST /mcp`)**:

```bash
curl -s -X POST http://localhost:8787/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## One-Click Deployment & Directory Registration

The routing layer (`src/fetch-handler.ts`) is 100% pure Web Fetch API (`handleFetchRequest(request, env)`) with zero Node-only runtime dependencies, so you can deploy to public HTTPS edge networks in under 1 minute at **$0/month**.

### 1A. 1-Minute Zero-Cost Deploy to Cloudflare Workers (Recommended)

Pre-configured via `wrangler.toml` and `src/worker.ts`:

```bash
# 1. Authenticate with Cloudflare (free tier: 100,000 requests/day)
npx wrangler login

# 2. (Optional) Configure production CDP Mainnet & GitHub secrets
npx wrangler secret put CDP_API_KEY_ID
npx wrangler secret put CDP_API_KEY_SECRET
npx wrangler secret put GITHUB_TOKEN

# 3. Deploy to public HTTPS edge (*.workers.dev)
npx wrangler deploy
```

Local edge emulation before deploying:

```bash
npx wrangler dev
```

### 1B. 1-Minute Zero-Cost Deploy to Vercel

Pre-configured via `vercel.json` and `api/index.ts` (Web Fetch API handler):

```bash
# 1. Link & deploy to public HTTPS (*.vercel.app)
npx vercel --prod

# 2. (Optional) Add production environment secrets
npx vercel env add CDP_API_KEY_ID production
npx vercel env add CDP_API_KEY_SECRET production
npx vercel env add GITHUB_TOKEN production
```

### 1C. Self-Host via Docker / Fly.io / Railway / Render

```bash
docker build -t web3-bounty-radar .
docker run -p 8787:8787 --env-file .env web3-bounty-radar
```

Set `PUBLIC_BASE_URL=https://<your-domain>`, `X402_NETWORK=eip155:8453`, `X402_FACILITATOR_URL=https://api.cdp.coinbase.com/platform/v2/x402`, and your `CDP_API_KEY_ID` / `CDP_API_KEY_SECRET` (from [portal.cdp.coinbase.com](https://portal.cdp.coinbase.com)).

### 2. Validate & Auto-List on Coinbase CDP x402 Bazaar / Agentic Market

No manual form is required. Validate your public endpoints, then execute one real Base Mainnet USDC settlement per route:

```bash
curl -s -X POST https://api.cdp.coinbase.com/platform/v2/x402/validate \
  -H "Content-Type: application/json" \
  -d '{"resource":"https://<your-domain>/v1/bounties/verified","method":"GET"}'

curl -s -X POST https://api.cdp.coinbase.com/platform/v2/x402/validate \
  -H "Content-Type: application/json" \
  -d '{"resource":"https://<your-domain>/v1/bounties/search","method":"GET"}'
```

Once `valid: true` and `simulation.outcome === "accepted"`, make 1 paid Base Mainnet USDC request to each endpoint (`$0.07 USDC` total) through the CDP Facilitator. Your service is automatically indexed on [agentic.market](https://agentic.market) within ~15 minutes.

### 3. Register on x402scan (Free)

`GET /openapi.json` enables automatic origin discovery and endpoint indexing on [x402scan.com](https://www.x402scan.com):

```bash
curl -s -X POST https://www.x402scan.com/api/x402/registry/register-origin \
  -H "Content-Type: application/json" \
  -d '{"origin":"https://<your-domain>"}'
```

### 4. Publish to Official MCP Registry & Smithery

Update `remotes[0].url` in `server.json` to your deployed `https://<your-domain>/mcp`, then publish:

```bash
# Official MCP Registry (uses server.json + GitHub namespace auth)
mcp-publisher login github
mcp-publisher publish

# Smithery (auto-discovers /.well-known/mcp/server-card.json and POST /mcp)
smithery mcp publish "https://<your-domain>/mcp"
```

## Testing

```bash
npm test
```

## License

MIT
