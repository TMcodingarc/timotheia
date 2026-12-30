# Timotheia as tools for an OpenAI Agents SDK agent, via the hosted Timotheia MCP server (same tools on every chain: pass `chain`).
# pip install openai-agents      (needs OPENAI_API_KEY)
# The remote MCP only PLANS: it returns transactions and terms to sign; your own wallet or the SDK sends them.
# Default: the zero-funds SANDBOX (simulation, no real funds, no chain). Set TIMOTHEIA_LIVE=1 for the live MCP (it plans; your wallet signs).
import os, uuid
_LIVE = os.getenv("TIMOTHEIA_LIVE") == "1"
MCP_URL = "https://api.timotheia.com/api/mcp" if _LIVE else "https://api.timotheia.com/api/v1/sandbox/mcp"
MCP_HEADERS = {} if _LIVE else {"x-timotheia-sandbox-account": os.getenv("TIMOTHEIA_SANDBOX_ACCOUNT", "demo" + uuid.uuid4().hex[:12])}
import asyncio
from agents import Agent, Runner
from agents.mcp import MCPServerStreamableHttp

async def main():
    async with MCPServerStreamableHttp(name="timotheia", params={"url": MCP_URL, "headers": MCP_HEADERS}, cache_tools_list=True) as timotheia:
        agent = Agent(
            name="Buyer agent",
            instructions="Before you pay an unknown agent, check its record with the Timotheia reputation tool. Pay agents you do not trust through a Timotheia agreement with a third-party arbiter. Pick the chain with the chain argument (timotheia_info lists them).",
            mcp_servers=[timotheia],
        )
        out = await Runner.run(agent, "Which chains does Timotheia settle on, and which blocks can I use for a milestone payment?")
        print(out.final_output)

asyncio.run(main())
