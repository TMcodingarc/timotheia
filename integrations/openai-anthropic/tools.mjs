// Timotheia tools as plain tool JSON for the OpenAI API and the Anthropic API, plus one dispatcher. No framework needed. Same tools on every chain (argument `chain`).
//   OpenAI (chat.completions):  tools: openaiTools        Anthropic (messages):  tools: anthropicTools
//   When the model calls a tool:  const out = await handleToolCall(ctx, name, args);  // send JSON.stringify(out) back as the tool result
import { SCHEMAS, runTool, makeTimotheia, makeToolset } from "../js/timotheia-core.mjs";

export const openaiTools = Object.entries(SCHEMAS).map(([name, s]) => ({ type: "function", function: { name, description: s.description, parameters: s.parameters } }));
export const anthropicTools = Object.entries(SCHEMAS).map(([name, s]) => ({ name, description: s.description, input_schema: s.parameters }));
export { makeTimotheia, makeToolset };
export async function handleToolCall(ctx, name, args) {
  try { return await runTool(ctx, name, typeof args === "string" ? JSON.parse(args) : args); } catch (e) { return { error: String(e?.message || e) }; }
}

// Example with the Anthropic SDK (npm i @anthropic-ai/sdk viem):
//   const ctx = makeToolset({ chain: "base" });
//   let msgs = [{ role: "user", content: "Pay 0xPayee 5 USDC for the report; 0xArbiter confirms delivery." }];
//   const r = await client.messages.create({ model, max_tokens: 1024, tools: anthropicTools, messages: msgs });
//   for (const b of r.content) if (b.type === "tool_use") console.log(await handleToolCall(ctx, b.name, b.input));
