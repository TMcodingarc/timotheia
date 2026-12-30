import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { writeFileSync } from "fs";
const k = generatePrivateKey();
writeFileSync("key.txt", k);
console.log("Schicke ETH an diese Adresse:", privateKeyToAccount(k).address);
