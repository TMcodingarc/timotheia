// Adapter template: wire YOUR implementation of the Timotheia Agreement Protocol (spec version 0.1) into the suite. CC0-1.0.
//   1. Copy this file, for example to my-adapter.mjs, and fill the functions you implement.
//   2. Run:  node conformance/run.mjs ./my-adapter.mjs
// A function you leave out is reported as skipped (its vectors are not run). `--strict` turns every skipped vector into a failure.
// Every function takes ONE JSON object (the `input` of a vector) and returns ONE JSON value (compared with the `expected` of the vector).
// It may be async. Hex values are 0x lowercase strings. Amounts are decimal strings of raw units. Never read the network: the suite is offline.

export default {
  name: "my implementation",

  // keccak-256 of the UTF-8 bytes of `text`.                                   returns { hash }
  // keccak256Utf8: ({ text }) => ({ hash: "0x..." }),

  // spec 6: the text the agreement's termsHash commits to, and its keccak-256.   returns { text, hash }
  //   x402|<payTo lowercase>|<nonce>|<resource, first 200 characters>
  // x402TermsText: ({ payTo, nonce, resource }) => ({ text, hash }),

  // spec 6: is `nonce` a valid one-time seller nonce?                             returns { valid }
  // x402NonceValid: ({ nonce }) => ({ valid: true }),

  // spec 6: is `scheme` a scheme name this implementation accepts?                returns { accepted }
  // x402SchemeAccepted: ({ scheme }) => ({ accepted: true }),

  // The key of a deal: keccak256(abi.encode(settlement, chainKey, dealId)) with the ids as bytes32.
  //   input { chainKey, settlement, dealId }                                      returns { chainKeyHash, settlementId, dealKey }
  // dealKey: ({ chainKey, settlement, dealId }) => ({ chainKeyHash, settlementId, dealKey }),

  // spec 5: the receipt as EIP-712 typed data.   input { facts }                  returns { domain, types, primaryType, message }
  // receiptTypedData: ({ facts }) => ({ domain, types, primaryType, message }),

  // spec 5: the EIP-712 digest of the receipt.   input { facts }                  returns { digest }
  // receiptDigest: ({ facts }) => ({ digest }),

  // spec 5: receipt facts from the logs of one agreement.
  //   input { meta: { chain, contract, dealId }, logs: [{ name, args, txHash, blockNumber }], blockTimes: { "<blockNumber>": unixSeconds } }
  //   returns { ok: true, facts, digest } or { ok: false, code: "not_settled" | "incomplete" }
  // receiptFactsFromLogs: (input) => ({ ok: true, facts, digest }),

  // spec 5: does `signature` over the raw 32-byte `digest` recover to `signer`?   returns { valid }
  // verifyReceiptSignature: ({ digest, signature, signer }) => ({ valid: true }),

  // spec 2 to 4: the lifecycle of one agreement. Times are seconds after creation (creation = 0).
  //   input { amount, expiryAfter, conditions: [{ type, ... }], steps: [{ t, op, by, index? }] }   (see README for the shape)
  //   returns one { ok, status, paid } per step: ok = the step did not revert; status after it; paid = null or { to: "payee" | "payer", amount }
  // runLifecycle: (scenario) => [{ ok, status, paid }],

  // spec 2: the protocol fee for a value in USD.                                  returns { swapBps, swapFeeUsd, agreementFeeUsd }
  // protocolFee: ({ valueUsd }) => ({ swapBps: 0, swapFeeUsd: 0, agreementFeeUsd: 0 }),

  // spec 6: verify an x402 payment against chain state that the vector supplies (so the check is offline).
  //   input { now, supportedNetworks, body, chain: { agreement, conditions, objected } | null, usedNonces: [{ payTo, nonce, agreementId }] }
  //   `chain` is what YOUR code would have read from the chain; null = the chain could not be read.
  //   returns { isValid, invalidReason?, payer?, agreementId?, releasableAt?, released? }
  // x402Verify: (input) => ({ isValid: true, ... }),
};
