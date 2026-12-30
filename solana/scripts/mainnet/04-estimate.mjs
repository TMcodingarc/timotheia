#!/usr/bin/env node
// 04 - Cost estimate from LIVE mainnet RPC data, with one clear total in SOL and USD, and the funding instruction for the deployer wallet. Read-only: sends nothing.
//   * rent of the three programs (ProgramData 45 + len, Program 36, temporary Buffer 37 + len) from getMinimumBalanceForRentExemption
//   * transaction fees of the deploy (write transactions, retries x2, optional priority fee), the two initialize_config transactions, the treasury USDC token account
//   * the smoke test budget (hard caps in smoke-caps.cjs) and a safety margin
// Env: SOL_USD_PRICE=<number> (otherwise a live Coinbase spot price), PRIORITY_MICROLAMPORTS (default 5000, max 500000), RPC_URL.
// These are ESTIMATES (the CLI source was read, no real mainnet deploy ran from here). The first real run decides; the deploy step stops before spending if the wallet is short.
import fs from "node:fs";
import path from "node:path";
import { assertMainnetRpc, buildEstimate, dirs, getAccount, getBalance, getSolUsd, info, maskUrl, ok, readPubkeys, readSmokeCaps, rentExempt, rpcUrlFromEnv, roundUp01, run, say, solStr, usdStr,
  priorityFromEnv, ataAddress, USDC_MAINNET, PROGRAMS, die, warn, writeJson } from "./_mainnet.mjs";

await run(async () => {
  const { cfg, work } = dirs();
  say("1/4 Mainnet check and inputs");
  info(`RPC: ${maskUrl(rpcUrlFromEnv())}`);
  await assertMainnetRpc();
  ok("RPC is mainnet-beta");
  const pub = readPubkeys(cfg);
  const soSizes = {};
  for (const p of PROGRAMS) {
    const f = path.join(work, "target", "deploy", `${p}.so`);
    if (!fs.existsSync(f)) die(`missing ${f}`, "run 03-build.sh first");
    soSizes[p] = fs.statSync(f).size;
  }
  const price = await getSolUsd();
  const prio = priorityFromEnv();
  info(`SOL/USD ${price.price} (${price.source}); priority fee ${prio} micro-lamports per compute unit`);

  say("2/4 Live rent and fees");
  const treasuryLamports = await getBalance(pub.treasury);
  const ata = ataAddress(pub.treasury, USDC_MAINNET);
  const treasuryAtaExists = !!(await getAccount(ata));
  const caps = readSmokeCaps().caps;
  const e = await buildEstimate({
    soSizes, rent: (n) => rentExempt(n), treasuryLamports, treasuryAtaExists, priorityMicrolamports: prio,
    smoke: { fundA: caps.FUND_A_LAMPORTS, fundB: caps.FUND_B_LAMPORTS, netCap: caps.SOL_NET_LOSS_MAX },
  });
  for (const r of e.rows) console.log(`   ${r.name.padEnd(14)} ${String(r.len).padStart(8)} bytes   rent kept ${solStr(r.programData + r.program)}   temp buffer ${solStr(r.buffer)}   about ${r.writeTxs} transactions, fees up to ${solStr(r.fees)}`);

  say("3/4 What it costs (estimate)");
  const line = (label, l) => console.log(`   ${label.padEnd(58)} ${solStr(l).padStart(12)}   ${usdStr(l, price.price).padStart(9)}`);
  line("LOCKED for good (rent of 3 programs, 2 configs, treasury USDC account)", e.locks);
  line("SPENT (deploy + init transaction fees)", e.spent);
  line("SPENT by the smoke test (cap, expected far less)", e.smokeNetCap);
  line("REFUNDED to the deployer (temp buffer, unused smoke SOL)", e.refunded);
  if (e.treasuryTopUp > 0n) line("Sent to YOUR treasury (needs a minimum balance to receive fees)", e.treasuryTopUp);
  line("Safety margin", e.margin);
  console.log("   " + "-".repeat(84));
  const send = roundUp01(e.total);
  line("TOTAL the deployer wallet must hold before step 05", e.total);
  line("=> SEND THIS MUCH to the deployer (rounded up to 0.1 SOL)", send);
  const net = e.locks + e.spent + e.smokeNetCap + e.treasuryTopUp;
  line("Real cost after refunds (locked + spent)", net);
  console.log(`\n   Also needed for the smoke test: ${(Number(readSmokeCaps().usdcTotal(process.env)) / 1e6).toFixed(2)} USDC (mainnet USDC, mint ${USDC_MAINNET}) sent to the DEPLOYER address; hard cap ${Number(caps.USDC_BASE_MAX) / 1e6} USDC. Almost all of it comes back.`);

  say("4/4 Funding status");
  const bal = await getBalance(pub.deployer);
  console.log(`   deployer address (send SOL here, PUBLIC): ${pub.deployer}`);
  console.log(`   deployer balance now: ${solStr(bal)}   needed: ${solStr(e.total)}`);
  if (bal >= e.total) ok("enough SOL: you can run 05-deploy.sh"); else warn(`SHORT by ${solStr(e.total - bal)}: send ${solStr(send - bal > 0n ? send - bal : 0n)} more to the address above, then run this script again.`);
  console.log("\n   Before you send: copy the address from THIS output (or from pubkeys.json), send a small test amount first if you like, and check the first and last 4 characters on the receipt.");
  console.log("   Send SOL on the SOLANA network (not Ethereum/BNB). From an exchange: withdraw SOL, network = Solana.");
  writeJson(path.join(cfg, "mainnet-estimate.json"), { writtenAt: new Date().toISOString(), solUsd: price.price, solUsdSource: price.source, totalLamports: e.total, sendLamports: send, lockedLamports: e.locks, spentLamports: e.spent, soSizes }, 0o600);
  info(`saved ${path.join(cfg, "mainnet-estimate.json")} (public data)`);
});
