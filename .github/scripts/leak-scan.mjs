// Fails the build if a change contains key shaped values, private path references or operator identifiers.
import fs from "node:fs"; import path from "node:path";
const bad = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key block"],
  [/gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}/, "github token"],
  [/AKIA(?!IOSFODNN7EXAMPLE)[0-9A-Z]{16}/, "aws key"],
  [/sk-ant-[A-Za-z0-9_-]{20,}/, "anthropic key"],
  [/(PRIVATE_KEY|SECRET_KEY)[A-Za-z_]*["' :=]+(0x)?[0-9a-fA-F]{64}/, "key assignment"],
  [/\[([0-9]{1,3},){60,}[0-9]{1,3}\]/, "keypair array"],
  [/OWNER_LIST_TOKEN|BOARD_WALLET_KEY|BOUNTY_GITHUB_TOKEN|bull-470c/, "operator identifier"],
];
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.name === ".git" || e.name === "node_modules" ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const found = [];
for (const f of walk(".")) {
  if (f.endsWith("leak-scan.mjs")) continue;
  if (/\.(png|jpg|ico|woff2?|pdf|zip|wasm)$/i.test(f) || f.includes("public/sdk/v/")) continue;
  const s = fs.readFileSync(f, "utf8");
  for (const [re, why] of bad) if (re.test(s)) found.push(`${f}: ${why}`);
}
if (found.length) { console.error("leak scan failed:\n" + found.join("\n")); process.exit(1); }
console.log("leak scan: clean");
