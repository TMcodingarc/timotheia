# Timotheia for the Vercel AI SDK
`npm i ai zod viem`, run `node ../js/get-sdk.mjs`, set `TIMOTHEIA_AGENT_KEY`. `const tools = await timotheiaTools()` then `generateText({ model, tools, prompt })`. Executes real transactions through the Timotheia SDK on the chain you pick (checked before sending), pass `chain` per call or `timotheiaTools({ chain })` for the default. AI SDK v4 users: rename `inputSchema` to `parameters`.
Hosted MCP alternative: `public/examples/vercel-ai-timotheia.mjs`.
