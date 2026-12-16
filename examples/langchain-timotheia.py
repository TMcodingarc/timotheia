# Timotheia OTC as tools for a LangChain / LangGraph agent, via the Timotheia MCP server.
# pip install langchain-mcp-adapters langgraph langchain-anthropic
# Public tools (timotheia_info, timotheia_list_rfqs, timotheia_stats, timotheia_get_deal, timotheia_get_receipt) work as they are.
# Signed tools return a `message` to sign: sign it with your wallet and call the tool again.
# For fully automatic signing use the local server instead: https://api.timotheia.com/mcp/timotheia-mcp.mjs
import asyncio
from langchain_mcp_adapters.client import MultiServerMCPClient
from langgraph.prebuilt import create_react_agent

async def main():
    client = MultiServerMCPClient({"timotheia": {"transport": "streamable_http", "url": "https://api.timotheia.com/api/mcp"}})
    tools = await client.get_tools()
    agent = create_react_agent("anthropic:claude-sonnet-4-5", tools)
    out = await agent.ainvoke({"messages": [("user", "Show me Timotheia's stats and the open RFQs.")]})
    print(out["messages"][-1].content)

asyncio.run(main())
