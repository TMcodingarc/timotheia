// x402 SELLER with the Timotheia scheme "timotheia-agreement" (Base, USDC). No dependencies, Node 18+.
// What the buyer gets: its USDC is locked in an escrow that ONLY your named arbiter can object to. The buyer cannot take it back alone,
// so you can serve as soon as /verify says "valid". When the window is over and the arbiter did not object, you are paid automatically.
//
//   SELLER_WALLET=0xYourWallet ARBITER=0xThirdWallet node x402-seller.mjs      (ARBITER must differ from you and from any buyer)
//   then:  node x402-buyer.mjs http://localhost:4021/report
// 
import http from "node:http";
import { randomBytes } from "node:crypto";

const FAC = "https://api.timotheia.com/api/x402";
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAY_TO = process.env.SELLER_WALLET;
const ARBITER = process.env.ARBITER;
if (!/^0x[0-9a-fA-F]{40}$/.test(PAY_TO || "") || !/^0x[0-9a-fA-F]{40}$/.test(ARBITER || "")) throw new Error("Set SELLER_WALLET and ARBITER (two different 0x addresses).");
const PRICE = "50000"; // 0.05 USDC (6 decimals)
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const issued = new Map(); // nonce -> requirements we offered. A nonce is valid for ONE served response.

function offer(resource) {
  const nonce = randomBytes(16).toString("hex"); // new per request, 8 to 64 chars A-Za-z0-9_-
  const rq = { scheme: "timotheia-agreement", network: "eip155:8453", asset: USDC_BASE, amount: PRICE, payTo: PAY_TO, maxTimeoutSeconds: 3600, extra: { nonce, arbiter: ARBITER, windowSeconds: 3600, maxWindowSeconds: 86400, resource } };
  issued.set(nonce, rq);
  return rq;
}
const post = (path, body) => fetch(FAC + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());

http.createServer(async (req, res) => {
  const resource = new URL(req.url, "http://x").pathname;
  if (resource !== "/report") { res.writeHead(404).end(); return; }
  const sig = req.headers["payment-signature"];
  if (!sig) {
    const rq = offer(resource);
    const body = { x402Version: 2, error: "payment required", resource: { url: `http://${req.headers.host || "localhost:4021"}${resource}` }, accepts: [rq] };
    res.writeHead(402, { "content-type": "application/json", "payment-required": b64(body) }).end(JSON.stringify(body));
    return;
  }
  try {
    const payload = JSON.parse(Buffer.from(String(sig), "base64").toString("utf8"));
    const nonce = payload?.accepted?.extra?.nonce;
    const rq = issued.get(nonce); // use OUR stored offer, never the client's copy
    if (!rq) { res.writeHead(402).end(JSON.stringify({ error: "unknown or used nonce" })); return; }
    issued.delete(nonce); // take the nonce BEFORE any await: parallel requests must not be served twice with one payment
    let v;
    try { v = await post("/verify", { x402Version: 2, paymentPayload: payload, paymentRequirements: rq }); }
    catch (e) { issued.set(nonce, rq); throw e; }
    if (!v.isValid) { issued.set(nonce, rq); res.writeHead(402, { "content-type": "application/json" }).end(JSON.stringify(v)); return; }
    console.log("locked, agreement", v.extra?.agreementId, "payer", v.payer, "releasable at", v.extra?.releasableAt); // scheme data is under `extra` in the /verify answer
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ report: "Q4 summary: all green.", agreementId: v.extra?.agreementId }));
    // Payment: Timotheia's keeper pays you after the window. To trigger it yourself once the window is over:
    //   await post("/settle", { x402Version: 2, paymentPayload: payload, paymentRequirements: { ...rq, extra: { ...rq.extra, step: "release" } } });
  } catch (e) {
    res.writeHead(400).end(JSON.stringify({ error: String(e?.message || e) }));
  }
}).listen(4021, () => console.log("x402 seller on http://localhost:4021/report  (price 0.05 USDC, arbiter " + ARBITER + ")"));
