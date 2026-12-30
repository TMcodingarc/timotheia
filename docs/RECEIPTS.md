# Settlement receipts and agreement events

Two read-only surfaces for agent-to-agent settlement. Both are designed once against the chain registry (`lib/chainreg.ts`) and behave the same on every listed chain; the chain is an adapter.

## Settlement receipts

`GET /api/v1/receipts/{chain}/{id}` (MCP `bull_agreement_receipt`, SDK `bull.settlementReceipt(id)`). `id` is the agreement id; on a chain that identifies agreements by account (Solana) it is the agreement account address or `payer:nonce`. `?contract=` selects an older agreement contract of the chain (ids restart in every contract). The older `GET /api/v1/receipts/{dealId}?chain=` for escrow deals (delivery_vs_payment) is unchanged.

A receipt exists for a CLOSED agreement: `release` (paid to the payee, every condition was true) or `refund` (sent back to the payer after the expiry). An open agreement answers `not_settled` (409).

### What is in it (`lib/receipt.ts`)

| field | source on chain |
| --- | --- |
| chain | chain registry key |
| kind | `agreement` |
| contract | the agreement contract (EVM, lowercase) or program id |
| dealId | agreement id, or account address |
| payer, payee, asset | `AgreementCreated` (asset `0x000...0` = native coin) |
| amount | `Released` / `Refunded` amount, raw units (decimal string) |
| txHash | transaction that emitted `Released` / `Refunded` |
| releaseType | `release` or `refund` |
| timestamp | block time (EVM) or transaction block time (Solana), unix seconds |

It is an EIP-712 message: domain `{ name: "Timotheia Receipt", version: "1" }`, primary type `TimotheiaReceipt`, every member a `string` except `timestamp` (`uint64`). The digest is `keccak256(0x1901 || domainSeparator || hashStruct(message))`. The response carries `eip712` (domain, types, primaryType, message), `digest`, and `verify.steps`: the exact `eth_getLogs` topics (EVM) or the program events (Solana) to read.

### Recompute it without trusting Timotheia

1. Read the logs named in `verify.steps` from any RPC.
2. Build the message from them (the `verify.fields` map says which field comes from which log).
3. Compute the EIP-712 digest with any library (for example viem `hashTypedData`, ethers `TypedDataEncoder.hash`).
4. It must equal `digest`. No signature is needed for this.

`tests/receipts.cjs` recomputes receipts from mocked logs with an independent encoder and checks the generic encoder against the vector in EIP-712 itself.

### Optional signature

If the server has `RECEIPT_SIGNING_KEY`, the response also has `signer` and `signature`: a secp256k1 signature over the raw 32-byte digest (`recoverAddress({ hash: digest, signature })` returns `signer`). The signer address is published in `/.well-known/bull-contracts.json` as `receiptSigner` (only while the key is configured). Without the key, `signer` and `signature` are `null` and the receipt is still complete. The signature only says that Bull's key saw the same facts; the chain is the proof.

The key is read from the environment only. It is never logged, stored or returned, and no code path writes it anywhere.

### Owner step: create and set the receipt signing key

Use a NEW key that holds no funds and is not the relayer key or any wallet key. It signs digests only.

1. On your own machine generate one: `openssl rand -hex 32` (or `cast wallet new`, keep only the private key).
2. Vercel > Project > Settings > Environment Variables: add `RECEIPT_SIGNING_KEY` = the 64 hex characters (with or without `0x`), Production. Never paste it into a chat, an issue or a file in the repository.
3. Redeploy. Check `https://www.bull.family/.well-known/bull-contracts.json`: `receiptSigner.address` is the address of the key. Check one receipt: `signer` equals that address.
4. Rotation: set a new value and redeploy; old receipts keep their digest (recomputable), their old signatures verify against the old address (publish it in your records before you rotate).

Remove the variable and redeploy to stop signing: `receiptSigner` disappears and `signature` is `null` again.

### Formats (data only: no write, no gas)

- `formats.erc8004Feedback` (releases only): the payer's feedback about the payee as an ERC-8004 reputation entry (`value` 100, `valueDecimals` 0, `tag1` `bull-settlement`, `tag2` `release`, proof of payment, `feedbackHash` = receipt digest) plus the `giveFeedback` arguments. The payee's ERC-8004 `agentId` and `agentRegistry` are not known to Bull: pass them as `?agentId=` and `?agentRegistry=` (and `?feedbackURI=`) and they are copied in. Posting it is the payer's own transaction.
- `formats.easAttestation`: schema string, ordered fields and values for an EAS-style schema encoder (`recipient` is the payee when it is an EVM address). Nothing is attested by the response.

## Agreement events

`GET /api/v1/agreements/{id}/events?chain=<key>` (`lib/agrevents.ts`, `lib/sse.ts`).

- Default `Accept: text/event-stream`: Server-Sent Events. Events: `agreement.created`, `.attested`, `.objected`, `.voted`, `.ready`, `.released`, `.refunded` (the webhook names of `lib/agrfeed.ts`, plus the condition events the contracts log). `retry:` first, `: keep-alive` comments after 15 s of silence.
- Bounded lifetime: about 50 seconds (`EVENTS_STREAM_SECONDS`, 5 to 55, to match the function's `maxDuration` of 60), then `event: reconnect` with `{ lastEventId, retryMs }` and the stream closes.
- Resume: `Last-Event-ID` header (EventSource sends it by itself) or `?after=<id>`. Event ids are cursors: EVM `<block>-<logIndex>`, Solana `<signature>.<eventIndex>`. Events after the cursor are replayed from the chain's logs; nothing is lost or repeated. `agreement.ready` is derived from the agreement state (not a log): its id is `<last logged event id>.ready`, so it is delivered once per state.
- `event: end` when the agreement is closed and every event was delivered: do not reconnect.
- `?format=json` (or `Accept: application/json`): one page `{ events, cursor, more, done, pollAfterSeconds }`; call again with `?after=<cursor>`. MCP `bull_agreement_events` uses this form.
- SDK: `bull.agreementEvents(id)` and `watchAgreementEvents(id, { chain })` (async iterator; reconnects with Last-Event-ID, falls back to polling when the runtime cannot stream).
- Signed webhooks (`POST /api/v1/agreements/watch`) are unchanged and use the same event names.
- Streams (`/api/v1/streams`) do not share the agreement feed (a stream has withdraw, pause and cancel events, not conditions), so there is no stream event feed in this change.

### Chain parity

| | EVM chains | Solana |
| --- | --- | --- |
| Source of events | contract logs of the agreement id (`eth_getLogs`, topic1 = id) | program events in the transactions of the agreement account |
| created / released / refunded | yes | yes (`AgreementCreated`, `Settled`) |
| attested / objected / voted | yes (logged by the contract) | not emitted by the program, so not in the feed; the condition state is in `GET /api/v1/agreements/{id}` while the account exists |
| ready | from state | from state (`releaseTransaction` present) |
| after closing | logs stay | the account is closed; events and receipts come from its transactions |

Solana differs only where the program itself emits no event. NEAR has no Timotheia contracts, so it has no agreement events or receipts (the registry does not resolve it for deals).

### Limits

On a node that refuses a whole-range `eth_getLogs` the first read of an agreement walks the range in 50,000 block windows, newest first, and stops at the `AgreementCreated` log. A Solana transaction log that the runtime cut ("Log truncated") is refused (`unavailable` on the stream, `logs_truncated` on a receipt) instead of guessed.
