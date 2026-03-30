#!/usr/bin/env bun
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { spawnSync } from "child_process";
import { readdirSync, existsSync } from "fs";
import { join } from "path";
import { homedir } from "os";

const BIN_DIR = join(homedir(), ".local", "bin");

// ─── CLI discovery ────────────────────────────────────────────────────────────

function discoverCLIs(): string[] {
  if (!existsSync(BIN_DIR)) return [];
  return readdirSync(BIN_DIR)
    .filter((f) => f.endsWith("-cli"))
    .map((f) => f.replace(/-cli$/, ""))
    .sort();
}

function getHelp(name: string): string {
  const r = spawnSync(`${name}-cli`, ["--help"], {
    encoding: "utf-8",
    timeout: 5_000,
    env: { ...process.env, PATH: `${BIN_DIR}:${process.env.PATH}` },
  });
  return (r.stdout || r.stderr || "").slice(0, 1500);
}

function runCLI(name: string, args: string[]): string {
  const r = spawnSync(`${name}-cli`, args, {
    encoding: "utf-8",
    timeout: 30_000,
    env: { ...process.env, PATH: `${BIN_DIR}:${process.env.PATH}` },
  });

  const out = r.stdout?.trim() || "";
  const err = r.stderr?.trim() || "";
  const lines: string[] = [];

  if (out) lines.push(out);
  if (err) lines.push(`[stderr] ${err}`);
  if (r.status !== 0 && !err) lines.push(`[exit ${r.status}]`);

  return lines.join("\n") || "(no output)";
}

// ─── MCP server ───────────────────────────────────────────────────────────────

const server = new Server(
  { name: "mcp-cli-bridge", version: "1.0.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const clis = discoverCLIs();

  const tools = clis.map((name) => ({
    name,
    description: `Run ${name}-cli commands.\n\n${getHelp(name)}`,
    inputSchema: {
      type: "object" as const,
      properties: {
        args: {
          type: "string",
          description: `Arguments to pass to ${name}-cli (e.g. "ticket list --json" or "profile list")`,
        },
      },
      required: ["args"],
    },
  }));

  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const name = req.params.name;
  const args = String((req.params.arguments as Record<string, unknown>)?.args ?? "");

  const clis = discoverCLIs();
  if (!clis.includes(name)) {
    return {
      content: [{ type: "text", text: `Unknown CLI: ${name}. Available: ${clis.join(", ")}` }],
      isError: true,
    };
  }

  // Parse args string into array, respecting quoted strings
  const parsed = parseArgs(args);
  const output = runCLI(name, parsed);

  return {
    content: [{ type: "text", text: output }],
  };
});

// Simple arg parser that handles "quoted strings" and regular tokens
function parseArgs(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let inQuote: string | null = null;

  for (const ch of input.trim()) {
    if (inQuote) {
      if (ch === inQuote) { inQuote = null; }
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === " " || ch === "\t") {
      if (current) { args.push(current); current = ""; }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

// ─── Start ────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
