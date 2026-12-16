// x402 BUYER for the Timotheia scheme "timotheia-agreement" (also accepts the older name "bull-agreement") (Base, USDC). Needs: npm i viem, Node 18+.
//   BUYER_KEY=0x... node x402-buyer.mjs http://localhost:4021/report
// The buyer wallet needs USDC and a little ETH on Base (protocol fee min $0.05 in ETH, plus gas). Use throwaway keys and tiny amounts.
// Buyer on Robinhood Chain? The seller still names Base (eip155:8453, USDC): bridge USDG to USDC on Base first (timotheia.bridge, see crosschain-base-to-robinhood.mjs), then run this unchanged.
// Safety: transactions returned by the facilitator are checked here (chain, target contracts, approval size) before anything is sent.
import { createWalletClient, createPublicClient, http, parseAbi, parseEventLogs, decodeFunctionData } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";

const FAC = "https://api.timotheia.com/api/x402";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const AGREEMENT = "0x81d4a3a3b4cdd43c32b14949a15521b4ce7a1391"; // Timotheia Agreement on Base
const url = process.argv[2];
if (!url) throw new Error("usage: node x402-buyer.mjs <url>");
const account = privateKeyToAccount(process.env.BUYER_KEY);
const wallet = createWalletClient({ account, chain: base, transport: http(process.env.BASE_RPC) });
const pub = createPublicClient({ chain: base, transport: http(process.env.BASE_RPC) });
const low = (x) => String(x || "").toLowerCase();
const EV = parseAbi(["event AgreementCreated(uint256 indexed id, address indexed payer, address indexed payee, address asset, uint256 amount, uint64 expiry, bytes32 termsHash)"]);

// 1. Ask for the resource, expect 402 with accepts[]
let res = await fetch(url);
if (res.status !== 402) { console.log(res.status, await res.text()); process.exit(0); }
const hdr = res.headers.get("payment-required");
const challenge = hdr ? JSON.parse(Buffer.from(hdr, "base64").toString("utf8")) : await res.json();
const rq = (challenge.accepts || []).find((a) => ["timotheia-agreement", "bull-agreement"].includes(a.scheme) && a.network === "eip155:8453");
if (!rq) throw new Error("The seller does not offer the timotheia-agreement scheme on Base.");
if (low(rq.asset) !== USDC) throw new Error("Unexpected asset " + rq.asset);
console.log("price", Number(rq.amount) / 1e6, "USDC, arbiter", rq.extra?.arbiter);

// 2. Ask Timotheia for the transactions that lock the payment
const prep = await fetch(FAC + "/prepare", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ payer: account.address, paymentRequirements: rq }) }).then((r) => r.json());
if (!prep.steps) throw new Error("prepare failed: " + JSON.stringify(prep));

// 3. Check the WHOLE plan before anything is sent: exactly [approve, createAgreement], the create step decoded (payee, asset, amount, one "unless" window by the arbiter the seller named,
//    the quoted fee as the only ETH value, fee quote not expired). Then send, and read the AgreementCreated event of EVERY receipt.
const FN = parseAbi(["function createAgreement((address payee,address asset,uint256 amount,uint64 expiry,bytes32 termsHash,(uint8 kind,address target,bytes data,uint256 value)[] conditions) p,(uint256 feeWei,uint64 expiry,bytes sig) q) payable returns (uint256)"]);
const MAX_FEE_WEI = BigInt(Math.round(Number(process.env.BUYER_MAX_FEE_ETH || "0.01") * 1e18)); // most ETH the protocol fee may be (default 0.01 ETH)
const price = BigInt(rq.amount);
if (!Array.isArray(prep.steps) || prep.steps.length !== 2 || prep.steps[0]?.name !== "approve" || prep.steps[1]?.name !== "createAgreement") throw new Error("unexpected steps: expected exactly approve then createAgreement");
for (const { name, transaction: tx } of prep.steps) {
  if (Number(tx.chainId) !== 8453) throw new Error("wrong chain in step " + name);
  const data = String(tx.data || "");
  if (name === "approve") {
    if (low(tx.to) !== USDC || BigInt(tx.value || "0") !== 0n || !/^0x095ea7b3[0-9a-fA-F]{128}$/.test(data) || "0x" + data.slice(34, 74).toLowerCase() !== AGREEMENT || BigInt("0x" + data.slice(74, 138)) > price) throw new Error("unexpected approve step");
  } else {
    if (low(tx.to) !== AGREEMENT) throw new Error("unexpected target " + tx.to);
    const { args } = decodeFunctionData({ abi: FN, data });
    const [p, q] = args, arb = low(rq.extra?.arbiter);
    if (low(p.payee) !== low(rq.payTo) || low(p.asset) !== USDC || p.amount !== price) throw new Error("the create step has another payee, asset or amount than the offer");
    if (p.conditions.length !== 1 || Number(p.conditions[0].kind) !== 5 || low(p.conditions[0].target) !== arb) throw new Error("the create step has conditions other than one objection window by the arbiter the seller named");
    if (BigInt(tx.value || "0") !== q.feeWei || q.feeWei > MAX_FEE_WEI) throw new Error("the create step carries another ETH value than the quoted fee, or the fee is above BUYER_MAX_FEE_ETH");
    if (Number(q.expiry) <= Math.floor(Date.now() / 1000)) throw new Error("the fee quote has expired");
  }
}
const logs = [];
for (const { name, transaction: tx } of prep.steps) {
  const hash = await wallet.sendTransaction({ to: tx.to, data: String(tx.data || ""), value: BigInt(tx.value || "0") });
  const receipt = await pub.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("transaction failed " + hash);
  logs.push(...receipt.logs);
  console.log(name, hash);
}
const created = parseEventLogs({ abi: EV, logs, eventName: "AgreementCreated" }).filter((l) => low(l.address) === AGREEMENT);
const ev = created[0];
if (created.length !== 1 || low(ev.args.payer) !== low(account.address) || low(ev.args.payee) !== low(rq.payTo) || low(ev.args.asset) !== USDC || ev.args.amount !== price) throw new Error("the created agreement does not match the offer");

// 4. Retry with the PAYMENT-SIGNATURE header: the seller verifies the lock on Base and serves
const payload = { x402Version: 2, accepted: rq, payload: { agreementId: String(ev.args.id) } };
res = await fetch(url, { headers: { "PAYMENT-SIGNATURE": Buffer.from(JSON.stringify(payload)).toString("base64") } });
console.log(res.status, await res.text());
