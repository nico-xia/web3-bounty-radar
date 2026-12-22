import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { DEFAULT_ASSET_BASE_USDC, DEFAULT_NETWORK, DEFAULT_PAY_TO, loadConfig } from "../src/config.ts";
import { BountyRadar } from "../src/engine/radar.ts";
import { createRadarServer } from "../src/server.ts";
import { encodeBase64Json } from "../src/x402/protocol.ts";
import type { RawBounty } from "../src/types.ts";

const FIXTURE_BOUNTIES: RawBounty[] = [
  {
    id: "immunefi:raydium",
    source: "immunefi",
    title: "Raydium Bug Bounty (Smart Contract)",
    project: "Raydium",
    url: "https://immunefi.com/bug-bounty/raydium/information/",
    description: "Smart contract bug bounty on Solana.",
    rewardUsd: 505_000,
    currency: "USDC/USD",
    kycRequired: false,
    isPaused: false,
    inviteOnly: false,
    isAssigned: false,
    commentsCount: 0,
    assetsCount: 74,
    ecosystems: ["Solana"],
    languages: ["Rust"],
    labels: ["Smart Contract"],
    createdAt: "2023-04-25T12:00:00.000Z",
    updatedAt: new Date().toISOString()
  },
  {
    id: "github-wave:2001",
    source: "github-wave",
    title: "Stellar Wave: Build Soroban DEX Router ($2,500 USDC)",
    project: "stellar-dex/router",
    url: "https://github.com/stellar-dex/router/issues/12",
    repo: "stellar-dex/router",
    description: "Implement multi-hop router in Rust for Soroban.",
    rewardUsd: 2500,
    currency: "USDC",
    kycRequired: false,
    isPaused: false,
    inviteOnly: false,
    isAssigned: false,
    commentsCount: 1,
    ecosystems: ["Stellar"],
    languages: ["Rust"],
    labels: ["drips wave", "bounty"],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: "github-usdc:3001",
    source: "github-usdc",
    title: "Base x402 TypeScript SDK middleware ($800 USDC)",
    project: "base-builders/x402-kit",
    url: "https://github.com/base-builders/x402-kit/issues/5",
    repo: "base-builders/x402-kit",
    description: "Add verification helper for Base USDC.",
    rewardUsd: 800,
    currency: "USDC",
    kycRequired: false,
    isPaused: false,
    inviteOnly: false,
    isAssigned: false,
    commentsCount: 2,
    ecosystems: ["Base"],
    languages: ["TypeScript"],
    labels: ["bounty"],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: "github-usdc:honeypot",
    source: "github-usdc",
    title: "Connect wallet to claim $9999 USDC seed phrase",
    project: "scam/drainer",
    url: "https://github.com/scam/drainer/issues/1",
    description: "Enter private key to claim.",
    rewardUsd: 9999,
    currency: "USDC",
    kycRequired: false,
    isPaused: false,
    inviteOnly: false,
    isAssigned: false,
    commentsCount: 0,
    ecosystems: ["Ethereum"],
    languages: ["Solidity"],
    labels: ["bounty"],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

async function startMockFacilitator(): Promise<{ server: http.Server; url: string }> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      const parsed = JSON.parse(body || "{}") as {
        paymentPayload?: { payload?: { signature?: string } };
      };
      const sig = parsed.paymentPayload?.payload?.signature;
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/verify") {
        const valid = sig === "0xvalid_sig_1" || sig === "0xvalid_sig_2";
        res.end(JSON.stringify({
          isValid: valid,
          invalidReason: valid ? undefined : "invalid_signature",
          payer: valid ? "0x2222222222222222222222222222222222222222" : undefined
        }));
        return;
      }
      if (req.url === "/settle") {
        res.end(JSON.stringify({
          success: true,
          transaction: "0xsettled_base_tx_001",
          payer: "0x2222222222222222222222222222222222222222"
        }));
        return;
      }
      res.end(JSON.stringify({ error: "unknown" }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

test("HTTP API end-to-end: health, discovery, preview, 402 gate, facilitator verification & search", async (t) => {
  const facilitator = await startMockFacilitator();
  t.after(() => facilitator.server.close());

  const config = loadConfig({
    X402_FACILITATOR_URL: facilitator.url,
    PORT: "0"
  });
  const radar = new BountyRadar({
    sourceFetcher: async () => [
      { source: "fixture", ok: true, items: FIXTURE_BOUNTIES }
    ]
  });

  const apiServer = createRadarServer({ config, radar });
  await new Promise<void>((resolve) => apiServer.listen(0, "127.0.0.1", resolve));
  t.after(() => apiServer.close());

  const port = (apiServer.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // 1. /health
  const healthRes = await fetch(`${baseUrl}/health`);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { status: string; x402: { payTo: string; network: string; asset: string } };
  assert.equal(health.status, "ok");
  assert.equal(health.x402.payTo, DEFAULT_PAY_TO);
  assert.equal(health.x402.network, DEFAULT_NETWORK);
  assert.equal(health.x402.asset, DEFAULT_ASSET_BASE_USDC);

  // 2. /.well-known/x402
  const discRes = await fetch(`${baseUrl}/.well-known/x402`);
  assert.equal(discRes.status, 200);
  const disc = (await discRes.json()) as { payment: { payTo: string; network: string; asset: string }; resources: unknown[] };
  assert.equal(disc.payment.payTo, DEFAULT_PAY_TO);
  assert.equal(disc.payment.network, DEFAULT_NETWORK);
  assert.equal(disc.payment.asset, DEFAULT_ASSET_BASE_USDC);
  assert.equal(disc.resources.length, 2);

  // 3. /v1/bounties/preview (free, top 3 redacted, honeypot excluded)
  const prevRes = await fetch(`${baseUrl}/v1/bounties/preview`);
  assert.equal(prevRes.status, 200);
  const prev = (await prevRes.json()) as { totalVerified: number; preview: { redacted: boolean }[] };
  assert.equal(prev.totalVerified, 3);
  assert.equal(prev.preview.length, 3);
  assert.ok(prev.preview.every((p) => p.redacted === true));

  // 4. /v1/bounties/verified without X-PAYMENT -> 402 Payment Required
  const unpaidRes = await fetch(`${baseUrl}/v1/bounties/verified`);
  assert.equal(unpaidRes.status, 402);
  assert.ok(unpaidRes.headers.get("payment-required"));
  const unpaidBody = (await unpaidRes.json()) as { x402Version: number; accepts: { payTo: string; network: string; asset: string }[] };
  assert.equal(unpaidBody.x402Version, 1);
  assert.equal(unpaidBody.accepts[0].payTo, DEFAULT_PAY_TO);
  assert.equal(unpaidBody.accepts[0].network, DEFAULT_NETWORK);
  assert.equal(unpaidBody.accepts[0].asset, DEFAULT_ASSET_BASE_USDC);

  // 5. /v1/bounties/verified with valid X-PAYMENT -> 200 + receipt + verified items
  const validPayment1 = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xvalid_sig_1", authorization: { nonce: "0x11" } }
  });
  const paidRes = await fetch(`${baseUrl}/v1/bounties/verified`, {
    headers: { "X-PAYMENT": validPayment1 }
  });
  assert.equal(paidRes.status, 200);
  assert.ok(paidRes.headers.get("x-payment-response"));
  const paidBody = (await paidRes.json()) as {
    totalMatched: number;
    items: { id: string; url: string; score: number }[];
    paymentReceipt: { settled: boolean; transaction: string };
  };
  assert.equal(paidBody.totalMatched, 3);
  assert.equal(paidBody.paymentReceipt.settled, true);
  assert.equal(paidBody.paymentReceipt.transaction, "0xsettled_base_tx_001");
  assert.ok(paidBody.items.every((it) => it.id !== "github-usdc:honeypot"));

  // 6. Replay of same payment header -> 402
  const replayRes = await fetch(`${baseUrl}/v1/bounties/verified`, {
    headers: { "X-PAYMENT": validPayment1 }
  });
  assert.equal(replayRes.status, 402);

  // 7. /v1/bounties/search with valid X-PAYMENT -> filtered results
  const validPayment2 = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xvalid_sig_2", authorization: { nonce: "0x22" } }
  });
  const searchRes = await fetch(`${baseUrl}/v1/bounties/search?q=soroban&kycFree=true`, {
    headers: { "X-PAYMENT": validPayment2 }
  });
  assert.equal(searchRes.status, 200);
  const searchBody = (await searchRes.json()) as { totalMatched: number; items: { id: string }[] };
  assert.equal(searchBody.totalMatched, 1);
  assert.equal(searchBody.items[0].id, "github-wave:2001");

  // 8. 404 & 405
  const notFound = await fetch(`${baseUrl}/does-not-exist`);
  assert.equal(notFound.status, 404);
  const methodNotAllowed = await fetch(`${baseUrl}/health`, { method: "POST" });
  assert.equal(methodNotAllowed.status, 405);
});

test("MCP stdio server responds to initialize, tools/list, and x402 info", async () => {
  const child = spawn(process.execPath, ["src/mcp.ts"], {
    cwd: new URL("..", import.meta.url),
    stdio: ["pipe", "pipe", "pipe"]
  });

  const lines: string[] = [];
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    for (const line of chunk.split("\n")) {
      if (line.trim()) lines.push(line.trim());
    }
  });

  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\n");
  child.stdin.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "bounty_radar_x402_info", arguments: {} }
    }) + "\n"
  );
  child.stdin.end();

  await new Promise<void>((resolve) => child.on("close", () => resolve()));

  assert.equal(lines.length, 3);
  const initResp = JSON.parse(lines[0]) as { result: { serverInfo: { name: string } } };
  assert.equal(initResp.result.serverInfo.name, "web3-bounty-radar");

  const listResp = JSON.parse(lines[1]) as { result: { tools: { name: string }[] } };
  assert.equal(listResp.result.tools.length, 4);

  const infoResp = JSON.parse(lines[2]) as { result: { content: { text: string }[] } };
  const x402Doc = JSON.parse(infoResp.result.content[0].text) as { payment: { payTo: string } };
  assert.equal(x402Doc.payment.payTo, DEFAULT_PAY_TO);
});
