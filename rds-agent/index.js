// Rivan RDS agent
//
// Rivan Console ──HTTP + 60-second JWT──> this service ──Docker API──> rivandb-<id> containers
//
// Every RDS DB instance is a real MySQL, MariaDB or PostgreSQL container with its own data
// volume. Private instances are reachable only on the RivanShell network (hostname
// rivandb-<id>); public ones also get a port on the VM (20000-20999).
//
// Security notes:
//  • This service mounts /var/run/docker.sock (root-equivalent on the VM). It is internal
//    only: Nginx never routes to it, and every request needs a token signed with
//    SESSION_SECRET for audience "rds-agent".
//  • Images, options and limits are fixed here. User input is limited to strictly
//    validated identifiers, credentials and engine parameters.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import Docker from "dockerode";
import { jwtVerify } from "jose";

const PORT = Number(process.env.PORT || 4100);
const DATA_DIR = process.env.DATA_DIR || "/data";
const NETWORK = process.env.DB_NETWORK || "rivanshell-net";
const [PORT_MIN, PORT_MAX] = (process.env.PUBLIC_PORTS || "20000-20999").split("-").map(Number);
const METRIC_POINTS = 24 * 60; // one sample a minute for 24 hours

const secretValue = process.env.SESSION_SECRET;
if (!secretValue || secretValue.length < 16) {
  console.error("SESSION_SECRET must be set (same value as the web service).");
  process.exit(1);
}
const secret = new TextEncoder().encode(secretValue);
const docker = new Docker({ socketPath: "/var/run/docker.sock" });
fs.mkdirSync(path.join(DATA_DIR, "snapshots"), { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, "ready"), { recursive: true });

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------- Engines ----------------

const ENGINES = {
  mysql: {
    images: { "8.4": "mysql:8.4", "8.0": "mysql:8.0" },
    port: 3306,
    dataDir: "/var/lib/mysql",
    env: (s) => [`MYSQL_ROOT_PASSWORD=${s.rootPassword}`, ...(s.dbName ? [`MYSQL_DATABASE=${s.dbName}`] : [])],
    args: (params) => Object.entries(params).map(([k, v]) => `--${k}=${v}`),
    health: 'mysqladmin ping -h 127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD" --silent',
    client: 'mysql -h127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD"',
    dump: 'DBS=$(mysql -h127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD" -N -e "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN (\'mysql\',\'information_schema\',\'performance_schema\',\'sys\')"); [ -z "$DBS" ] || exec mysqldump -h127.0.0.1 -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines --events --triggers --databases $DBS',
  },
  mariadb: {
    images: { "11.4": "mariadb:11.4", "10.11": "mariadb:10.11" },
    port: 3306,
    dataDir: "/var/lib/mysql",
    env: (s) => [`MARIADB_ROOT_PASSWORD=${s.rootPassword}`, ...(s.dbName ? [`MARIADB_DATABASE=${s.dbName}`] : [])],
    args: (params) => Object.entries(params).map(([k, v]) => `--${k}=${v}`),
    health: 'mariadb-admin ping -h 127.0.0.1 -uroot -p"$MARIADB_ROOT_PASSWORD" --silent',
    client: 'mariadb -h127.0.0.1 -uroot -p"$MARIADB_ROOT_PASSWORD"',
    dump: 'DBS=$(mariadb -h127.0.0.1 -uroot -p"$MARIADB_ROOT_PASSWORD" -N -e "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN (\'mysql\',\'information_schema\',\'performance_schema\',\'sys\')"); [ -z "$DBS" ] || exec mariadb-dump -h127.0.0.1 -uroot -p"$MARIADB_ROOT_PASSWORD" --single-transaction --routines --events --triggers --databases $DBS',
  },
  postgres: {
    images: { "17": "postgres:17", "16": "postgres:16", "15": "postgres:15" },
    port: 5432,
    dataDir: "/var/lib/postgresql/data",
    // On a rebuild the data directory already exists, so PostgreSQL ignores POSTGRES_PASSWORD.
    env: (s) => [`POSTGRES_USER=${s.username}`, `POSTGRES_PASSWORD=${s.password ?? "existing-cluster"}`, `POSTGRES_DB=${s.dbName || s.username}`],
    args: (params) => ["postgres", ...Object.entries(params).flatMap(([k, v]) => ["-c", `${k}=${v}`])],
    health: 'pg_isready -h 127.0.0.1 -U "$POSTGRES_USER"',
    client: 'psql -U "$POSTGRES_USER" -d postgres -q',
    dump: 'exec pg_dumpall -U "$POSTGRES_USER" --no-role-passwords',
  },
};

const CLASSES = {
  "db.t3.micro": { memMb: 384, cpus: 0.5 },
  "db.t3.small": { memMb: 768, cpus: 1 },
  "db.t3.medium": { memMb: 1536, cpus: 2 },
};

/**
 * Memory settings sized to each class's container limit. Engine defaults assume a bigger
 * machine: MySQL 8.4 is OOM-killed under 384 MiB while InnoDB initializes. A parameter group
 * can still override any of these.
 */
function tuning(engine, instanceClass) {
  const memMb = CLASSES[instanceClass].memMb;
  if (engine === "postgres") {
    return { shared_buffers: `${Math.floor(memMb / 4)}MB`, max_connections: memMb < 1024 ? "50" : "100" };
  }
  const small = memMb < 1024;
  return {
    innodb_buffer_pool_size: `${small ? Math.floor(memMb / 6) : Math.floor(memMb / 3)}M`,
    innodb_log_buffer_size: "8M",
    max_connections: small ? "50" : "151",
    // Performance Schema alone takes 150+ MiB; keep it off where memory is tight.
    performance_schema: small ? "OFF" : "ON",
    ...(engine === "mysql" && small ? { table_definition_cache: "400", table_open_cache: "200" } : {}),
  };
}

// ---------------- Validation ----------------

const ID = /^[a-z][a-z0-9-]{0,62}$/;
const SNAP = /^[a-z][a-z0-9-]{0,254}$/;
const USER = /^[A-Za-z][A-Za-z0-9_]{0,15}$/;
const PASSWORD = /^[A-Za-z0-9!#$%^&*()_+\-=.,~:;?[\]{}|<>]{8,41}$/;
const DBNAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const PARAM_KEY = /^[a-z][a-z0-9_.]{0,63}$/;
const PARAM_VALUE = /^[A-Za-z0-9_.,:+-]{1,128}$/;

class BadRequest extends Error {}

function checkSpec(s, { create }) {
  if (!ID.test(s.id ?? "")) throw new BadRequest("bad instance id");
  if (create) {
    const engine = ENGINES[s.engine];
    if (!engine || !engine.images[s.version]) throw new BadRequest("unsupported engine or version");
    if (!USER.test(s.username ?? "") || ["root", "postgres", "mysql"].includes(String(s.username).toLowerCase())) {
      throw new BadRequest("bad master username");
    }
    if (!PASSWORD.test(s.password ?? "")) throw new BadRequest("bad master password");
    if (s.dbName && !DBNAME.test(s.dbName)) throw new BadRequest("bad database name");
  }
  if (!CLASSES[s.instanceClass]) throw new BadRequest("unsupported instance class");
  const params = s.params ?? {};
  if (typeof params !== "object" || Object.keys(params).length > 50) throw new BadRequest("bad parameters");
  for (const [k, v] of Object.entries(params)) {
    if (!PARAM_KEY.test(k) || !PARAM_VALUE.test(String(v))) throw new BadRequest(`bad parameter ${k}`);
  }
}

// ---------------- Docker helpers ----------------

const containerName = (id) => `rivandb-${id}`;
const volumeName = (id) => `rivandb-${id}`;
const readyFile = (id) => path.join(DATA_DIR, "ready", id);
const snapFile = (snap) => path.join(DATA_DIR, "snapshots", `${snap}.sql.gz`);
const specFile = (id) => path.join(DATA_DIR, "ready", `${id}.json`);

/** id -> { phase: "creating" | "modifying" | "failed", message? } while work is in flight */
const work = new Map();
/** id -> [{ t, cpu, memMb, memPct }] */
const metrics = new Map();

async function ensureNetwork() {
  const nets = await docker.listNetworks({ filters: { name: [NETWORK] } });
  if (!nets.some((n) => n.Name === NETWORK)) await docker.createNetwork({ Name: NETWORK, Driver: "bridge" });
}

async function ensureImage(image) {
  try {
    await docker.getImage(image).inspect();
  } catch {
    log("pulling", image);
    const stream = await docker.pull(image);
    await new Promise((resolve, reject) => docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve())));
  }
}

async function usedPorts() {
  const list = await docker.listContainers({ all: true, filters: { label: ["rivan.role=rds"] } });
  const ports = new Set();
  for (const c of list) for (const p of c.Ports ?? []) if (p.PublicPort) ports.add(p.PublicPort);
  for (const c of list) {
    const inspect = await docker.getContainer(c.Id).inspect().catch(() => null);
    for (const b of Object.values(inspect?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) ports.add(Number(x.HostPort));
  }
  return ports;
}

async function pickPort(preferred) {
  const used = await usedPorts();
  if (preferred && !used.has(preferred)) return preferred;
  for (let p = PORT_MIN; p <= PORT_MAX; p++) if (!used.has(p)) return p;
  throw new Error("no free public ports left");
}

async function createContainer(s, hostPort) {
  const engine = ENGINES[s.engine];
  const cls = CLASSES[s.instanceClass];
  const portKey = `${engine.port}/tcp`;
  const container = await docker.createContainer({
    name: containerName(s.id),
    Image: engine.images[s.version],
    Env: engine.env(s),
    Cmd: engine.args({ ...tuning(s.engine, s.instanceClass), ...(s.params ?? {}) }),
    Labels: { "rivan.role": "rds", "rivan.db": s.id, "rivan.engine": s.engine },
    ExposedPorts: { [portKey]: {} },
    Healthcheck: { Test: ["CMD-SHELL", engine.health], Interval: 5e9, Timeout: 4e9, Retries: 60, StartPeriod: 10e9 },
    HostConfig: {
      Memory: cls.memMb * 1024 * 1024,
      MemorySwap: cls.memMb * 1024 * 1024,
      NanoCpus: Math.round(cls.cpus * 1e9),
      PidsLimit: 512,
      SecurityOpt: ["no-new-privileges"],
      NetworkMode: NETWORK,
      Binds: [`${volumeName(s.id)}:${engine.dataDir}`],
      RestartPolicy: { Name: "unless-stopped" },
      PortBindings: hostPort ? { [portKey]: [{ HostPort: String(hostPort) }] } : {},
    },
  });
  await container.start();
  return container;
}

async function waitHealthy(container, timeoutMs = 6 * 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const info = await container.inspect();
    if (!info.State.Running) throw new Error(`the database stopped while starting (exit code ${info.State.ExitCode})`);
    if (info.State.Health?.Status === "healthy") return;
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("the database didn't become healthy in time");
}

/** Run a shell command in a container. Returns { exitCode, stdout, stderr }. */
async function sh(container, script, { env = [], stdin, stdout } = {}) {
  const exec = await container.exec({
    Cmd: ["sh", "-c", script],
    Env: env,
    AttachStdin: !!stdin,
    AttachStdout: true,
    AttachStderr: true,
  });
  const stream = await exec.start({ hijack: true, stdin: !!stdin });
  const out = stdout ?? new PassThrough();
  const err = new PassThrough();
  const chunks = [];
  const errChunks = [];
  if (!stdout) out.on("data", (c) => chunks.push(c));
  err.on("data", (c) => errChunks.push(c));
  docker.modem.demuxStream(stream, out, err);
  if (stdin) {
    stdin.pipe(stream);
    stdin.on("end", () => stream.end());
  }
  await new Promise((resolve, reject) => {
    stream.on("end", resolve);
    stream.on("close", resolve);
    stream.on("error", reject);
  });
  if (stdout) stdout.end();
  const { ExitCode } = await exec.inspect();
  return { exitCode: ExitCode, stdout: Buffer.concat(chunks).toString(), stderr: Buffer.concat(errChunks).toString() };
}

/** MySQL/MariaDB: create the master user with full rights, like RDS does. */
async function createMasterUser(container, s) {
  if (s.engine === "postgres") return;
  const engine = ENGINES[s.engine];
  const sql =
    'CREATE USER IF NOT EXISTS \'$U\'@\'%\' IDENTIFIED BY \'$P\'; ALTER USER \'$U\'@\'%\' IDENTIFIED BY \'$P\'; GRANT ALL PRIVILEGES ON *.* TO \'$U\'@\'%\' WITH GRANT OPTION; FLUSH PRIVILEGES;';
  const r = await sh(container, `${engine.client} -e "${sql}"`, { env: [`U=${s.username}`, `P=${s.password}`] });
  if (r.exitCode !== 0) throw new Error(`couldn't create the master user: ${r.stderr.trim().slice(0, 200)}`);
}

async function getContainer(id) {
  const c = docker.getContainer(containerName(id));
  try {
    return { container: c, info: await c.inspect() };
  } catch (err) {
    if (err.statusCode === 404) return { container: null, info: null };
    throw err;
  }
}

function hostPortOf(info) {
  for (const b of Object.values(info?.HostConfig?.PortBindings ?? {})) for (const x of b ?? []) if (x.HostPort) return Number(x.HostPort);
  return null;
}

async function status(id) {
  const w = work.get(id);
  const { info } = await getContainer(id);
  if (w && w.phase !== "failed") return { state: w.phase, hostPort: hostPortOf(info) };
  if (!info) return w ? { state: "failed", message: w.message } : { state: "deleted" };
  const health = info.State.Health?.Status;
  let state = "available";
  if (!info.State.Running) state = "stopped";
  else if (health !== "healthy" || !fs.existsSync(readyFile(id))) state = health === "unhealthy" ? "incompatible-parameters" : "starting";
  return { state, hostPort: hostPortOf(info), health, startedAt: info.State.StartedAt };
}

// ---------------- Operations ----------------

function saveSpec(s) {
  // Kept so modify can rebuild the container on the same data volume. The master password
  // isn't stored: the database already holds it. Only the internal root password (used for
  // health checks and snapshots) is kept, readable by this service only.
  const rest = { ...s };
  delete rest.password;
  delete rest.restoreFrom;
  fs.writeFileSync(specFile(s.id), JSON.stringify(rest), { mode: 0o600 });
}
function loadSpec(id) {
  return JSON.parse(fs.readFileSync(specFile(id), "utf8"));
}

async function provision(s) {
  work.set(s.id, { phase: "creating" });
  try {
    const engine = ENGINES[s.engine];
    await ensureNetwork();
    await ensureImage(engine.images[s.version]);
    const hostPort = s.public ? await pickPort() : null;
    const container = await createContainer(s, hostPort);
    await waitHealthy(container);
    await createMasterUser(container, s);
    if (s.restoreFrom) await restoreInto(container, s, s.restoreFrom);
    saveSpec(s);
    fs.writeFileSync(readyFile(s.id), String(Date.now()));
    work.delete(s.id);
    log("instance ready", s.id);
  } catch (err) {
    log("provision failed", s.id, err.message);
    work.set(s.id, { phase: "failed", message: err.message });
    await docker.getContainer(containerName(s.id)).remove({ force: true, v: false }).catch(() => {});
  }
}

/** Rebuild the container with new settings, keeping the data volume. */
async function recreate(id, changes) {
  const s = { ...loadSpec(id), ...changes };
  checkSpec(s, { create: false });
  work.set(id, { phase: "modifying" });
  try {
    const { container, info } = await getContainer(id);
    const keepPort = hostPortOf(info);
    if (container) await container.remove({ force: true, v: false });
    const hostPort = s.public ? await pickPort(keepPort ?? undefined) : null;
    const next = await createContainer(s, hostPort);
    await waitHealthy(next);
    saveSpec(s);
    work.delete(id);
  } catch (err) {
    work.set(id, { phase: "failed", message: err.message });
  }
}

async function changePassword(id, password) {
  if (!PASSWORD.test(password ?? "")) throw new BadRequest("bad master password");
  const s = loadSpec(id);
  const { container } = await getContainer(id);
  if (!container) throw new BadRequest("instance not found");
  if (s.engine === "postgres") {
    const r = await sh(container, `${ENGINES.postgres.client} -c "ALTER ROLE \\"$U\\" WITH PASSWORD '$P'"`, { env: [`U=${s.username}`, `P=${password}`] });
    if (r.exitCode !== 0) throw new Error(r.stderr.trim().slice(0, 200));
  } else {
    await createMasterUser(container, { ...s, password });
  }
}

async function snapshot(id, snap) {
  const s = loadSpec(id);
  const { container, info } = await getContainer(id);
  if (!container || !info.State.Running) throw new BadRequest("the instance must be running to take a snapshot");
  const file = snapFile(snap);
  const gz = zlib.createGzip();
  const out = new PassThrough();
  const writing = pipeline(out, gz, fs.createWriteStream(file));
  const r = await sh(container, ENGINES[s.engine].dump, { stdout: out });
  await writing;
  if (r.exitCode !== 0) {
    fs.rmSync(file, { force: true });
    throw new Error(`dump failed: ${r.stderr.trim().slice(0, 200)}`);
  }
  return { sizeBytes: fs.statSync(file).size, engine: s.engine, version: s.version };
}

async function restoreInto(container, s, snap) {
  const file = snapFile(snap);
  if (!fs.existsSync(file)) throw new Error("snapshot file not found");
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  const r = await sh(container, `exec ${ENGINES[s.engine].client}`, { stdin: input });
  // PostgreSQL reports "role already exists" for the master user; that's expected.
  if (r.exitCode !== 0 && s.engine !== "postgres") throw new Error(`restore failed: ${r.stderr.trim().slice(0, 200)}`);
}

// ---------------- Metrics ----------------

async function sampleMetrics() {
  try {
    const list = await docker.listContainers({ filters: { label: ["rivan.role=rds"] } });
    for (const c of list) {
      const id = c.Labels["rivan.db"];
      const st = await docker.getContainer(c.Id).stats({ stream: false });
      const cpuDelta = st.cpu_stats.cpu_usage.total_usage - (st.precpu_stats.cpu_usage?.total_usage ?? 0);
      const sysDelta = (st.cpu_stats.system_cpu_usage ?? 0) - (st.precpu_stats.system_cpu_usage ?? 0);
      const cpus = st.cpu_stats.online_cpus || 1;
      const limitCpus = (c.HostConfig?.NanoCpus ?? 0) / 1e9 || cpus;
      const cpu = sysDelta > 0 ? Math.min(100, ((cpuDelta / sysDelta) * cpus * 100) / limitCpus) : 0;
      const memBytes = (st.memory_stats.usage ?? 0) - (st.memory_stats.stats?.inactive_file ?? 0);
      const limit = st.memory_stats.limit || 1;
      const series = metrics.get(id) ?? [];
      series.push({ t: Date.now(), cpu: +cpu.toFixed(2), memMb: +(memBytes / 1048576).toFixed(1), memPct: +((memBytes / limit) * 100).toFixed(1) });
      if (series.length > METRIC_POINTS) series.splice(0, series.length - METRIC_POINTS);
      metrics.set(id, series);
    }
  } catch (err) {
    log("metrics error", err.message);
  }
}
setInterval(sampleMetrics, 60_000);
setTimeout(sampleMetrics, 5_000);

// ---------------- HTTP ----------------

async function body(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) throw new BadRequest("request too large");
    chunks.push(c);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
}

const send = (res, code, data) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(data));

async function route(req, res) {
  const url = new URL(req.url, "http://agent");
  if (url.pathname === "/healthz") {
    await docker.ping();
    return send(res, 200, { ok: true });
  }
  const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try {
    await jwtVerify(token, secret, { audience: "rds-agent", issuer: "rivan-console" });
  } catch {
    return send(res, 401, { error: "unauthorized" });
  }

  const parts = url.pathname.split("/").filter(Boolean); // e.g. ["instances", id, "snapshots", snap]
  const [root, id, sub, arg] = parts;
  const m = req.method;

  if (root === "metrics" && m === "GET") {
    return send(res, 200, Object.fromEntries([...metrics].map(([k, v]) => [k, v.at(-1) ?? null])));
  }
  if (root === "snapshots" && id && m === "DELETE") {
    if (!SNAP.test(id)) throw new BadRequest("bad snapshot id");
    fs.rmSync(snapFile(id), { force: true });
    return send(res, 200, { ok: true });
  }
  if (root === "snapshots" && id && !sub && m === "GET") {
    if (!SNAP.test(id)) throw new BadRequest("bad snapshot id");
    const file = snapFile(id);
    let stat;
    try { stat = await fs.promises.stat(file); }
    catch (err) { if (err.code === "ENOENT") return send(res, 404, { error: "snapshot dump not found" }); throw err; }
    res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": stat.size });
    await pipeline(fs.createReadStream(file), res);
    return;
  }
  if (root !== "instances") return send(res, 404, { error: "not found" });

  if (!id && m === "POST") {
    const s = await body(req);
    checkSpec(s, { create: true });
    if (s.restoreFrom && !SNAP.test(s.restoreFrom)) throw new BadRequest("bad snapshot id");
    if ((await getContainer(s.id)).info || work.has(s.id)) throw new BadRequest("instance already exists");
    s.rootPassword = Buffer.from(crypto.getRandomValues(new Uint8Array(18))).toString("base64url");
    provision(s);
    return send(res, 202, { state: "creating" });
  }
  if (!ID.test(id ?? "")) throw new BadRequest("bad instance id");

  if (!sub && m === "GET") return send(res, 200, await status(id));
  if (!sub && m === "DELETE") {
    await docker.getContainer(containerName(id)).remove({ force: true, v: false }).catch(() => {});
    await docker.getVolume(volumeName(id)).remove().catch(() => {});
    fs.rmSync(readyFile(id), { force: true });
    fs.rmSync(specFile(id), { force: true });
    work.delete(id);
    metrics.delete(id);
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && ["start", "stop", "reboot"].includes(sub)) {
    const { container } = await getContainer(id);
    if (!container) throw new BadRequest("instance not found");
    if (sub === "start") await container.start().catch((e) => { if (e.statusCode !== 304) throw e; });
    if (sub === "stop") await container.stop({ t: 20 }).catch((e) => { if (e.statusCode !== 304) throw e; });
    if (sub === "reboot") await container.restart({ t: 20 });
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && sub === "modify") {
    const changes = await body(req);
    const allowed = Object.fromEntries(Object.entries(changes).filter(([k]) => ["instanceClass", "public", "params"].includes(k)));
    recreate(id, allowed);
    return send(res, 202, { state: "modifying" });
  }
  if (m === "POST" && sub === "password") {
    await changePassword(id, (await body(req)).password);
    return send(res, 200, { ok: true });
  }
  if (m === "POST" && sub === "snapshots" && arg) {
    if (!SNAP.test(arg)) throw new BadRequest("bad snapshot id");
    return send(res, 200, await snapshot(id, arg));
  }
  if (m === "GET" && sub === "metrics") {
    const minutes = Math.min(1440, Math.max(5, Number(url.searchParams.get("minutes")) || 180));
    const since = Date.now() - minutes * 60_000;
    return send(res, 200, (metrics.get(id) ?? []).filter((p) => p.t >= since));
  }
  return send(res, 404, { error: "not found" });
}

http
  .createServer((req, res) => {
    route(req, res).catch((err) => {
      // A dump stream can fail after headers are sent (including client aborts).
      if (res.headersSent || res.destroyed) { res.destroy(err); return; }
      if (err instanceof BadRequest || err instanceof SyntaxError) return send(res, 400, { error: err.message });
      log("error", req.method, req.url, err.message);
      send(res, 500, { error: err.message });
    });
  })
  .listen(PORT, () => log(`Rivan RDS agent listening on :${PORT}`));
