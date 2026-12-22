import type { AppConfig } from "./config.ts";
import type { BountyRadar } from "./engine/radar.ts";
import type { BountyFilterQuery, BountySource, FetchLike } from "./types.ts";
import {
  build402Body,
  buildBazaarExtension,
  buildDiscoveryDocument,
  buildPaymentRequirements,
  PaymentReplayCache,
  ROUTE_DESCRIPTIONS,
  SERVICE_VERSION,
  verifyAndSettlePayment
} from "./x402/protocol.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const MCP_TOOLS = [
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
    description: "Get x402 Base USDC payment discovery metadata, payTo address, Bazaar schemas, and endpoint pricing.",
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
        ecosystem: { type: "string" },
        language: { type: "string" },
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
        source: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] },
        ecosystem: { type: "string" },
        language: { type: "string" },
        kycFree: { type: "boolean" },
        minReward: { type: "number" },
        minScore: { type: "number" },
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    }
  }
];

export function buildMcpServerCard(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return {
    serverInfo: {
      name: "web3-bounty-radar",
      version: SERVICE_VERSION,
      title: "Web3 Bounty Radar",
      description: "KYC-free real-time Web3 & OSS bounty intelligence API and MCP server with x402 Base USDC micropayments"
    },
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: "streamable-http",
      endpoint: `${normalizedBase}/mcp`
    },
    capabilities: {
      tools: { listChanged: false }
    },
    tools: MCP_TOOLS,
    authentication: {
      required: false,
      x402: {
        discovery: `${normalizedBase}/.well-known/x402`,
        network: config.network,
        asset: config.asset,
        payTo: config.payTo
      }
    },
    documentation: `${normalizedBase}/openapi.json`
  };
}

export interface McpHandlerDeps {
  config: AppConfig;
  radar: BountyRadar;
  replayCache?: PaymentReplayCache;
  fetchFn?: FetchLike;
}

export function createMcpHandler(deps: McpHandlerDeps): {
  handlePayload: (payload: unknown, baseUrl?: string) => Promise<JsonRpcResponse | JsonRpcResponse[] | null>;
} {
  const { config, radar, fetchFn } = deps;
  const replayCache = deps.replayCache ?? new PaymentReplayCache();

  async function handleToolCall(
    name: string,
    args: Record<string, unknown>,
    baseUrl: string
  ): Promise<unknown> {
    const normalizedBase = baseUrl.replace(/\/+$/, "");

    if (name === "bounty_radar_preview") {
      const limit = typeof args.limit === "number" ? args.limit : 3;
      const data = await radar.getPreview(limit);
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
    }

    if (name === "bounty_radar_x402_info") {
      const doc = buildDiscoveryDocument(config, normalizedBase);
      return { content: [{ type: "text", text: JSON.stringify(doc, null, 2) }] };
    }

    if (name === "bounty_radar_verified" || name === "bounty_radar_search") {
      const isSearch = name === "bounty_radar_search";
      const route = isSearch ? "search" : "verified";
      const path = isSearch ? "/v1/bounties/search" : "/v1/bounties/verified";
      const price = isSearch ? config.priceSearchAtomic : config.priceVerifiedAtomic;
      const requirements = buildPaymentRequirements(
        config,
        `${normalizedBase}${path}`,
        price,
        ROUTE_DESCRIPTIONS[route]
      );
      const extensions = { bazaar: buildBazaarExtension(route) };

      const xPayment = typeof args.x_payment === "string" ? args.x_payment : "";
      if (!xPayment) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ status: 402, ...build402Body(requirements, "X-PAYMENT header is required", extensions) }, null, 2)
            }
          ]
        };
      }

      const verification = await verifyAndSettlePayment(xPayment, requirements, config, {
        fetchFn,
        replayCache
      });
      if (!verification.ok) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { status: verification.statusCode, ...build402Body(requirements, verification.error, extensions) },
                null,
                2
              )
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

  async function handleSingle(raw: unknown, baseUrl: string): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }

    const req = raw as JsonRpcRequest;
    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || !req.method) {
      return {
        jsonrpc: "2.0",
        id: req.id ?? null,
        error: { code: -32600, message: "Invalid Request: expected jsonrpc 2.0 and method" }
      };
    }

    const isNotification = req.id === undefined || req.method.startsWith("notifications/");
    if (req.method === "notifications/initialized" || (isNotification && req.id === undefined)) {
      return null;
    }

    const id = req.id ?? null;
    try {
      if (req.method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "web3-bounty-radar", version: SERVICE_VERSION }
          }
        };
      }

      if (req.method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }

      if (req.method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }

      if (req.method === "tools/call") {
        const params = req.params ?? {};
        const name = typeof params.name === "string" ? params.name : "";
        const args = (params.arguments && typeof params.arguments === "object"
          ? params.arguments
          : {}) as Record<string, unknown>;
        const result = await handleToolCall(name, args, baseUrl);
        return { jsonrpc: "2.0", id, result };
      }

      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${req.method}` }
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32000,
          message: err instanceof Error ? err.message : String(err)
        }
      };
    }
  }

  async function handlePayload(
    payload: unknown,
    baseUrl = config.publicBaseUrl
  ): Promise<JsonRpcResponse | JsonRpcResponse[] | null> {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: empty batch" } };
      }
      const responses: JsonRpcResponse[] = [];
      for (const item of payload) {
        const res = await handleSingle(item, baseUrl);
        if (res) responses.push(res);
      }
      return responses.length > 0 ? responses : null;
    }
    return handleSingle(payload, baseUrl);
  }

  return { handlePayload };
}
