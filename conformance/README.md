# Timotheia Agreement Protocol: conformance suite

Licence: CC0-1.0 (public domain dedication), like the spec text. Spec: `public/spec.md`, version 0.1.

An offline check that an implementation of the spec behaves as the spec says, without our help. You give the suite an adapter (a small module that calls your code); the suite runs JSON test vectors against it and prints pass or fail per vector. Node 18 or newer, no network, no installs, no dependencies.

```
node conformance/run.mjs                      # the reference adapter (passes by construction)
node conformance/run.mjs ./my-adapter.mjs     # your implementation
node conformance/run.mjs ./my-adapter.mjs --strict          # a function you did not implement counts as failed
node conformance/run.mjs ./my-adapter.mjs --group=lifecycle --verbose
```

The last line is always `conformance: N passed, M failed`. The exit code is 0 when nothing failed. Without `--strict`, vectors of a function your adapter does not have are reported as skipped and not run: claim conformance only when nothing is skipped.

## Point it at your implementation

1. Copy `adapter.template.mjs` and fill the functions you implement. Each takes one JSON object (the `input` of a vector) and returns one JSON value (compared with the `expected` of the vector; it may be async). The comments in the template give the input and output of every function.
2. `adapter.reference.mjs` is a worked example. `lib/reference.mjs` is a plain JS implementation written from the spec text; read it next to the spec if a rule is unclear.
3. Run `node conformance/run.mjs ./my-adapter.mjs`.

Comparison: most groups must match exactly (same keys and values). Groups marked `subset` in their JSON file (`receipt_from_logs`, `fee_is_zero`, `x402_verify`) must contain every key of `expected`; extra keys in your answer, such as a human-readable message, are ignored.

## What it checks

Vectors are in `vectors/<group>.json`. Group names, the spec section and the adapter function:

| group | spec | function | checks |
| --- | --- | --- | --- |
| `keccak256` | all | `keccak256Utf8` | keccak-256 of UTF-8 text (short, block-size edges, multi-byte) |
| `x402_terms` | 6 | `x402TermsText` | the text and hash a `termsHash` commits to: payTo in lowercase, resource cut to 200 characters |
| `x402_nonce` | 6 | `x402NonceValid` | nonce: 8 to 64 characters of `A-Z a-z 0-9 _ -` |
| `x402_scheme` | 6 | `x402SchemeAccepted` | `timotheia-agreement` and the legacy `bull-agreement` are accepted, nothing else |
| `deal_key` | 4, 9 | `dealKey` | the deal key `keccak256(abi.encode(settlement, chainKey, dealId))` and its parts (chain key hash, settlement id for EVM, 32-byte and Solana ids) |
| `receipt_typed_data` | 5 | `receiptTypedData` | the EIP-712 typed data of a receipt (domain, member names and types) |
| `receipt_digest` | 5 | `receiptDigest` | the EIP-712 digest, for release, refund, native coin, large amounts, Solana values, and one vector per member showing that changing it changes the digest |
| `receipt_from_logs` | 5 | `receiptFactsFromLogs` | receipt facts only from the `AgreementCreated` and `Released` or `Refunded` logs and the block time; `not_settled`, `incomplete`; fields the log or the caller adds are not read |
| `receipt_signature` | 5 | `verifyReceiptSignature` | the optional signature over the raw digest recovers to the published signer (test key, no value) |
| `lifecycle` | 2 to 4 | `runLifecycle` | states Open, Released, Refunded; release and refund timing at the expiry second; who can attest, object and vote; `time_after`, `attest`, `unless`, `veto`, `quorum`; the paid amount and recipient; steps that revert change nothing |
| `fee_is_zero` | 2 | `protocolFee` | the protocol fee charged is 0 for every value; only network gas is paid |
| `x402_verify` | 6 | `x402Verify` | the trust boundary: verification decides from the chain state, never from what the client sends; every refusal reason; nonce single use |

Trust boundary: in `x402_verify` the vector supplies the chain state your code would have read (agreement, conditions, whether the arbiter objected) and the nonces already used. Vectors where the client adds claims (a payer, a status, an amount, a transaction hash, a chain state) expect the answer the chain state gives, not the claim. `receipt_from_logs` has the same rule for receipts.

`lifecycle` scenarios use times in seconds after creation (creation is 0) and named wallets (`payer`, `payee`, `arbiter`, `v1`, `v2`, `v3`, `stranger`, all different). Each step is `{ t, op, by, index? }`; the answer is one `{ ok, status, paid }` per step, where `ok` is false when the step would revert.

## Where the vectors come from

`gen-vectors.mjs` runs the repository's own code and writes the vectors: `lib/x402.ts` (terms, nonce, scheme names, verification), `lib/receipt.ts` (typed data, digest, facts from logs, signature check), `lib/timeval.ts` (deal key), `lib/fees.ts`, `lib/vesting.ts` and `lib/feeswitch.ts` (fee schedule and what is charged), and `packages/timotheia-sim` (the agreement lifecycle, which follows `contracts/BullAgreement.sol`). No expected value is typed in by hand. `node conformance/gen-vectors.mjs --check` fails when the files differ from what the code produces now. Only maintainers need it (it uses the repository's TypeScript loader); the vectors are plain JSON and `run.mjs` needs only Node.

`tests/conformance.cjs` (repository test) runs the check, the reference adapter, a set of deliberately wrong adapters that must fail, and a cross-check that the plain JS reference and the repository code agree on random inputs that are not in the vectors (60 per function).

## What it does not cover

- No on-chain execution. Contracts are not deployed or called. The lifecycle vectors come from the offline simulator that follows the contract rules; they check your logic against the spec, not a deployed contract. Contract tests live in `contracts/test`.
- Condition kinds that read other contracts (`CallGte`, `CallLte`, `CallGteHeld`, `CallLteHeld`, `DealSettled`) and `poke` are not covered.
- Creation rules (payee not zero or the contract, 1 to 8 conditions, quorum voter limits), the signed fee quote, and the claim and owed-amount payout path are not covered.
- Boundary values that spec 0.1 does not state in numbers (the slack allowed before a window starts, the minimum grace before a refund) are kept out of the vectors on purpose: vectors stay clear of them.
- "Character" in the 200-character resource cut means a UTF-16 code unit, as in the reference code; the vectors use no character outside the Basic Multilingual Plane.
- Solana, the x402 HTTP routes (`/verify`, `/settle`, `/supported`), the escrow swap and its consent signatures, streams, vesting, reputation and the MCP and REST surfaces are not covered.
- The suite shows that an adapter answers the vectors as the reference does. It does not prove the spec is complete or that an implementation is secure.
