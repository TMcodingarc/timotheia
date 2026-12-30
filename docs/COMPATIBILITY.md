# Compatibility: what is still named Bull, and why

Timotheia was called Bull until December 2026. Everything that can change has been renamed: product name, host, documentation, MCP tool names, headers, environment variables, SDK and package names. A small set of names cannot change, because they are deployed on chain, signed by wallets, pinned by hash or published in third party registries. This page lists all of them in one place. Nothing is hidden: if a name below appears anywhere in the code, it is here.

Current names: host `https://api.timotheia.com` (human pages on `https://timotheia.com`), MCP tools `timotheia_*`, headers `x-timotheia-*`, environment variables `TIMOTHEIA_*`, npm scope `@timotheia`, Python module `timotheia`, x402 scheme `timotheia-agreement`.

## 1. Names that stay, and why

| Name | Where | Why it stays |
|---|---|---|
| `BullEscrow`, `BullAgreement`, `BullStream`, `BullVesting`, `BullBurner` | Deployed EVM contracts and their sources in `contracts/` | The names are part of deployed bytecode and verified sources. Contracts cannot be renamed after deployment. New chains deploy the same sources, so every chain behaves identically. |
| EIP-712 domain name `BullEscrow` (version `5` for v5) | Consent and fund signatures | The domain name is hashed into every signature. Changing it would invalidate signatures and make chains differ. |
| `bull_agreement`, `bull_escrow`, `bull_stream`, crate `bull_common` | Deployed Solana programs and the shared crate in `solana/` | Program and crate names are part of the deployed artifacts and their IDLs. |
| `$BULL` | The existing token and the burn and holder discount prose | It is the name of an existing token. The new project ticker is `$TIM`. |
| Signed text prefixes `Bull API` (signed request text), `Bull receipt v1`, `Bull attestation v1`, `Bull wallet link v1`, `Bull wallet unlink v1`, `Bull service listing v1`, `Bull payout preferences v2`, `Bull usage evidence v1` | Texts that wallets sign | Signatures cover the exact bytes. Existing signers and stored signatures must keep verifying. |
| Signed text `Bull settle state v1`, `Bull payout preferences v1`; on chain signed domains `BULL-ESCROW-V2/fee-quote`, `BULL-ESCROW-V2/seller-consent`, `BULL-SOL-AGREEMENT-QUOTE-v2`, `BULL-SOL-STREAM-QUOTE-v2` | Signatures already issued and verified by the deployed contracts and programs | Cannot change without breaking verification |
| Stored key prefixes `bullfamily:wlink:*`, `bullfamily:sandbox:*` and the other `bullfamily:*` prefixes; error code `no_bull`; option `bulls` of the DeFi and token helpers; method `setBullHoldings` of the simulator | Stored state, published error code and public option names | Kept so existing data and clients keep working |
| Signed host line `www.bull.family` | Wallet link, payout preferences and service listing texts | The host line (`LINK_HOST`) is part of the signed text, so old and new clients must sign the same line. The text of already signed links must not change. |
| Schema ids `bull-contracts/1`, `bull-identity/1`, `bull-arbiter/1`, `bull-proof/1`, `bull-usage-spec/1`, `bull-usage-evidence/1`, `bull-usage-attest/1`, `bull-resolve/1`, `bull-precheck/1`, `bull-project-token/1` and similar | JSON documents and terms texts | Ids are hashed or matched by clients. A terms text that starts with `bull-arbiter/1` is committed by hash in a deal. |
| File names `/.well-known/bull-contracts.json` and `/.well-known/bull-identity.json` | Published discovery files | Third parties fetch these paths. |
| Error codes `invalid_bull_*`, `bull_window_not_over_or_objected`, response key `REFUSED_BY_BULL_MCP` | x402 scheme and MCP | Clients match on machine readable codes. |
| ERC-8004 feedback tag `bull-settlement` | Receipt feedback format | Written into feedback entries that already exist. |
| Key prefix `bullfamily` | Keys of the hosted API's key value store (for example `bullfamily:challenge:*`, `bullfamily:solidx:*`) | Stored records and cursors are addressed by these keys; renaming would orphan them. |
| Signed text `Bull service listing v1` with the host line `www.bull.family` | Service directory listing signatures | Same rule as the other signed texts: the exact bytes are signed, so stored listings keep verifying. |
| Pinned files `bull.mjs`, `bull-solana.mjs`, `bull-mcp.mjs` and the other `bull-*` files under `public/sdk/v/` and `public/mcp/v/` | Archived SDK and MCP versions | Pins are immutable and hash checked (`public/sdk/versions.json`). Builders who vendored a pin keep a working file. New pins are created under the `timotheia` names. |
| Release log `public/releases.json`, dated logs | Hash chained history | History is not rewritten. |

## 2. Legacy aliases (old name keeps working, identical behaviour)

| Surface | Current name | Accepted forever |
|---|---|---|
| MCP tools | `timotheia_*` (shown by `tools/list`) | `bull_*`: every MCP entrance maps the prefix, so `bull_agreement_create` and `timotheia_agreement_create` are the same tool |
| REST headers | `x-timotheia-address`, `x-timotheia-timestamp`, `x-timotheia-signature`, `x-timotheia-host` and the other `x-timotheia-*` | `x-bull-*`. Headers the server writes (webhook event and signature, dry run) are sent in both forms. |
| Environment variables | `TIMOTHEIA_*` (read first) | `BULL_*` (read as fallback) |
| x402 scheme | `timotheia-agreement` | `bull-agreement`: verify, settle and prepare accept either name; `/api/x402/supported` lists one kind per chain for each name |
| MPP method route | `/api/mpp/timotheia/*` | `/api/mpp/bull/*` |
| JavaScript SDK | `Timotheia`, `timotheia.mjs`, `timotheia-solana.mjs` | The old export names (for example `Bull`, `BullSettleError`) are exported next to the new ones; the old file paths keep serving the same bytes |
| npm | `@timotheia/sdk`, `@timotheia/langchain`, `@timotheia/vercel-ai-sdk` | `@bull-family/sdk`, `@bull-family/langchain`, `@bull-family/vercel-ai-sdk` and `bull-sim` re-export the new packages (`packages/compat/`) |
| Python | module `timotheia`, dist `timotheia` | module `bull_family` stays importable as a shim |
| JavaScript export aliases | `Timotheia`, `TimotheiaSettleError`, `timotheiaChains`, `timotheiaPlugin`, `timotheiaTools`, `makeTimotheia`, `timotheiaToolSpecs`, `create_timotheia_tools` | `Bull`, `BullSettleError`, `bullChains`, `bullPlugin`, `bullTools`, `makeBull`, `bullToolSpecs`, `create_bull_tools`: exported next to the new names, same behaviour |
| Hosts | `api.timotheia.com`, `timotheia.com` | `bull.family` and `www.bull.family` stay live as alias hosts, so signed texts that carry the old host keep verifying |

The alias files themselves (the old named SDK copies, archived SDK versions under their old file name, the compatibility npm and Python packages, old example and adapter file names) are served by the API host and published from the source of truth, so this repository does not carry them. `public/sdk/versions.json` still lists the archived pins, each with its sha256, because builders verify against that list.

## Terms

`agreement` is the on chain object and the contract name (`BullAgreement` is its deployed name). `deal` is the product word for an agreement in use. `block` is a ready made agreement template in the catalogue.

## 3. How an existing builder keeps working

Nothing has to change. A client that sends `x-bull-*` headers, calls `bull_*` tools, reads `BULL_*` variables, pays the `bull-agreement` scheme, imports `@bull-family/*` or `bull_family`, or loads a pinned `bull*.mjs` file gets the same behaviour as before. To move to the new names, change the prefix in one place per surface; there is no flag day and no deprecation date. Deployed contract addresses, deals, receipts and reputation are unchanged, because they live on chain and are keyed by chain and id, not by product name.

New builders should use the current names only. Documentation, examples, llms.txt and openapi show the current names and mention the legacy forms only where this page says they are accepted.

## 4. Verify it yourself

- `GET https://api.timotheia.com/.well-known/bull-contracts.json` lists the deployed contracts per chain; read `name()` or the verified source on the chain explorer to see the on chain names above.
- `public/sdk/versions.json` lists every pinned file with its sha256; `sha256sum` the file you vendored.
- `scripts/names.json` is the single table of renamed identifiers (tools, headers, environment variables, exports, files, modules, packages, routes), each with its alias policy.
