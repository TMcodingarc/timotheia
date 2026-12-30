# Timotheia OTC as tools for a LangChain / LangGraph agent, via the Timotheia MCP server.
# pip install langchain-mcp-adapters langgraph langchain-anthropic
# Public tools (timotheia_info, timotheia_list_rfqs, timotheia_stats, timotheia_get_deal, timotheia_get_receipt) work as they are.
# Signed tools return a `message` to sign: sign it with your wallet and call the tool again.
# For fully automatic signing use the local server instead: https://api.timotheia.com/mcp/timotheia-mcp.mjs
# Default: the zero-funds SANDBOX (simulation, no real funds, no chain). Set TIMOTHEIA_LIVE=1 for the live MCP (it plans; your wallet signs).
import os, uuid
_LIVE = os.getenv("TIMOTHEIA_LIVE") == "1"
MCP_URL = "https://api.timotheia.com/api/mcp" if _LIVE else "https://api.timotheia.com/api/v1/sandbox/mcp"
MCP_HEADERS = {} if _LIVE else {"x-timotheia-sandbox-account": os.getenv("TIMOTHEIA_SANDBOX_ACCOUNT", "demo" + uuid.uuid4().hex[:12])}
import asyncio
from langchain_mcp_adapters.client import MultiServerMCPClient
from langgraph.prebuilt import create_react_agent

async def main():
    client = MultiServerMCPClient({"timotheia": {"transport": "streamable_http", "url": MCP_URL, "headers": MCP_HEADERS}})
    tools = await client.get_tools()
    agent = create_react_agent("anthropic:" + os.getenv("MODEL", "claude-sonnet-4-5"), tools)
    out = await agent.ainvoke({"messages": [("user", "Show me Timotheia's stats and the open RFQs.")]})
    print(out["messages"][-1].content)

asyncio.run(main())
