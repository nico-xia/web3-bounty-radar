# web3-bounty-radar

KYC-free, zero-dependency, **x402-monetized** Web3 & OSS bounty intelligence API and MCP server.

Aggregates live **Immunefi** bug bounties and **GitHub USDC / Stellar (Drips) Wave** bounties in real time, automatically filters out **high-competition**, **no-budget**, **stale**, **paused**, and **honeypot/scam** listings, and serves structured scored JSON — monetized per request via HTTP `402 Payment Required` (**Base USDC** directly to an EVM wallet, no KYC, no Stripe, no API key signup).

## Payment & Settlement (x402 on Base)

| Parameter | Value |
| --- | --- |
| Protocol | [x402](https://x402.org) (`scheme: "exact"`) |
| Network | Base Mainnet (`eip155:8453`) |
| Asset | Base USDC (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`) |
| PayTo | `0x681fe2a52ecee7291c06fc95ee4a0a6dbf625cbc` |
| Discovery | `GET /.well-known/x402` |

## Endpoints

| Endpoint | Access | Price | Description |
| --- | --- | --- | --- |
| `GET /health` | Free | — | Service status, uptime, cache metrics, and x402 wallet metadata |
| `GET /.well-known/x402` | Free | — | Standard x402 payment discovery document & resource pricing |
| `GET /v1/bounties/preview` | Free | — | Top 3 redacted/desensitized high-score bounties (lead-gen funnel) |
| `GET /v1/bounties/verified` | **x402 Paid** | `$0.05 USDC` (`50000` atomic) | Full verified, deduplicated, scored bounty feed with direct URLs & breakdowns |
| `GET /v1/bounties/search` | **x402 Paid** | `$0.02 USDC` (`20000` atomic) | Filtered search (`q`, `source`, `ecosystem`, `language`, `minReward`, `minScore`, `kycFree`, `limit`) |

### x402 Request Flow

1. Client calls `GET /v1/bounties/verified` without `X-PAYMENT`.
2. Server responds `HTTP 402 Payment Required` with `accepts: [PaymentRequirements]` in JSON body and base64-encoded `PAYMENT-REQUIRED` header.
3. Client (or x402-enabled AI agent) signs a Base USDC transfer authorization and retries with `X-PAYMENT: <base64-payload>`.
4. Server verifies & settles via the configured x402 Facilitator (`X402_FACILITATOR_URL`), protects against replay, and returns `200 OK` with `X-PAYMENT-RESPONSE` settlement receipt + full intelligence JSON.

## Core Scoring & Anti-Noise Engine

Every ingested bounty is passed through deterministic filters before scoring:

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

Test free endpoints:

```bash
curl -s http://localhost:8787/health
curl -s http://localhost:8787/.well-known/x402
curl -s http://localhost:8787/v1/bounties/preview
curl -i http://localhost:8787/v1/bounties/verified   # returns HTTP 402 + paymentRequirements
```

## MCP Server (for AI Agents)

Run the stdio MCP server:

```bash
npm run mcp
```

Exposed MCP tools:
- `bounty_radar_preview` (free top-3 redacted preview)
- `bounty_radar_x402_info` (x402 discovery & Base USDC pricing)
- `bounty_radar_verified` (x402-gated full feed)
- `bounty_radar_search` (x402-gated filtered search)

## Docker Deployment

```bash
docker build -t web3-bounty-radar .
docker run -p 8787:8787 --env-file .env.example web3-bounty-radar
```

## Testing

```bash
npm test
```

## License

MIT
