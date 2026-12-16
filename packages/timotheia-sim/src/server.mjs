// A tiny node:http server around the fetch handler: `npx timotheia-sim` serves the simulator on http://127.0.0.1:8787.
import http from "node:http";
import { createSim } from "./index.mjs";

export function serve({ port = 8787, host = "127.0.0.1", sim = createSim() } = {}) {
  const server = http.createServer(async (req, res) => {
    try {
      const chunks = []; for await (const c of req) { chunks.push(c); if (chunks.reduce((n, x) => n + x.length, 0) > 65536) { res.writeHead(413).end(); return; } }
      const url = `http://${req.headers.host || host + ":" + port}${req.url}`;
      const r = await sim.handler(new Request(url, { method: req.method, headers: req.headers, ...(req.method === "GET" || req.method === "HEAD" ? {} : { body: Buffer.concat(chunks) }) }));
      res.writeHead(r.status, Object.fromEntries(r.headers.entries())); res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { res.writeHead(500, { "content-type": "application/json" }).end(JSON.stringify({ error: { code: "internal", message: String(e?.message || e) } })); }
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, host, () => resolve({ server, sim, port: server.address().port, url: `http://${host}:${server.address().port}`, close: () => new Promise((r) => server.close(() => r())) })); });
}
