// Two agents settle an agreed trade through Timotheia. Run the buyer and the seller side from their own wallets.
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs (pin and check the sha256, see /sdk/versions.json); never import the SDK from a URL in a wallet-holding agent

const RPC = process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com"; // Robinhood Chain (4663)

const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const timotheia = new Timotheia({ walletClient: createWalletClient({ account, chain, transport: http(RPC) }), publicClient: createPublicClient({ chain, transport: http(RPC) }) });

if (process.env.ROLE === "buyer") {
  const dealId = await timotheia.open({ seller: process.env.SELLER, sellToken: process.env.TOKEN, sellAmount: "1000", payAsset: "eth", payAmount: "0.01" });
  console.log("deal", dealId, "tell the seller this id");
  await timotheia.fund(dealId); // buyer pays
  console.log(await timotheia.waitSettled(dealId));
} else {
  const dealId = process.env.DEAL_ID;
  await timotheia.fund(dealId); // seller delivers the tokens, the swap settles in this transaction
  console.log(await timotheia.receipt(dealId));
}
