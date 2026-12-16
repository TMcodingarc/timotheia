# Install Timotheia (for MCP clients such as Cline)

Timotheia is a hosted remote MCP server (Streamable HTTP, no authentication, nothing to install or run locally).

Add this to the MCP settings file of your client (Cline: `cline_mcp_settings.json`):

```json
{
  "mcpServers": {
    "timotheia": {
      "type": "streamableHttp",
      "url": "https://api.timotheia.com/api/mcp",
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Check: the server lists its tools (escrow, milestones, conditions, reputation precheck). Start with a deal that needs no funds: https://api.timotheia.com/skill.md

Docs: https://api.timotheia.com/developers
