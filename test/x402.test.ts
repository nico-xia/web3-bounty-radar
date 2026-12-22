import test from "node:test";
import assert from "node:assert/strict";
import {
  CDP_MAINNET_FACILITATOR_URL,
  DEFAULT_ASSET_BASE_USDC,
  DEFAULT_NETWORK,
  DEFAULT_PAY_TO,
  loadConfig,
  TESTNET_ASSET_BASE_SEPOLIA_USDC,
  TESTNET_FACILITATOR_URL,
  TESTNET_NETWORK
} from "../src/config.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  encodeBase64Json,
  parsePaymentHeader,
  PaymentReplayCache,
  verifyAndSettlePayment
} from "../src/x402/protocol.ts";

const baseConfig = loadConfig({
  PUBLIC_BASE_URL: "https://radar.example.com",
  X402_FACILITATOR_URL: "https://facilitator.test"
});

test("loadConfig defaults to Base Mainnet CDP Facilitator and supports Base Sepolia testnet preset", () => {
  const mainnet = loadConfig({});
  assert.equal(mainnet.network, DEFAULT_NETWORK);
  assert.equal(mainnet.networkAlias, "base");
  assert.equal(mainnet.chainId, 8453);
  assert.equal(mainnet.asset, DEFAULT_ASSET_BASE_USDC);
  assert.equal(mainnet.facilitatorUrl, CDP_MAINNET_FACILITATOR_URL);

  const testnet = loadConfig({ X402_NETWORK: TESTNET_NETWORK });
  assert.equal(testnet.network, TESTNET_NETWORK);
  assert.equal(testnet.networkAlias, "base-sepolia");
  assert.equal(testnet.chainId, 84532);
  assert.equal(testnet.asset, TESTNET_ASSET_BASE_SEPOLIA_USDC);
  assert.equal(testnet.facilitatorUrl, TESTNET_FACILITATOR_URL);
});

test("buildDiscoveryDocument advertises Base USDC, payTo wallet, OpenAPI, MCP, and extensions.bazaar", () => {
  const doc = buildDiscoveryDocument(baseConfig);
  assert.equal(doc.x402Version, 1);
  assert.equal(doc.payment.payTo, DEFAULT_PAY_TO);
  assert.equal(doc.payment.network, DEFAULT_NETWORK);
  assert.equal(doc.payment.asset, DEFAULT_ASSET_BASE_USDC);
  assert.equal(doc.service.openapiUrl, "https://radar.example.com/openapi.json");
  assert.equal(doc.service.mcpEndpoint, "https://radar.example.com/mcp");
  assert.equal(doc.service.mcpServerCardUrl, "https://radar.example.com/.well-known/mcp/server-card.json");
  assert.equal(doc.resources.length, 2);
  assert.equal(doc.resources[0].path, "/v1/bounties/verified");
  assert.equal(doc.resources[1].path, "/v1/bounties/search");

  for (const res of doc.resources) {
    assert.ok(res.extensions?.bazaar);
    assert.equal(res.extensions.bazaar.info.input.type, "http");
    assert.equal(res.extensions.bazaar.info.input.method, "GET");
    assert.equal(res.extensions.bazaar.info.output.type, "json");
    assert.ok(res.extensions.bazaar.info.output.example);
    assert.equal(res.extensions.bazaar.schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    assert.ok(res.description.length <= 500);
  }
});

test("build402Body includes resource metadata and extensions.bazaar when provided", () => {
  const reqs = buildPaymentRequirements(
    baseConfig,
    "https://radar.example.com/v1/bounties/search",
    "20000",
    "Filtered search"
  );
  const body = build402Body(reqs, "X-PAYMENT header is required", { bazaar: buildBazaarExtension("search") });
  assert.equal(body.x402Version, 1);
  assert.equal(body.resource.url, "https://radar.example.com/v1/bounties/search");
  assert.ok(body.extensions?.bazaar);
  assert.equal(body.extensions?.bazaar.info.input.queryParams?.q, "solidity");
});

test("parsePaymentHeader validates base64 JSON and rejects invalid payloads", () => {
  const valid = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xabc", authorization: { nonce: "0x1" } }
  });
  const parsed = parsePaymentHeader(valid);
  assert.equal(parsed.ok, true);

  const badScheme = parsePaymentHeader(encodeBase64Json({ scheme: "upto", network: "eip155:8453", payload: {} }));
  assert.equal(badScheme.ok, false);

  const malformed = parsePaymentHeader("not-valid-base64!!!");
  assert.equal(malformed.ok, false);
});

test("verifyAndSettlePayment verifies via facilitator, settles, and blocks replay", async () => {
  const reqs = buildPaymentRequirements(
    baseConfig,
    "https://radar.example.com/v1/bounties/verified",
    "50000",
    "Verified feed"
  );
  const header = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xdeadbeef", authorization: { nonce: "0xnonce1" } }
  });

  const calls: string[] = [];
  const mockFetch = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith("/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: "0x1111111111111111111111111111111111111111" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (url.endsWith("/settle")) {
      return new Response(
        JSON.stringify({ success: true, transaction: "0xtxhash123", payer: "0x1111111111111111111111111111111111111111" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const replayCache = new PaymentReplayCache();
  const res1 = await verifyAndSettlePayment(header, reqs, baseConfig, { fetchFn: mockFetch, replayCache });
  assert.equal(res1.ok, true);
  assert.equal(res1.settled, true);
  assert.equal(res1.txHash, "0xtxhash123");
  assert.deepEqual(calls, ["https://facilitator.test/verify", "https://facilitator.test/settle"]);

  // Second call with the same credential must be rejected as replay
  const res2 = await verifyAndSettlePayment(header, reqs, baseConfig, { fetchFn: mockFetch, replayCache });
  assert.equal(res2.ok, false);
  assert.equal(res2.statusCode, 402);
  assert.match(res2.error || "", /replay/i);
});

test("verifyAndSettlePayment rejects wrong network and invalid facilitator signature", async () => {
  const reqs = buildPaymentRequirements(
    baseConfig,
    "https://radar.example.com/v1/bounties/verified",
    "50000",
    "Verified feed"
  );

  const wrongNetHeader = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:1",
    payload: { signature: "0xabc" }
  });
  const wrongNetRes = await verifyAndSettlePayment(wrongNetHeader, reqs, baseConfig);
  assert.equal(wrongNetRes.ok, false);
  assert.equal(wrongNetRes.statusCode, 402);

  const badSigHeader = encodeBase64Json({
    x402Version: 1,
    scheme: "exact",
    network: "eip155:8453",
    payload: { signature: "0xbad" }
  });
  const rejectFetch = async (): Promise<Response> =>
    new Response(JSON.stringify({ isValid: false, invalidReason: "insufficient_funds" }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });

  const badSigRes = await verifyAndSettlePayment(badSigHeader, reqs, baseConfig, { fetchFn: rejectFetch });
  assert.equal(badSigRes.ok, false);
  assert.equal(badSigRes.statusCode, 402);
  assert.equal(badSigRes.error, "insufficient_funds");
});
