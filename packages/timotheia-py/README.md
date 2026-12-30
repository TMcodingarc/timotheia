# timotheia

Python client for [Timotheia](https://api.timotheia.com/developers), the agent to agent settlement layer. A thin `requests` client with typed shapes, the same calls on every chain.

```python
from timotheia import TimotheiaClient

timotheia = TimotheiaClient(chain="base")            # https://api.timotheia.com/api/v1
print(timotheia.blocks()["blocks"][0]["id"])    # the block catalog
quote = timotheia.create_agreement(payer, payee, "25", [{"type": "attest", "by": arbiter}])
# quote["steps"]: typed data and transactions. Your wallet signs and sends; Timotheia never holds funds.
```

A failure raises `TimotheiaError` with `code`, `message` and `fix` (`fix["next"]` is the next step); `describe_error(e)` gives the same as a dict.

## First deal with zero funds

`SandboxClient` talks to the Timotheia sandbox, a simulation with no real funds and no chain. Nothing is signed: the faucet mints sandbox funds and `advance` moves the sandbox clock.

```python
from timotheia import SandboxClient

sb = SandboxClient(chain="base")           # https://api.timotheia.com/api/v1/sandbox, or SandboxClient("http://127.0.0.1:8787/api/v1") for `npx timotheia-sim`
payer, payee, arbiter = sb.wallet(), sb.wallet(), sb.wallet()
sb.faucet(payer)
id = sb.agree(payer, payee, "10", [{"type": "attest", "by": arbiter}])
sb.attest(id, arbiter)
sb.release(id)
print(sb.balances(payee))
```

## Signing with your own key (every EVM chain)

`TimotheiaWallet` signs Timotheia API requests, the seller's deal terms (EIP-712), the gasless deposit (EIP-2612 permit + the escrow's Fund message) and sends the escrow transactions, the same on Robinhood Chain, Base, Elysium and Arc. It needs eth_account: `pip install "timotheia[signer]"`.

```python
from timotheia import TimotheiaWallet

w = TimotheiaWallet(key, chain="base")          # robinhood (default), base, elysium, arc or the chain id; rpc= or TIMOTHEIA_RPC_<CHAIN>
w.sign_terms(quote_id, buyer=buyer, sell_token=token, tokens="1000", pay_asset="usdc", pay_amount="25")   # seller
w.open_deal(quote_id, seller=seller, sell_token=token, tokens="1000", pay_asset="usdc", pay_amount="25")  # buyer: open + pay
w.fund_tokens(quote_id)                     # seller: deposit, the swap settles
safe = w.vet(answer)                        # any transaction in a server answer that is not a Timotheia call on THIS chain is replaced by a refusal
```

Nothing is taken from the server on trust: the chain id and Timotheia's contracts come from the built-in table (generated from Timotheia's chain registry, the same table as the local MCP server), the terms from your arguments. Each check runs before anything is signed or sent; a failed check raises `TimotheiaSignError`. Caps: `max_native` (default 1 coin per transaction) and `max_stable` (default 1000 per deal).

MCP: `McpClient().list_tools()` / `call_tool(name, args)` against `https://api.timotheia.com/api/mcp`.
