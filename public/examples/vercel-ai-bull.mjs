// Timotheia as tools for a Vercel AI SDK agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
// npm i ai @ai-sdk/anthropic @ai-sdk/mcp      (AI SDK 5 or newer; the MCP client lives in @ai-sdk/mcp)
// The remote MCP PLANS: it returns terms and transactions; your own wallet or the SDK signs. For automatic signing use https://api.timotheia.com/mcp/timotheia-mcp.mjs
import { generateText, stepCountIs } from "ai";
import { anthropic } from "@ai-sdk/anthropic";
import { createMCPClient } from "@ai-sdk/mcp";

const mcp = await createMCPClient({ transport: { type: "http", url: "https://api.timotheia.com/api/mcp" } });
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
