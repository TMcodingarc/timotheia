# Timotheia for LangChain / LangGraph
`pip install langchain-core`, then `from timotheia_langchain import timotheia_tools` (run from `integrations/` or put `../python` on PYTHONPATH).
Gives the agent `timotheia_settle`, `timotheia_status`, `timotheia_check_agent`, `timotheia_chains`. Every tool takes `chain` (default robinhood). `timotheia_settle` returns the unsigned approve + createAgreement transactions; pass `send=True` (with `TIMOTHEIA_AGENT_KEY`, `pip install web3`) to sign and send on an EVM chain after built-in checks.
Hosted MCP alternative: `public/examples/langchain-timotheia.py`.
