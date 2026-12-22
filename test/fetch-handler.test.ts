import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSET_BASE_USDC, DEFAULT_NETWORK, DEFAULT_PAY_TO } from "../src/config.ts";
import { BountyRadar } from "../src/engine/radar.ts";
import { handleFetchRequest } from "../src/fetch-handler.ts";
import worker from "../src/worker.ts";
import vercelApi, { GET as vercelGet, OPTIONS as vercelOptions, POST as vercelPost } from "../api/index.ts";
import { encodeBase64Json, PaymentReplayCache } from "../src/x402/protocol.ts";
import type { FetchLike, RawBounty } from "../src/types.ts";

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

function createMockFacilitatorFetch(): FetchLike {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      paymentPayload?: { payload?: { signature?: string } };
    };
    const sig = body.paymentPayload?.payload?.signature;

    if (url.endsWith("/verify")) {
      const valid = sig === "0xedge_valid_1" || sig === "0xedge_valid_2" || sig === "0xedge_valid_mcp";
      return new Response(
        JSON.stringify({
          isValid: valid,
          invalidReason: valid ? undefined : "invalid_signature",
          payer: valid ? "0x3333333333333333333333333333333333333333" : undefined
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    if (url.endsWith("/settle")) {
      return new Response(
        JSON.stringify({
          success: true,
          transaction: "0xedge_base_tx_001",
          payer: "0x3333333333333333333333333333333333333333"
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response("Not Found", { status: 404 });
  };
}

function createFixtureRadar(): BountyRadar {
  return new BountyRadar({
    sourceFetcher: async () => [{ source: "immunefi", ok: true, items: FIXTURE_BOUNTIES }]
  });
}

test("handleFetchRequest serves /health, /.well-known/x402, /openapi.json, /v1/bounties/preview, /v1/bounties/verified (402 + paid), and POST /mcp", async () => {
  const env = {
    X402_FACILITATOR_URL: "https://facilitator.edge.test",
    PAY_TO_ADDRESS: DEFAULT_PAY_TO
  };
  const options = {
    radar: createFixtureRadar(),
    fetchFn: createMockFacilitatorFetch(),
    replayCache: new PaymentReplayCache()
  };
  const origin = "https://radar.edge.workers.dev";

  // 1. CORS preflight
  const preflight = await handleFetchRequest(new Request(`${origin}/v1/bounties/verified`, { method: "OPTIONS" }), env, options);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");

  // 2. GET /health
  const healthRes = await handleFetchRequest(new Request(`${origin}/health`), env, options);
  assert.equal(healthRes.status, 200);
  const health = (await healthRes.json()) as { status: string; service: string; x402: { network: string; payTo: string } };
  assert.equal(health.status, "ok");
  assert.equal(health.service, "web3-bounty-radar");
  assert.equal(health.x402.network, DEFAULT_NETWORK);
  assert.equal(health.x402.payTo, DEFAULT_PAY_TO);

  // 3. GET /.well-known/x402
  const x402Res = await handleFetchRequest(new Request(`${origin}/.well-known/x402`), env, options);
  assert.equal(x402Res.status, 200);
  const x402Doc = (await x402Res.json()) as {
    x402Version: number;
    service: { openapiUrl: string; mcpEndpoint: string };
    payment: { payTo: string; asset: string; network: string };
    resources: { path: string; extensions?: { bazaar?: { info?: unknown; schema?: unknown } } }[];
  };
  assert.equal(x402Doc.x402Version, 1);
  assert.equal(x402Doc.service.openapiUrl, `${origin}/openapi.json`);
  assert.equal(x402Doc.service.mcpEndpoint, `${origin}/mcp`);
  assert.equal(x402Doc.payment.payTo, DEFAULT_PAY_TO);
  assert.equal(x402Doc.payment.asset, DEFAULT_ASSET_BASE_USDC);
  assert.equal(x402Doc.resources.length, 2);
  assert.ok(x402Doc.resources[0].extensions?.bazaar?.schema);

  // 4. GET /openapi.json
  const openapiRes = await handleFetchRequest(new Request(`${origin}/openapi.json`), env, options);
  assert.equal(openapiRes.status, 200);
  const openapi = (await openapiRes.json()) as {
    openapi: string;
    servers: { url: string }[];
    paths: Record<string, unknown>;
  };
  assert.equal(openapi.openapi, "3.1.0");
  assert.equal(openapi.servers[0].url, origin);
  assert.ok(openapi.paths["/v1/bounties/verified"]);
  assert.ok(openapi.paths["/v1/bounties/search"]);

  // 5. GET /v1/bounties/preview
  const previewRes = await handleFetchRequest(new Request(`${origin}/v1/bounties/preview`), env, options);
  assert.equal(previewRes.status, 200);
  const preview = (await previewRes.json()) as {
    totalVerified: number;
    preview: { redacted: boolean; url?: string }[];
    upgrade: { verifiedEndpoint: string; payTo: string };
  };
  assert.equal(preview.totalVerified, 2);
  assert.equal(preview.preview.length, 2);
  assert.equal(preview.preview[0].redacted, true);
  assert.equal("url" in preview.preview[0], false);
  assert.equal(preview.upgrade.verifiedEndpoint, `${origin}/v1/bounties/verified`);

  // 6. GET /v1/bounties/verified without X-PAYMENT -> HTTP 402
  const unpaidRes = await handleFetchRequest(new Request(`${origin}/v1/bounties/verified`), env, options);
  assert.equal(unpaidRes.status, 402);
  const paymentRequiredHeader = unpaidRes.headers.get("payment-required");
  assert.ok(paymentRequiredHeader);
  const unpaidBody = (await unpaidRes.json()) as {
    x402Version: number;
    accepts: { payTo: string; network: string; maxAmountRequired: string; resource: string }[];
    extensions?: { bazaar?: { info?: { input?: { method?: string } } } };
  };
  assert.equal(unpaidBody.x402Version, 1);
  assert.equal(unpaidBody.accepts[0].payTo, DEFAULT_PAY_TO);
  assert.equal(unpaidBody.accepts[0].network, DEFAULT_NETWORK);
  assert.equal(unpaidBody.accepts[0].maxAmountRequired, "50000");
  assert.equal(unpaidBody.accepts[0].resource, `${origin}/v1/bounties/verified`);
  assert.equal(unpaidBody.extensions?.bazaar?.info?.input?.method, "GET");

  // 7. GET /v1/bounties/verified with valid X-PAYMENT -> HTTP 200
  const validPayment = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: DEFAULT_NETWORK,
    payload: { signature: "0xedge_valid_1", authorization: { nonce: "0xedge_nonce_1" } }
  });
  const paidRes = await handleFetchRequest(
    new Request(`${origin}/v1/bounties/verified`, { headers: { "X-PAYMENT": validPayment } }),
    env,
    options
  );
  assert.equal(paidRes.status, 200);
  assert.ok(paidRes.headers.get("x-payment-response"));
  const paidBody = (await paidRes.json()) as {
    totalMatched: number;
    items: { id: string; url: string }[];
    paymentReceipt: { success: boolean; settled: boolean; transaction: string; payer: string };
  };
  assert.equal(paidBody.totalMatched, 2);
  assert.equal(paidBody.items.some((b) => b.id.includes("honeypot")), false);
  assert.equal(paidBody.paymentReceipt.success, true);
  assert.equal(paidBody.paymentReceipt.settled, true);
  assert.equal(paidBody.paymentReceipt.transaction, "0xedge_base_tx_001");

  // 8. Replay protection -> HTTP 402
  const replayRes = await handleFetchRequest(
    new Request(`${origin}/v1/bounties/verified`, { headers: { "X-PAYMENT": validPayment } }),
    env,
    options
  );
  assert.equal(replayRes.status, 402);

  // 9. GET /v1/bounties/search with valid X-PAYMENT -> HTTP 200 filtered
  const searchPayment = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: DEFAULT_NETWORK,
    payload: { signature: "0xedge_valid_2", authorization: { nonce: "0xedge_nonce_2" } }
  });
  const searchRes = await handleFetchRequest(
    new Request(`${origin}/v1/bounties/search?q=Soroban&kycFree=true`, {
      headers: { "PAYMENT-SIGNATURE": searchPayment }
    }),
    env,
    options
  );
  assert.equal(searchRes.status, 200);
  const searchBody = (await searchRes.json()) as { totalMatched: number; items: { id: string }[] };
  assert.equal(searchBody.totalMatched, 1);
  assert.equal(searchBody.items[0].id, "github-wave:2001");

  // 10. POST /mcp JSON-RPC 2.0 (initialize, notification, tools/list, tools/call)
  const mcpInit = await handleFetchRequest(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    }),
    env,
    options
  );
  assert.equal(mcpInit.status, 200);
  assert.ok(mcpInit.headers.get("mcp-protocol-version"));
  const initJson = (await mcpInit.json()) as { result: { serverInfo: { name: string } } };
  assert.equal(initJson.result.serverInfo.name, "web3-bounty-radar");

  const mcpNotif = await handleFetchRequest(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
    }),
    env,
    options
  );
  assert.equal(mcpNotif.status, 202);

  const mcpTools = await handleFetchRequest(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    }),
    env,
    options
  );
  assert.equal(mcpTools.status, 200);
  const toolsJson = (await mcpTools.json()) as { result: { tools: { name: string }[] } };
  assert.equal(toolsJson.result.tools.length, 4);

  const mcpPayment = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: DEFAULT_NETWORK,
    payload: { signature: "0xedge_valid_mcp", authorization: { nonce: "0xedge_nonce_mcp" } }
  });
  const mcpCall = await handleFetchRequest(
    new Request(`${origin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "bounty_radar_verified", arguments: { x_payment: mcpPayment } }
      })
    }),
    env,
    options
  );
  assert.equal(mcpCall.status, 200);
  const mcpCallJson = (await mcpCall.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  assert.equal(Boolean(mcpCallJson.result.isError), false);
  const toolPayload = JSON.parse(mcpCallJson.result.content[0].text) as { totalMatched: number; paymentReceipt: { settled: boolean } };
  assert.equal(toolPayload.totalMatched, 2);
  assert.equal(toolPayload.paymentReceipt.settled, true);
});

test("Cloudflare Worker (src/worker.ts) and Vercel (api/index.ts) entrypoints expose Web Fetch handlers", async () => {
  const workerOrigin = "https://web3-bounty-radar.example.workers.dev";
  const workerHealth = await worker.fetch(new Request(`${workerOrigin}/health`), {
    PAY_TO_ADDRESS: DEFAULT_PAY_TO
  });
  assert.equal(workerHealth.status, 200);
  const workerHealthJson = (await workerHealth.json()) as { status: string; x402: { payTo: string } };
  assert.equal(workerHealthJson.status, "ok");
  assert.equal(workerHealthJson.x402.payTo, DEFAULT_PAY_TO);

  const worker402 = await worker.fetch(new Request(`${workerOrigin}/v1/bounties/verified`), {});
  assert.equal(worker402.status, 402);
  assert.ok(worker402.headers.get("payment-required"));

  const vercelOrigin = "https://web3-bounty-radar.vercel.app";
  const vercelHealth = await vercelGet(new Request(`${vercelOrigin}/health`));
  assert.equal(vercelHealth.status, 200);

  const vercelCors = await vercelOptions(new Request(`${vercelOrigin}/mcp`, { method: "OPTIONS" }));
  assert.equal(vercelCors.status, 204);

  const vercelMcp = await vercelPost(
    new Request(`${vercelOrigin}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/list", params: {} })
    })
  );
  assert.equal(vercelMcp.status, 200);
  const vercelMcpJson = (await vercelMcp.json()) as { result: { tools: unknown[] } };
  assert.equal(vercelMcpJson.result.tools.length, 4);

  const vercelDefaultX402 = await vercelApi.fetch(new Request(`${vercelOrigin}/.well-known/x402`));
  assert.equal(vercelDefaultX402.status, 200);
  const vercelX402Json = (await vercelDefaultX402.json()) as { service: { openapiUrl: string } };
  assert.equal(vercelX402Json.service.openapiUrl, `${vercelOrigin}/openapi.json`);
});
