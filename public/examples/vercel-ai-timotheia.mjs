// Timotheia as tools for a Vercel AI SDK agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
// npm i ai @ai-sdk/anthropic @ai-sdk/mcp      (AI SDK 5 or newer; the MCP client lives in @ai-sdk/mcp)
// The remote MCP PLANS: it returns terms and transactions; your own wallet or the SDK signs. For automatic signing use https://api.timotheia.com/mcp/timotheia-mcp.mjs
import { generateText, stepCountIs } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";

// Default: the zero-funds SANDBOX (simulation, no real funds, no chain). Set TIMOTHEIA_LIVE=1 for the live MCP (it plans; your wallet signs).
const live = process.env.TIMOTHEIA_LIVE === "1";
const url = live ? "https://api.timotheia.com/api/mcp" : "https://api.timotheia.com/api/v1/sandbox/mcp";
const headers = live ? {} : { "x-timotheia-sandbox-account": process.env.TIMOTHEIA_SANDBOX_ACCOUNT || "demo" + Math.random().toString(36).slice(2, 14) };
const mcp = await createMCPClient({ transport: { type: "http", url, headers } });
try {
  const { text } = await generateText({
    model: anthropic("claude-sonnet-4-5"),
    tools: await mcp.tools(),
    stopWhen: stepCountIs(5),
    prompt: "Which chains does Timotheia settle on, and which block fits a payment that an arbiter confirms?",
  });
  console.log(text);
} finally {
  await mcp.close();
}
