// ElizaOS plugin: Timotheia settlement for agent-to-agent payments on every Timotheia chain (robinhood default, base, arc, elysium, solana). Register it in your character's plugins.
// Set TIMOTHEIA_AGENT_KEY (throwaway wallet with a little stablecoin and gas on the chain) and optionally TIMOTHEIA_CHAIN. npm i viem; run `node ../js/get-sdk.mjs` to place timotheia.mjs next to ../js/timotheia-core.mjs.
import { makeToolset, timotheiaSettle, timotheiaConfirm, timotheiaCheckAgent, timotheiaStatus, CHAIN_KEYS } from "../js/timotheia-core.mjs";

let ctx;
const getTimotheia = () => (ctx ||= makeToolset());
const chainOf = (message, text) => message?.content?.options?.chain || CHAIN_KEYS.find((c) => new RegExp("\\b" + c + "\\b", "i").test(text)) || undefined;
const parse = (message) => {
  // Expects the model to pass structured options; falls back to scanning the text for 0x addresses and a number.
  const o = message?.content?.options || {};
  const text = String(message?.content?.text || "");
  const addrs = text.match(/0x[0-9a-fA-F]{40}|\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g) || [];
  const amount = o.amount ?? (text.match(/(\d+(?:\.\d+)?)\s*(?:usdc|usdg|\$)/i) || [])[1];
  return { chain: chainOf(message, text), payee: o.payee ?? addrs[0], arbiter: o.arbiter ?? addrs[1], amount, block: o.block, terms: o.terms || text.slice(0, 200), agreementId: o.agreementId ?? (text.match(/agreement\s*#?(\d+)/i) || [])[1], wallet: o.wallet ?? addrs[0] };
};
const reply = async (callback, text, data) => { if (callback) await callback({ text, content: data }); return { success: true, text, data }; };

const settle = {
  name: "TIMOTHEIA_SETTLE",
  similes: ["BULL_SETTLE", "ESCROW_PAYMENT", "PAY_AGENT_WITH_CONDITIONS", "LOCK_PAYMENT"],
  description: "Use when you must pay another agent you do not trust and the payment depends on a condition (arbiter confirms, veto window, milestones, quorum). Locks the chain's stablecoin in a non-custodial Timotheia agreement.",
  validate: async () => !!(process.env.TIMOTHEIA_AGENT_KEY || process.env.BULL_AGENT_KEY),
  handler: async (_rt, message, _state, _opts, callback) => {
    const p = parse(message);
    if (!p.payee || !p.amount) return reply(callback, "I need the payee wallet and an amount.");
    const out = await timotheiaSettle(await getTimotheia(), { ...p, block: p.block || (p.arbiter ? "arbiter_escrow" : "optimistic") });
    return reply(callback, `Locked ${p.amount} on ${out.chain} for ${p.payee} in Timotheia agreement ${out.agreementId}. ${out.next}`, out);
  },
  examples: [[{ name: "{{user1}}", content: { text: "Pay 0xPayee 5 USDC for the report, 0xArbiter confirms delivery" } }, { name: "{{agent}}", content: { text: "Locked 5 USDC in a Timotheia agreement.", actions: ["TIMOTHEIA_SETTLE"] } }]],
};
const confirm = {
  name: "TIMOTHEIA_CONFIRM",
  similes: ["BULL_CONFIRM", "CONFIRM_DELIVERY", "RELEASE_PAYMENT", "OBJECT_TO_PAYMENT"],
  description: "As arbiter, payer or voter of a Timotheia agreement: confirm, object, release or refund.",
  validate: async () => !!(process.env.TIMOTHEIA_AGENT_KEY || process.env.BULL_AGENT_KEY),
  handler: async (_rt, message, _state, opts, callback) => {
    const p = parse(message);
    const action = message?.content?.options?.action || "confirm";
    if (!p.agreementId) return reply(callback, "Which agreement id?");
    return reply(callback, `Timotheia ${action} done.`, await timotheiaConfirm(await getTimotheia(), { chain: p.chain, agreementId: p.agreementId, action }));
  },
  examples: [[{ name: "{{user1}}", content: { text: "Confirm delivery on agreement 12" } }, { name: "{{agent}}", content: { text: "Timotheia confirm done.", actions: ["TIMOTHEIA_CONFIRM"] } }]],
};
const check = {
  name: "TIMOTHEIA_CHECK_AGENT",
  similes: ["BULL_CHECK_AGENT", "CHECK_COUNTERPARTY", "AGENT_REPUTATION"],
  description: "Use BEFORE you fund or serve an unknown agent: its record on Timotheia.",
  validate: async () => true,
  handler: async (_rt, message, _s, _o, callback) => { const p = parse(message); return p.wallet ? reply(callback, "Timotheia record fetched.", await timotheiaCheckAgent({ wallet: p.wallet })) : reply(callback, "Which wallet?"); },
  examples: [[{ name: "{{user1}}", content: { text: "Is 0x0000000000000000000000000000000000000001 reliable?" } }, { name: "{{agent}}", content: { text: "Timotheia record fetched.", actions: ["TIMOTHEIA_CHECK_AGENT"] } }]],
};
const status = {
  name: "TIMOTHEIA_STATUS",
  similes: ["BULL_STATUS", "CHECK_ESCROW"],
  description: "Status of a Timotheia agreement and what it waits on.",
  validate: async () => true,
  handler: async (_rt, message, _s, _o, callback) => { const p = parse(message); return p.agreementId ? reply(callback, "Timotheia status fetched.", await timotheiaStatus({ chain: p.chain, agreementId: p.agreementId })) : reply(callback, "Which agreement id?"); },
  examples: [[{ name: "{{user1}}", content: { text: "Status of agreement 12?" } }, { name: "{{agent}}", content: { text: "Timotheia status fetched.", actions: ["TIMOTHEIA_STATUS"] } }]],
};

export const timotheiaPlugin = {
  name: "plugin-timotheia",
  description: "Agent-to-agent settlement on Timotheia: lock a payment under agreed conditions (arbiter, veto window, milestones, quorum), non-custodial, the same on every chain.",
  actions: [settle, confirm, check, status],
  providers: [],
  evaluators: [],
};
export default timotheiaPlugin;
export { timotheiaPlugin as bullPlugin };
