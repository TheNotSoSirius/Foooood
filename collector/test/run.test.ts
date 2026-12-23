// End to end without a browser: a stand-in backend, the real collector process.
// Stores without an adapter (Costco, a made-up Target) must be reported as "skipped"; no browser opens.
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { execFile } from "node:child_process";

let failures = 0;
const ok = (cond: unknown, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) failures++;
};

const posted: any[] = [];
let authOk = true;
let rejectResults = false;
let deferred = 0;
const UNSENT = mkdtempSync(join(tmpdir(), "foooood-unsent-"));
const server = createServer((req, res) => {
  if (req.headers.authorization !== "Bearer test-token") authOk = false;
  if (req.method === "GET" && req.url === "/admin/watch") {
    res.end(JSON.stringify({ terms: ["basmati rice", "toor dal"] }));
    return;
  }
  if (req.method === "GET" && req.url === "/admin/collect/jobs") {
    res.end(JSON.stringify({
      run_id: "run-1",
      stores: [{ id: "costco", name: "Costco", store_ref: null, location_label: null, zip: "60188" }, { id: "target", name: "Target", store_ref: null, location_label: null, zip: "60188" }],
      terms: ["basmati rice", "toor dal"],
    }));
    return;
  }
  if (req.method === "POST" && req.url === "/admin/collect/results") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const r = JSON.parse(body);
      if (rejectResults) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: "bad_request", message: "too many deals (max 300)" }));
        return;
      }
      posted.push(r);
      res.end(JSON.stringify({ store_id: r.store_id, status: r.status, accepted: 0, rejected: [], deferred }));
    });
    return;
  }
  res.statusCode = 404;
  res.end("{}");
});

const run = (extra: string[]) =>
  new Promise<{ code: number; out: string }>((resolve) => {
    const port = (server.address() as any).port;
    execFile(
      "npx", ["tsx", "src/index.ts", ...extra],
      { env: { ...process.env, FOOOOOD_API: `http://127.0.0.1:${port}`, FOOOOOD_ADMIN_TOKEN: "test-token", FOOOOOD_UNSENT_DIR: UNSENT, FOOOOOD_LOG: join(tmpdir(), "foooood-test-run.log") } },
      (err, stdout, stderr) => resolve({ code: err ? (err as any).code ?? 1 : 0, out: stdout + stderr })
    );
  });

server.listen(0, async () => {
  let r = await run([]);
  ok(r.code === 0, "run exits cleanly");
  ok(posted.length === 2 && posted.every((p) => p.status === "skipped" && p.run_id === "run-1"), "each store without an adapter → skipped");
  ok(authOk, "admin token sent on every call");
  ok(/adapter not built yet/.test(r.out), "log explains why");

  // Prices that didn't fit in the database's daily budget stay on the Mac and go again next run.
  posted.length = 0;
  deferred = 5;
  r = await run(["--store", "target"]);
  ok(readdirSync(UNSENT).length === 1 && /5 price\(s\) didn't fit/.test(r.out), "deferred prices kept for the next run");
  deferred = 0;
  posted.length = 0;
  r = await run(["--store", "target"]);
  ok(readdirSync(UNSENT).length === 0 && posted.length === 2, "sent again next run, then forgotten");

  posted.length = 0;
  r = await run(["--dry-run", "--store", "target"]);
  ok(r.code === 0 && posted.length === 0 && /dry run/.test(r.out), "dry run sends nothing");
  ok(/1 store\(s\)/.test(r.out), "--store limits to one store");

  // The watch command talks to the backend with the same token.
  const port = (server.address() as any).port;
  const w = await new Promise<string>((resolve) =>
    execFile("npx", ["tsx", "src/watch.ts"], { env: { ...process.env, FOOOOOD_API: `http://127.0.0.1:${port}`, FOOOOOD_ADMIN_TOKEN: "test-token", FOOOOOD_UNSENT_DIR: UNSENT, FOOOOOD_LOG: join(tmpdir(), "foooood-test-run.log") } },
      (_e, out, err) => resolve(out + err))
  );
  ok(/Watch list \(2\)/.test(w) && /basmati rice/.test(w), `npm run watch lists the terms (${w.trim().split("\n")[0]})`);

  // A rejected send is kept on disk and sent first on the next run.
  rejectResults = true;
  posted.length = 0;
  r = await run(["--store", "target"]);
  ok(r.code !== 0 && /kept, will retry next run/.test(r.out) && readdirSync(UNSENT).length === 1, "rejected result kept on disk, run fails loudly");
  rejectResults = false;
  r = await run(["--store", "costco"]);
  ok(r.code === 0 && /sent earlier target result/.test(r.out) && posted[0]?.store_id === "target" && readdirSync(UNSENT).length === 0, "next run sends it first, then forgets it");

  server.close();
  console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
  process.exit(failures ? 1 : 0);
});
