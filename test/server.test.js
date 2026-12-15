const test = require("node:test");
const { after } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { makeTeamProjects } = require("./fixtures");
const { serve } = require("../src/server");

const root = makeTeamProjects();
const servers = [];
after(() => servers.forEach(s => s.closeAllConnections?.() || s.close()));

function start(sessions) {
  return new Promise(resolve => {
    const server = serve({ model: { sessions }, html: (_m, tok) => tok, port: 0, projectsDir: root });
    servers.push(server);
    server.on("listening", async () => {
      const port = server.address().port;
      const get = (p, token) =>
        new Promise((ok, fail) => {
          const headers = { host: `127.0.0.1:${port}` };
          if (token) headers["x-atlas-token"] = token;
          http
            .get({ host: "127.0.0.1", port, path: p, headers }, res => {
              let data = "";
              res.on("data", c => (data += c));
              res.on("end", () => {
                let body = data;
                try {
                  body = JSON.parse(data);
                } catch {}
                ok({ status: res.statusCode, body });
              });
            })
            .on("error", fail);
        });
      const token = (await get("/")).body;
      resolve({ server, port, get, token });
    });
  });
}

test("timeline route: needs the token, 404s unknown sessions, serves known ones", async () => {
  const file = path.join(root, "-work-team", "s-team.jsonl");
  const { get, token } = await start([{ id: "s-team", file }]);
  assert.equal((await get("/api/session/s-team/timeline")).status, 401);
  assert.equal((await get("/api/session/nope/timeline", token)).status, 404);
  assert.deepEqual((await get("/api/session/nope/timeline", token)).body, { error: "unknown session" });
  const r = await get("/api/session/s-team/timeline", token);
  assert.equal(r.status, 200);
  assert.equal(r.body.agents.length, 5);
});

test("live: a subagents folder created after connecting still fires changed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-live-"));
  const file = path.join(dir, "s-live.jsonl");
  fs.writeFileSync(file, '{"type":"user"}\n');
  const { port, token } = await start([{ id: "s-live", file }]);

  let changed = 0;
  const waiters = [];
  const req = http.get(
    { host: "127.0.0.1", port, path: "/api/session/s-live/live", headers: { host: `127.0.0.1:${port}`, "x-atlas-token": token } },
    res => {
      res.setEncoding("utf8");
      res.on("data", chunk => {
        changed += (chunk.match(/event: changed/g) || []).length;
        waiters.splice(0).forEach(w => w());
      });
    }
  );
  req.on("error", () => {});
  const until = (n, ms) =>
    new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error(`expected ${n} changed events, saw ${changed}`)), ms);
      const check = () => (changed >= n ? (clearTimeout(timer), ok()) : waiters.push(check));
      check();
    });
  const pause = ms => new Promise(r => setTimeout(r, ms));

  try {
    await pause(200); // let the stream open
    fs.appendFileSync(file, '{"type":"assistant"}\n');
    await until(1, 3000);
    const sub = path.join(dir, "s-live", "subagents");
    fs.mkdirSync(sub, { recursive: true });
    await pause(600); // past the debounce, so the next event is new
    const seen = changed;
    fs.appendFileSync(path.join(sub, "agent-x.jsonl"), '{"type":"user"}\n');
    await pause(100);
    fs.appendFileSync(path.join(sub, "agent-x.jsonl"), '{"type":"assistant"}\n');
    await until(seen + 1, 3000);
  } finally {
    req.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
