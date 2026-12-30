// CC0-1.0 (public domain dedication), like the spec text.
// Adapter for the reference implementation in conformance/lib (plain JS, written from the spec and cross-checked against the repository code).
// Every function takes one JSON object (the vector input) and returns one JSON value. See conformance/README.md for what each function must return.
import * as R from "./lib/reference.mjs";

export default {
  name: "reference (conformance/lib)",
  keccak256Utf8: ({ text }) => ({ hash: R.keccak256Utf8(text) }),
  x402TermsText: (i) => { const text = R.x402TermsText(i); return { text, hash: R.keccak256Utf8(text) }; },
  x402NonceValid: ({ nonce }) => ({ valid: R.x402NonceValid(nonce) }),
  x402SchemeAccepted: ({ scheme }) => ({ accepted: R.x402SchemeAccepted(scheme) }),
  dealKey: (i) => R.dealKey(i),
  receiptTypedData: ({ facts }) => R.receiptTypedData(facts),
  receiptDigest: ({ facts }) => ({ digest: R.receiptDigest(facts) }),
  receiptFactsFromLogs: (i) => R.receiptFactsFromLogs(i),
  verifyReceiptSignature: (i) => ({ valid: R.verifyReceiptSignature(i) }),
  runLifecycle: (i) => R.runLifecycle(i),
  protocolFee: (i) => R.protocolFee(i),
  x402Verify: (i) => R.x402Verify(i),
};
