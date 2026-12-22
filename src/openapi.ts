import { formatUsdcFromAtomic, type AppConfig } from "./config.ts";
import { buildBazaarExtension, ROUTE_DESCRIPTIONS, SERVICE_VERSION } from "./x402/protocol.ts";

const SHARED_FILTER_PARAMS = [
  {
    name: "source",
    in: "query",
    required: false,
    description: "Filter bounties by upstream source.",
    schema: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] }
  },
  {
    name: "ecosystem",
    in: "query",
    required: false,
    description: "Ecosystem filter (for example Ethereum, Base, Solana, Stellar).",
    schema: { type: "string" }
  },
  {
    name: "language",
    in: "query",
    required: false,
    description: "Programming language filter (for example Solidity, Rust, TypeScript).",
    schema: { type: "string" }
  },
  {
    name: "minReward",
    in: "query",
    required: false,
    description: "Minimum reward in USD.",
    schema: { type: "number", minimum: 0 }
  },
  {
    name: "minScore",
    in: "query",
    required: false,
    description: "Minimum structured quality score (0-100).",
    schema: { type: "number", minimum: 0, maximum: 100 }
  },
  {
    name: "kycFree",
    in: "query",
    required: false,
    description: "Set to true or 1 to return only KYC-free bounties.",
    schema: { type: "boolean" }
  },
  {
    name: "limit",
    in: "query",
    required: false,
    description: "Maximum number of bounty items to return.",
    schema: { type: "integer", minimum: 1, maximum: 200 }
  }
];

const X402_HEADER_PARAMS = [
  {
    name: "X-PAYMENT",
    in: "header",
    required: false,
    description: "Base64-encoded x402 payment payload signed for Base USDC settlement.",
    schema: { type: "string" }
  },
  {
    name: "PAYMENT-SIGNATURE",
    in: "header",
    required: false,
    description: "Alternative x402 v2 payment signature header.",
    schema: { type: "string" }
  }
];

export function buildOpenApiDocument(config: AppConfig, baseUrl = config.publicBaseUrl): Record<string, unknown> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const verifiedUsdc = formatUsdcFromAtomic(config.priceVerifiedAtomic);
  const searchUsdc = formatUsdcFromAtomic(config.priceSearchAtomic);
  const verifiedBazaar = buildBazaarExtension("verified");
  const searchBazaar = buildBazaarExtension("search");

  return {
    openapi: "3.1.0",
    info: {
      title: "web3-bounty-radar",
      version: SERVICE_VERSION,
      summary: "KYC-free Web3 & OSS bounty intelligence API monetized with x402 Base USDC micropayments",
      description:
        "Aggregates live Immunefi bug bounties and GitHub USDC/Wave bounties, filters out honeypots, paused scopes, and high-competition issues, and exposes scored JSON via HTTP 402 (x402) and Streamable HTTP MCP.",
      license: {
        name: "MIT",
        identifier: "MIT"
      }
    },
    servers: [
      {
        url: normalizedBase,
        description: "Active web3-bounty-radar server"
      }
    ],
    tags: [
      { name: "Discovery", description: "Health, x402 discovery, OpenAPI, and MCP server card endpoints" },
      { name: "Bounties", description: "Free preview and x402-monetized verified Web3 & OSS bounty feeds" },
      { name: "MCP", description: "Streamable HTTP Model Context Protocol (JSON-RPC 2.0) endpoint" }
    ],
    paths: {
      "/health": {
        get: {
          tags: ["Discovery"],
          operationId: "getHealth",
          summary: "Service health and x402 configuration status",
          responses: {
            "200": {
              description: "Service is healthy",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      status: { type: "string", const: "ok" },
                      service: { type: "string" },
                      version: { type: "string" },
                      uptimeSeconds: { type: "integer" },
                      cache: { type: "object" },
                      x402: {
                        type: "object",
                        properties: {
                          network: { type: "string" },
                          asset: { type: "string" },
                          payTo: { type: "string" },
                          facilitatorUrl: { type: "string" }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      },
      "/.well-known/x402": {
        get: {
          tags: ["Discovery"],
          operationId: "getX402Discovery",
          summary: "x402 payment discovery document with Bazaar metadata",
          responses: {
            "200": {
              description: "x402 discovery document",
              content: {
                "application/json": {
                  schema: { type: "object" }
                }
              }
            }
          }
        }
      },
      "/.well-known/mcp/server-card.json": {
        get: {
          tags: ["Discovery", "MCP"],
          operationId: "getMcpServerCard",
          summary: "Static MCP server card for registry discovery",
          responses: {
            "200": {
              description: "MCP Server Card JSON",
              content: {
                "application/json": {
                  schema: { type: "object" }
                }
              }
            }
          }
        }
      },
      "/openapi.json": {
        get: {
          tags: ["Discovery"],
          operationId: "getOpenApiSpec",
          summary: "OpenAPI 3.1 specification for automatic x402scan registration",
          responses: {
            "200": {
              description: "OpenAPI 3.1 JSON document",
              content: {
                "application/json": {
                  schema: { type: "object" }
                }
              }
            }
          }
        }
      },
      "/v1/bounties/preview": {
        get: {
          tags: ["Bounties"],
          operationId: "getBountyPreview",
          summary: "Free top-3 redacted preview of verified bounties",
          responses: {
            "200": {
              description: "Redacted top-3 bounty preview and x402 upgrade metadata",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      generatedAt: { type: "string", format: "date-time" },
                      totalVerified: { type: "integer" },
                      preview: {
                        type: "array",
                        items: { $ref: "#/components/schemas/PreviewBounty" }
                      },
                      upgrade: { type: "object" }
                    }
                  }
                }
              }
            }
          }
        }
      },
      "/v1/bounties/verified": {
        get: {
          tags: ["Bounties"],
          operationId: "getVerifiedBounties",
          summary: `Full verified Web3 & OSS bounty feed ($${verifiedUsdc} USDC via x402)`,
          description: ROUTE_DESCRIPTIONS.verified,
          "x-payment-info": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            priceAtomic: config.priceVerifiedAtomic,
            priceUsdc: verifiedUsdc
          },
          parameters: [...X402_HEADER_PARAMS, ...SHARED_FILTER_PARAMS],
          responses: {
            "200": {
              description: "Verified scored bounty feed with x402 settlement receipt",
              headers: {
                "X-PAYMENT-RESPONSE": {
                  description: "Base64-encoded JSON settlement receipt",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/VerifiedBountiesResponse" },
                  example: verifiedBazaar.info.output.example
                }
              }
            },
            "402": {
              description: "Payment Required - x402 Base USDC payment requirements with Bazaar extension metadata",
              headers: {
                "PAYMENT-REQUIRED": {
                  description: "Base64-encoded x402 payment requirements JSON",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/X402PaymentRequired" }
                }
              }
            }
          }
        }
      },
      "/v1/bounties/search": {
        get: {
          tags: ["Bounties"],
          operationId: "searchVerifiedBounties",
          summary: `Filtered search across verified Web3 & OSS bounties ($${searchUsdc} USDC via x402)`,
          description: ROUTE_DESCRIPTIONS.search,
          "x-payment-info": {
            protocol: "x402",
            scheme: "exact",
            network: config.network,
            asset: config.asset,
            payTo: config.payTo,
            priceAtomic: config.priceSearchAtomic,
            priceUsdc: searchUsdc
          },
          parameters: [
            ...X402_HEADER_PARAMS,
            {
              name: "q",
              in: "query",
              required: false,
              description: "Free-text keyword query across title, project, description, and labels.",
              schema: { type: "string" }
            },
            ...SHARED_FILTER_PARAMS
          ],
          responses: {
            "200": {
              description: "Filtered verified bounties with x402 settlement receipt",
              headers: {
                "X-PAYMENT-RESPONSE": {
                  description: "Base64-encoded JSON settlement receipt",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/VerifiedBountiesResponse" },
                  example: searchBazaar.info.output.example
                }
              }
            },
            "402": {
              description: "Payment Required - x402 Base USDC payment requirements with Bazaar extension metadata",
              headers: {
                "PAYMENT-REQUIRED": {
                  description: "Base64-encoded x402 payment requirements JSON",
                  schema: { type: "string" }
                }
              },
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/X402PaymentRequired" }
                }
              }
            }
          }
        }
      },
      "/mcp": {
        post: {
          tags: ["MCP"],
          operationId: "postMcpJsonRpc",
          summary: "Streamable HTTP MCP JSON-RPC 2.0 endpoint",
          description: "Handles MCP JSON-RPC 2.0 requests (initialize, ping, tools/list, tools/call) over Streamable HTTP.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/JsonRpcRequest" }
              }
            }
          },
          responses: {
            "200": {
              description: "JSON-RPC 2.0 response payload",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/JsonRpcResponse" }
                }
              }
            },
            "202": {
              description: "Accepted JSON-RPC notification with no response body"
            },
            "400": {
              description: "Malformed JSON-RPC request body"
            }
          }
        }
      }
    },
    components: {
      securitySchemes: {
        x402Payment: {
          type: "apiKey",
          in: "header",
          name: "X-PAYMENT",
          description: "Base64-encoded x402 Base USDC payment authorization"
        }
      },
      schemas: {
        PreviewBounty: {
          type: "object",
          required: ["id", "source", "teaserTitle", "rewardBand", "currency", "kycRequired", "score", "tier", "redacted"],
          properties: {
            id: { type: "string" },
            source: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] },
            teaserTitle: { type: "string" },
            rewardBand: { type: "string" },
            currency: { type: "string" },
            kycRequired: { type: "boolean" },
            ecosystems: { type: "array", items: { type: "string" } },
            languages: { type: "array", items: { type: "string" } },
            score: { type: "number" },
            tier: { type: "string", enum: ["S", "A", "B", "C"] },
            updatedAt: { type: "string", format: "date-time" },
            redacted: { type: "boolean", const: true }
          }
        },
        ScoredBounty: {
          type: "object",
          required: ["id", "source", "title", "project", "url", "rewardUsd", "currency", "kycRequired", "score", "tier"],
          properties: {
            id: { type: "string" },
            source: { type: "string", enum: ["immunefi", "github-wave", "github-usdc"] },
            title: { type: "string" },
            project: { type: "string" },
            url: { type: "string", format: "uri" },
            repo: { type: "string" },
            description: { type: "string" },
            rewardUsd: { type: "number" },
            currency: { type: "string" },
            kycRequired: { type: "boolean" },
            ecosystems: { type: "array", items: { type: "string" } },
            languages: { type: "array", items: { type: "string" } },
            labels: { type: "array", items: { type: "string" } },
            score: { type: "number", minimum: 0, maximum: 100 },
            tier: { type: "string", enum: ["S", "A", "B", "C"] },
            scoreBreakdown: {
              type: "object",
              properties: {
                rewardScore: { type: "number" },
                freshnessScore: { type: "number" },
                competitionScore: { type: "number" },
                trustScore: { type: "number" },
                kycFreeBonus: { type: "number" }
              }
            }
          }
        },
        PaymentReceipt: {
          type: "object",
          properties: {
            success: { type: "boolean" },
            network: { type: "string" },
            payer: { type: "string" },
            transaction: { type: "string" },
            settled: { type: "boolean" }
          }
        },
        VerifiedBountiesResponse: {
          type: "object",
          required: ["endpoint", "filter", "generatedAt", "totalMatched", "items", "metrics", "paymentReceipt"],
          properties: {
            endpoint: { type: "string" },
            filter: { type: "object" },
            generatedAt: { type: "string", format: "date-time" },
            totalMatched: { type: "integer" },
            items: {
              type: "array",
              items: { $ref: "#/components/schemas/ScoredBounty" }
            },
            metrics: { type: "object" },
            paymentReceipt: { $ref: "#/components/schemas/PaymentReceipt" }
          }
        },
        X402PaymentRequirements: {
          type: "object",
          required: ["scheme", "network", "maxAmountRequired", "resource", "description", "mimeType", "payTo", "asset"],
          properties: {
            scheme: { type: "string", const: "exact" },
            network: { type: "string" },
            maxAmountRequired: { type: "string" },
            resource: { type: "string", format: "uri" },
            description: { type: "string" },
            mimeType: { type: "string" },
            payTo: { type: "string" },
            maxTimeoutSeconds: { type: "integer" },
            asset: { type: "string" },
            extra: { type: "object" }
          }
        },
        X402PaymentRequired: {
          type: "object",
          required: ["x402Version", "error", "accepts", "extensions"],
          properties: {
            x402Version: { type: "integer" },
            error: { type: "string" },
            resource: {
              type: "object",
              properties: {
                url: { type: "string", format: "uri" },
                description: { type: "string" },
                mimeType: { type: "string" }
              }
            },
            accepts: {
              type: "array",
              items: { $ref: "#/components/schemas/X402PaymentRequirements" }
            },
            extensions: {
              type: "object",
              properties: {
                bazaar: {
                  type: "object",
                  properties: {
                    info: { type: "object" },
                    schema: { type: "object" }
                  }
                }
              }
            }
          }
        },
        JsonRpcRequest: {
          type: "object",
          required: ["jsonrpc", "method"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "number", "null"] },
            method: { type: "string" },
            params: { type: "object" }
          }
        },
        JsonRpcResponse: {
          type: "object",
          required: ["jsonrpc", "id"],
          properties: {
            jsonrpc: { type: "string", const: "2.0" },
            id: { type: ["string", "number", "null"] },
            result: { type: "object" },
            error: {
              type: "object",
              properties: {
                code: { type: "integer" },
                message: { type: "string" }
              }
            }
          }
        }
      }
    }
  };
}
