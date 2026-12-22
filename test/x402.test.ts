import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_ASSET_BASE_USDC, DEFAULT_NETWORK, DEFAULT_PAY_TO, loadConfig } from "../src/config.ts";
import {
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

test("buildDiscoveryDocument advertises Base USDC and target payTo wallet", () => {
  const doc = buildDiscoveryDocument(baseConfig);
  assert.equal(doc.x402Version, 1);
  assert.equal(doc.payment.payTo, DEFAULT_PAY_TO);
  assert.equal(doc.payment.network, DEFAULT_NETWORK);
  assert.equal(doc.payment.asset, DEFAULT_ASSET_BASE_USDC);
  assert.equal(doc.resources.length, 2);
  assert.equal(doc.resources[0].path, "/v1/bounties/verified");
  assert.equal(doc.resources[1].path, "/v1/bounties/search");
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
