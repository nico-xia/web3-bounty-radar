#!/usr/bin/env node
import readline from "node:readline";
import { loadConfig } from "./config.ts";
import { BountyRadar } from "./engine/radar.ts";
import type { BountyFilterQuery, BountySource } from "./types.ts";
import {
  build402Body,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  PaymentReplayCache,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const config = loadConfig();
const radar = new BountyRadar({
  cacheTtlMs: config.cacheTtlMs,
  githubToken: config.githubToken,
  upstreamTimeoutMs: config.upstreamTimeoutMs
});
const replayCache = new PaymentReplayCache();

const TOOLS = [
  {
    name: "bounty_radar_preview",
    description: "Get the free top-3 redacted preview of high-value Web3 & OSS bounties.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", minimum: 1, maximum: 3, description: "Number of preview items (max 3)" }
      }
    }
  },
  {
    name: "bounty_radar_x402_info",
    description: "Get x402 Base USDC payment discovery metadata, payTo address, and endpoint pricing.",
    inputSchema: { type: "object", properties: {} }
  },
  {
    name: "bounty_radar_verified",
    description: "Get full verified, anti-honeypot scored Web3 & OSS bounties. Requires a valid Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        source: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] },
        minReward: { type: "number" },
        minScore: { type: "number" },
        kycFree: { type: "boolean" },
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    }
  },
  {
    name: "bounty_radar_search",
    description: "Search verified Web3 & OSS bounties by keyword, ecosystem, or language. Requires a valid Base USDC x402 payment header.",
    inputSchema: {
      type: "object",
      properties: {
        x_payment: { type: "string", description: "Base64-encoded x402 X-PAYMENT payload" },
        q: { type: "string", description: "Keyword query" },
        ecosystem: { type: "string" },
        language: { type: "string" },
        kycFree: { type: "boolean" },
        minReward: { type: "number" },
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    }
  }
];

function writeResponse(id: string | number | null, result?: unknown, error?: { code: number; message: string }): void {
  const msg = error
    ? { jsonrpc: "2.0", id, error }
    : { jsonrpc: "2.0", id, result };
  process.stdout.write(JSON.stringify(msg) + "\n");
}

async function handleToolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "bounty_radar_preview") {
    const limit = typeof args.limit === "number" ? args.limit : 3;
    const data = await radar.getPreview(limit);
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  }

  if (name === "bounty_radar_x402_info") {
    const doc = buildDiscoveryDocument(config);
    return { content: [{ type: "text", text: JSON.stringify(doc, null, 2) }] };
  }

  if (name === "bounty_radar_verified" || name === "bounty_radar_search") {
    const isSearch = name === "bounty_radar_search";
    const path = isSearch ? "/v1/bounties/search" : "/v1/bounties/verified";
    const price = isSearch ? config.priceSearchAtomic : config.priceVerifiedAtomic;
    const requirements = buildPaymentRequirements(
      config,
      `${config.publicBaseUrl}${path}`,
      price,
      isSearch ? "Search verified bounties" : "Full verified bounty feed"
    );

    const xPayment = typeof args.x_payment === "string" ? args.x_payment : "";
    if (!xPayment) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: 402, ...build402Body(requirements) }, null, 2)
          }
        ]
      };
    }

    const verification = await verifyAndSettlePayment(xPayment, requirements, config, { replayCache });
    if (!verification.ok) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: verification.statusCode, ...build402Body(requirements, verification.error) }, null, 2)
          }
        ]
      };
    }

    const filter: BountyFilterQuery = {
      q: typeof args.q === "string" ? args.q : undefined,
      source: typeof args.source === "string" ? (args.source as BountySource) : undefined,
      ecosystem: typeof args.ecosystem === "string" ? args.ecosystem : undefined,
      language: typeof args.language === "string" ? args.language : undefined,
      minReward: typeof args.minReward === "number" ? args.minReward : undefined,
      minScore: typeof args.minScore === "number" ? args.minScore : undefined,
      kycFree: typeof args.kycFree === "boolean" ? args.kycFree : undefined,
      limit: typeof args.limit === "number" ? args.limit : undefined
    };

    const result = await radar.queryVerified(filter);
    return {
      content: [{ type: "text", text: JSON.stringify({ ...result, paymentReceipt: verification }, null, 2) }]
    };
  }

  throw new Error(`Unknown tool: ${name}`);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    writeResponse(null, undefined, { code: -32700, message: "Parse error" });
    return;
  }

  const id = req.id ?? null;
  if (req.method === "notifications/initialized") {
    return;
  }

  try {
    if (req.method === "initialize") {
      writeResponse(id, {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "web3-bounty-radar", version: "1.0.0" }
      });
      return;
    }

    if (req.method === "tools/list") {
      writeResponse(id, { tools: TOOLS });
      return;
    }

    if (req.method === "tools/call") {
      const params = req.params ?? {};
      const name = typeof params.name === "string" ? params.name : "";
      const args = (params.arguments && typeof params.arguments === "object"
        ? params.arguments
        : {}) as Record<string, unknown>;
      const result = await handleToolCall(name, args);
      writeResponse(id, result);
      return;
    }

    writeResponse(id, undefined, { code: -32601, message: `Method not found: ${req.method}` });
  } catch (err) {
    writeResponse(id, undefined, {
      code: -32000,
      message: err instanceof Error ? err.message : String(err)
    });
  }
});
