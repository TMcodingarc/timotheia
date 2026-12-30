// Timotheia Solana setup: keys, wallet link, pins and a preflight in ONE script. Nothing is sent on-chain and no secret is printed.
//
//   1. npm i viem @solana/web3.js@1   (use version 1: @solana/web3.js 2 has no Keypair)   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs   and   curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs
//   2. node solana-setup.mjs
//      First run: creates two throwaway keys (Solana seed + EVM key of the SAME agent) in ./.timotheia-keys.json (file mode 600, never printed), prints the two ADDRESSES to fund, and the pins it read from
//      https://api.timotheia.com/api/v1/trust?chain=solana with a fingerprint to check on an explorer. Those values come from the server (trust on first use): check them, then run again with PINS_FINGERPRINT=<fingerprint>
//      and every later run refuses a changed value.
//   3. node solana-setup.mjs   again after funding: lists EVERY missing balance with the exact amount and the address to send it to, and checks the wallet link (LINK=1 links the two wallets once, both sign one text).
//      Settings: B_ADDRESS=0x... (the worker on Robinhood Chain; default: a placeholder address for the plan only), R_ADDRESS=0x... (reviewer), AMOUNT=1, SETTLEMENT=robinhood.
//   4. Then: node crosschain-solana-to-robinhood.mjs   (it reads the same key file and the same pins; DRY=0 executes).
// Throwaway keys and tiny amounts only. The key file is YOUR secret: do not share it, do not commit it.
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createTimotheia, newSeed, solSignerFromSeed, solWallet, pinsFromTrust, pinsFingerprint } from "./timotheia-solana.mjs";
import { Timotheia } from "./timotheia.mjs";

const FILE = process.env.KEYS_FILE || ".timotheia-keys.json";
let keys; if (existsSync(FILE)) keys = JSON.parse(readFileSync(FILE, "utf8"));
else { const s = newSeed(); keys = { A_SEED: s.seedHex, A_EVM_KEY: generatePrivateKey() }; writeFileSync(FILE, JSON.stringify(keys, null, 2), { mode: 0o600 }); chmodSync(FILE, 0o600); console.log("created", FILE, "(secret keys, mode 600, not printed)"); }
const signer = solSignerFromSeed(Buffer.from(keys.A_SEED, "hex")), aEvm = privateKeyToAccount(keys.A_EVM_KEY);
console.log("\nFund these two addresses (they are ONE agent):\n  Solana (USDC + a little SOL):", signer.address, "\n  Robinhood Chain (ETH for gas and the protocol fee):", aEvm.address);

const { pins, fingerprint, review } = await pinsFromTrust({ acknowledgeServerValues: true, bridgePrograms: ["relay"], expectFingerprint: process.env.PINS_FINGERPRINT || undefined });
console.log("\nPins read from the server (check them on an explorer):", JSON.stringify(review, null, 2), "\nfingerprint:", fingerprint, process.env.PINS_FINGERPRINT ? "(matches PINS_FINGERPRINT)" : "(run again with PINS_FINGERPRINT=" + fingerprint + " after you checked the values)");
console.log("bridgePrograms [\"relay\"] = Relay's Solana depository program, a constant of timotheia-solana.mjs (check the file's sha256).");

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const sol = await createTimotheia({ chain: "solana", pins, wallet: solWallet(signer, async () => { throw new Error("solana-setup.mjs never sends"); }) });
const evm = new Timotheia({ walletClient: createWalletClient({ account: aEvm, chain: robinhood, transport: http() }), publicClient: createPublicClient({ chain: robinhood, transport: http() }), chain: "robinhood" });
if (process.env.LINK === "1") console.log("\nlink:", JSON.stringify(await sol.ensureLinked({ evm })));
const B = process.env.B_ADDRESS || "0x000000000000000000000000000000000000dEaD", R = process.env.R_ADDRESS || aEvm.address;
const pf = await sol.preflight({ settlementChain: process.env.SETTLEMENT || "robinhood", sellerAddress: B, amount: process.env.AMOUNT || "1", template: "arbiter_escrow", arbiter: R, evm, terms: "preflight", expiryHours: 48 });
console.log("\nPreflight (read-only):\n" + pf.text);
process.exit(pf.ok ? 0 : 1);
