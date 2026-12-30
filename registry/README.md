# MCP registry manifest

`server.json` here is what `mcp-publisher publish` sends to https://registry.modelcontextprotocol.io. It is separate from the generated `server.json` served on the site (long description) because the registry schema caps `description` at 100 characters. Name, title, version and remote URL are copied from the generated `server.json` served on the site; keep them equal when either changes.
