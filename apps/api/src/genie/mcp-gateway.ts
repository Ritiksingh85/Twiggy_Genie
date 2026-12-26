import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
  GenieToolCallResult,
  GenieToolDefinition,
  GenieToolGateway,
} from "./types.js";

const TOOL_SCHEMA_CACHE_TTL_MS = 5 * 60 * 1000;
const toolSchemaCache = new Map<
  string,
  { tools: GenieToolDefinition[]; expiresAt: number }
>();

/**
 * Connects Genie to the Twiggy remote MCP server (/mcp) over Streamable HTTP
 * using the authenticated user's exact bearer token.
 * Zero direct database access; exact tool parity with external MCP clients.
 */
export class McpStreamableToolGateway implements GenieToolGateway {
  private readonly mcpUrl: string;
  private readonly client: Client;
  private readonly transport: StreamableHTTPClientTransport;
  private connected = false;

  constructor(params: {
    mcpUrl: string;
    bearerToken: string;
    correlationId: string;
  }) {
    this.mcpUrl = params.mcpUrl;
    this.client = new Client({
      name: "twiggy-genie-agent",
      version: "0.1.0",
    });
    this.transport = new StreamableHTTPClientTransport(new URL(params.mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${params.bearerToken}`,
          "X-Correlation-Id": params.correlationId,
        },
      },
    });
  }

  private async ensureConnected(): Promise<void> {
    if (!this.connected) {
      await this.client.connect(this.transport);
      this.connected = true;
    }
  }

  async listTools(): Promise<GenieToolDefinition[]> {
    const cached = toolSchemaCache.get(this.mcpUrl);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.tools;
    }
    await this.ensureConnected();
    const res = await this.client.listTools();
    const tools = res.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? "",
      inputSchema: tool.inputSchema as Record<string, unknown>,
    }));
    toolSchemaCache.set(this.mcpUrl, {
      tools,
      expiresAt: Date.now() + TOOL_SCHEMA_CACHE_TTL_MS,
    });
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<GenieToolCallResult> {
    await this.ensureConnected();
    const res = await this.client.callTool({ name, arguments: args });
    const content = (res as { content?: Array<{ type: string; text?: string }> }).content ?? [];
    const text = content[0]?.text ?? "{}";
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { rawText: text };
    }
    return {
      isError: Boolean((res as { isError?: boolean }).isError),
      data,
    };
  }

  async close(): Promise<void> {
    if (this.connected) {
      await this.client.close();
      this.connected = false;
    }
  }
}
