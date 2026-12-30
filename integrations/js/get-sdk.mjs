// Downloads the Timotheia SDK files next to this script and checks their SHA-256 against the pinned list the server publishes (/sdk/versions.json).
//   node get-sdk.mjs                 -> timotheia.mjs (EVM chains)
//   node get-sdk.mjs --solana        -> also timotheia-solana.mjs
//   node get-sdk.mjs --sha256 <hex>  -> additionally require this exact hash for timotheia.mjs (compare with https://api.timotheia.com/llms.txt or GET /api/v1/trust)
// The files are immutable pinned copies (/sdk/v/<id>/timotheia.mjs): what you download is what the hash says, and a later change to the live file cannot reach you.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = "https://api.timotheia.com";
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

/** Returns [{ name, bytes, sha256, url }]; writes nothing when `write` is false. `f` is the fetch function (injectable). */
export async function getSdk({ solana = false, expectSha256, dir = dirname(fileURLToPath(import.meta.url)), site = SITE, f = globalThis.fetch, write = true } = {}) {
  const get = async (u) => { const r = await f(u, { redirect: "error", signal: AbortSignal.timeout(30000) }); if (!r.ok) throw new Error(`${u} answered ${r.status}`); return r; };
  const v = await (await get(site + "/sdk/versions.json")).json();
  const want = [["sdk", "timotheia.mjs", expectSha256]].concat(solana ? [["solana", "timotheia-solana.mjs"]] : []);
  const out = [];
  for (const [kind, name, pin] of want) {
    const id = v.latest?.[kind], e = (v[kind] || []).find((x) => x.id === id);
    if (!e || !/^\/sdk\/v\/[\w.-]+\/[\w.-]+\.mjs$/.test(e.url)) throw new Error(`no pinned ${kind} entry in versions.json`);
    if (pin && String(pin).toLowerCase() !== e.sha256) throw new Error(`the latest pinned ${name} has sha256 ${e.sha256}, not the ${pin} you expected. Nothing was written.`);
    const buf = Buffer.from(await (await get(site + e.url)).arrayBuffer());
    if (sha(buf) !== e.sha256 || buf.length !== e.bytes) throw new Error(`${name}: the downloaded file does not match its pinned hash. Nothing was written.`);
    out.push({ name, bytes: buf.length, sha256: e.sha256, url: site + e.url, buf });
  }
  if (write) for (const o of out) writeFileSync(join(dir, o.name), o.buf);
  return out.map(({ buf, ...rest }) => rest);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const a = process.argv.slice(2), i = a.indexOf("--sha256");
  getSdk({ solana: a.includes("--solana"), expectSha256: i >= 0 ? a[i + 1] : undefined }).then((r) => r.forEach((o) => console.log(`${o.name}  sha256 ${o.sha256}  (${o.bytes} bytes, ${o.url})`))).catch((e) => { console.error(e.message); process.exit(1); });
}
