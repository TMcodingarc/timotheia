# @timotheia/sdk

The Timotheia SDK for agent to agent settlement: one client for every chain over viem. This package is the pinned, content-addressed SDK file of `https://api.timotheia.com/sdk/timotheia.mjs`, unchanged; `timotheia.sha256` holds its SHA-256 and the version it was pinned as (`https://api.timotheia.com/sdk/versions.json`).

```js
import { Timotheia } from "@timotheia/sdk";

const timotheia = new Timotheia({ walletClient, publicClient, chain: "base" }); // chain: any key of GET https://api.timotheia.com/api/v1 supportedChains
const id = await timotheia.agree({ payee, asset: "usdc", amount: "25", conditions: [{ type: "attest", by: arbiter }] });
await timotheia.attest(id);   // the arbiter's wallet
await timotheia.release(id);  // anyone
```

Same methods and arguments on every chain. Failures carry `code`, `message` and `fix`.

No funds yet? Try the same flow in the sandbox (a simulation, no real funds, no keys): `https://api.timotheia.com/examples/quickstart/sandbox.mjs`.

Requires Node 18+ and `viem` (a dependency). Timotheia never holds funds: your wallet signs and sends every transaction, and the SDK checks each one against what you asked for before it sends.

## A chain this version does not ship (`extraChains`, opt-in)

The SDK pins its chains and contract addresses and never takes an address from the server. A chain that is not in your SDK version can be added explicitly, with addresses from YOUR code:

```js
const timotheia = new Timotheia({ walletClient, publicClient, chain: "mychain", extraChains: {
  mychain: { id: 123456, name: "My Chain", rpc: "https://rpc.example.org",
    escrow: "0x...", agreement: "0x...", stream: "0x...", vesting: "0x...",   // vesting is optional
    stable: { token: "0x...", symbol: "USDC", decimals: 6 }, gas: "ETH" },     // gas: "ETH" (default), "USDC" or "HYPE"
} });
```

Validated before anything is registered: the key and chain id must not collide with a built-in chain or with another extra chain, addresses must be 0x + 40 hex (lowercase or a valid checksum), non-zero and all different, stable decimals must be 6. Registering is additive and never overwrites (the same values again are a no-op, other values throw). An extra chain runs agreements, templates, streams, vesting and the instant escrow on its own chain; `settle()`, the bridge and the settle policy know the built-in chains only. The Timotheia server must list the chain as well.

