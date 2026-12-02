// RivanShell gateway
//
// Browser ──WebSocket /shell/?token=…──> this service ──Docker API──> rivanshell-<accountId>
//
// Each Rivan account gets one long-lived Ubuntu container (stopped when idle) with a
// persistent home volume. Every terminal tab is a separate `bash -l` exec in it.
//
// Security notes:
//  • This service mounts /var/run/docker.sock, which is root-equivalent on the VM.
//    It only acts for a valid, 60-second token signed by the Rivan Console, and it
//    builds containers from a fixed image + fixed options; nothing comes from user input
//    except the account ID inside the signed token (digits only).
//  • Containers: non-root user, all capabilities dropped, no-new-privileges,
//    memory/CPU/PID limits, their own bridge network.

import http from "node:http";
import Docker from "dockerode";
import { jwtVerify } from "jose";
import { WebSocketServer } from "ws";

const PORT = Number(process.env.PORT || 4000);
const IMAGE = process.env.SHELL_IMAGE || "rivan/shell:ubuntu";
const NETWORK = process.env.SHELL_NETWORK || "rivanshell-net";
const IDLE_MINUTES = Number(process.env.SHELL_IDLE_MINUTES || 15);
const MAX_SESSIONS_PER_ACCOUNT = 3;
// Rivan S3 REST endpoint as seen from shell containers (nginx :9000 on the Docker host).
const S3_ENDPOINT = process.env.SHELL_S3_ENDPOINT || "http://s3.rivan.internal:9000";
const EKS_ENDPOINT = process.env.SHELL_EKS_ENDPOINT || "http://eks.rivan.internal:9000";
const EKS_HOST = process.env.SHELL_EKS_HOST || "eks.rivan.internal";
const S3_HOST = process.env.SHELL_S3_HOST || "s3.rivan.internal";
// IAM and STS query APIs share the same nginx :9000 endpoint, selected by Host.
const IAM_HOST = process.env.SHELL_IAM_HOST || "iam.rivan.internal";
const STS_HOST = process.env.SHELL_STS_HOST || "sts.rivan.internal";

const secretValue = process.env.SESSION_SECRET;
if (!secretValue || secretValue.length < 16) {
  console.error("SESSION_SECRET must be set (same value as the web service).");
  process.exit(1);
}
const secret = new TextEncoder().encode(secretValue);
const docker = new Docker({ socketPath: "/var/run/docker.sock" });

/** accountId -> { sockets: Set<WebSocket>, lastActive: number } */
const activity = new Map();

function log(...args) {
  console.log(new Date().toISOString(), ...args);
}

async function ensureNetwork() {
  const nets = await docker.listNetworks({ filters: { name: [NETWORK] } });
  if (!nets.some((n) => n.Name === NETWORK)) {
    await docker.createNetwork({ Name: NETWORK, Driver: "bridge", Labels: { "rivan.role": "shell" } });
    log("created network", NETWORK);
  }
}

/** Inspect a container, or null if it doesn't exist. */
async function inspectOrNull(container) {
  try {
    return await container.inspect();
  } catch (err) {
    if (err.statusCode === 404) return null;
    throw err;
  }
}

/**
 * The account's shell container. One built from an older rivan/shell image (before new tools
 * such as psql were added) is recreated when no other tab uses it; the home volume is kept.
 */
async function ensureContainer(accountId, accountName, otherTabsOpen) {
  const name = `rivanshell-${accountId}`;
  let container = docker.getContainer(name);
  let info = await inspectOrNull(container);
  if (info && !otherTabsOpen) {
    const current = await docker.getImage(IMAGE).inspect().catch(() => null);
    if (current && current.Id !== info.Image) {
      await container.remove({ force: true });
      log("recreating container on the new image", name);
      info = null;
    }
  }
  if (!info) {
    container = await docker.createContainer({
      name,
      Image: IMAGE,
      Hostname: `rivan-${accountId.slice(-4)}`,
      User: "rivan",
      WorkingDir: "/home/rivan",
      Cmd: ["sleep", "infinity"],
      Env: [
        `RIVAN_ACCOUNT_ID=${accountId}`,
        `RIVAN_ACCOUNT_NAME=${accountName}`,
        "TERM=xterm-256color",
        `AWS_ENDPOINT_URL_S3=${S3_ENDPOINT}`,
        `AWS_ENDPOINT_URL_S3_CONTROL=${S3_ENDPOINT}`,
        `AWS_ENDPOINT_URL_EKS=${EKS_ENDPOINT}`,
        `AWS_ENDPOINT_URL_IAM=http://${IAM_HOST}:9000`,
        `AWS_ENDPOINT_URL_STS=http://${STS_HOST}:9000`,
      ],
      Labels: { "rivan.role": "shell", "rivan.account": accountId },
      HostConfig: {
        Memory: 256 * 1024 * 1024,
        MemorySwap: 256 * 1024 * 1024,
        NanoCpus: 500_000_000, // 0.5 CPU
        PidsLimit: 128,
        CapDrop: ["ALL"],
        SecurityOpt: ["no-new-privileges"],
        Privileged: false,
        NetworkMode: NETWORK,
        Binds: [`rivanshell-home-${accountId}:/home/rivan`],
        RestartPolicy: { Name: "no" },
        // The S3 endpoint is nginx's published :9000 on the Docker host.
        ExtraHosts: [`${S3_HOST}:host-gateway`, `${accountId}.${S3_HOST}:host-gateway`, `${EKS_HOST}:host-gateway`, `${IAM_HOST}:host-gateway`, `${STS_HOST}:host-gateway`],
        // Unprivileged ICMP so `ping` works without NET_RAW.
        Sysctls: { "net.ipv4.ping_group_range": "0 2147483647" },
      },
    });
    log("created container", name);
    info = await container.inspect();
  }
  if (!info.State.Running) {
    await container.start();
    log("started container", name);
  }
  return container;
}

/**
 * EC2 Instance Connect: a login shell as the AMI's user inside rivanec2-<id>. The web app
 * checked the instance is this account's; the container label is checked again here.
 */
async function attachInstance(ws, accountId, instanceId, user) {
  if (!/^i-[0-9a-f]{17}$/.test(instanceId) || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user)) throw new Error("bad instance");
  const container = docker.getContainer(`rivanec2-${instanceId}`);
  const info = await inspectOrNull(container);
  if (!info || info.Config.Labels?.["rivan.account"] !== accountId) {
    ws.close(4004, "The instance container wasn't found. It may still be starting.");
    return;
  }
  if (!info.State.Running) {
    ws.close(4004, "The instance isn't running.");
    return;
  }
  // `docker exec` keeps the container's NET_ADMIN (the agent uses it to apply the VPC rules).
  // Start as root only to drop it, and NET_RAW, from the bounding set, then become the user,
  // so `sudo iptables -F` in this shell fails just like it does over SSH.
  const exec = await container.exec({
    Cmd: ["capsh", "--drop=cap_net_admin,cap_net_raw", `--user=${user}`, "--", "-l"],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    User: "root",
    WorkingDir: user === "root" ? "/root" : `/home/${user}`,
    Env: ["TERM=xterm-256color", `USER=${user}`, `HOME=/home/${user}`],
  });
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
  stream.on("data", (chunk) => {
    if (ws.readyState === ws.OPEN) ws.send(chunk);
  });
  stream.on("end", () => ws.close(1000, "Session ended."));
  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "input" && typeof msg.data === "string") stream.write(msg.data);
    else if (msg.type === "resize") {
      const w = Math.max(10, Math.min(500, Number(msg.cols) || 80));
      const h = Math.max(5, Math.min(200, Number(msg.rows) || 24));
      exec.resize({ w, h }).catch(() => {});
    }
  });
  ws.on("close", () => stream.end());
  log("instance connect opened", accountId, instanceId);
}

/** Join the account's EC2 network (if it has instances) so instances resolve by private DNS. */
/** Join the account's EC2 VPC networks (rivan-ec2-<vpc-id>), so instances resolve by private DNS name. */
async function joinEc2Network(accountId, container) {
  const nets = await docker.listNetworks({ filters: { label: ["rivan.role=ec2", `rivan.account=${accountId}`] } }).catch(() => []);
  for (const n of nets) {
    const net = docker.getNetwork(n.Id);
    const info = await inspectOrNull(net);
    if (!info || Object.keys(info.Containers ?? {}).some((id) => id === container.id)) continue;
    await net.connect({ Container: container.id }).catch(() => {});
  }
}

async function attach(ws, claims) {
  const accountId = String(claims.accountId || "");
  if (!/^\d{12}$/.test(accountId)) throw new Error("bad account id");
  if (claims.ec2Instance) return attachInstance(ws, accountId, String(claims.ec2Instance), String(claims.ec2User || ""));

  const entry = activity.get(accountId) ?? { sockets: new Set(), lastActive: Date.now() };
  if (entry.sockets.size >= MAX_SESSIONS_PER_ACCOUNT) {
    ws.close(4002, "Too many RivanShell tabs open for this account (max 3).");
    return;
  }
  activity.set(accountId, entry);
  entry.sockets.add(ws);

  const region = /^[a-z]{2}(-[a-z]+)+-\d$/.test(String(claims.region || "")) ? claims.region : "ap-southeast-1";
  const container = await ensureContainer(accountId, String(claims.accountName || "rivan"), entry.sockets.size > 1);
  await joinEc2Network(accountId, container);
  const exec = await container.exec({
    Cmd: ["/bin/bash", "-l"],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: true,
    User: "rivan",
    WorkingDir: "/home/rivan",
    Env: ["TERM=xterm-256color", `RIVAN_REGION=${region}`],
  });
  const stream = await exec.start({ hijack: true, stdin: true, Tty: true });

  stream.on("data", (chunk) => {
    entry.lastActive = Date.now();
    if (ws.readyState === ws.OPEN) ws.send(chunk);
  });
  stream.on("end", () => ws.close(1000, "Shell exited."));

  ws.on("message", (raw) => {
    entry.lastActive = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "input" && typeof msg.data === "string") {
      stream.write(msg.data);
    } else if (msg.type === "resize") {
      const w = Math.max(10, Math.min(500, Number(msg.cols) || 80));
      const h = Math.max(5, Math.min(200, Number(msg.rows) || 24));
      exec.resize({ w, h }).catch(() => {});
    }
  });

  ws.on("close", () => {
    entry.sockets.delete(ws);
    entry.lastActive = Date.now();
    stream.end();
  });

  log("shell opened", accountId);
}

// Stop containers nobody has used for IDLE_MINUTES. The home volume keeps their files.
setInterval(async () => {
  try {
    const list = await docker.listContainers({ filters: { label: ["rivan.role=shell"] } });
    for (const c of list) {
      const accountId = c.Labels["rivan.account"];
      const entry = activity.get(accountId);
      const idleMs = entry ? Date.now() - entry.lastActive : Infinity;
      if ((!entry || entry.sockets.size === 0) && idleMs > IDLE_MINUTES * 60_000) {
        await docker.getContainer(c.Id).stop({ t: 5 }).catch(() => {});
        activity.delete(accountId);
        log("stopped idle container", c.Names[0]);
      }
    }
  } catch (err) {
    log("idle reaper error", err.message);
  }
}, 60_000);

const server = http.createServer((req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
    return;
  }
  res.writeHead(404).end();
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (!url.pathname.startsWith("/shell")) {
    socket.destroy();
    return;
  }
  let claims;
  try {
    const token = url.searchParams.get("token") || "";
    ({ payload: claims } = await jwtVerify(token, secret, {
      audience: "rivanshell",
      issuer: "rivan-console",
    }));
  } catch {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    attach(ws, claims).catch((err) => {
      log("attach failed", err.message);
      ws.close(1011, "Couldn't start your RivanShell container. Check the gateway logs.");
    });
  });
});

ensureNetwork()
  .catch((err) => log("network setup failed (is the Docker socket mounted?)", err.message))
  .finally(() => server.listen(PORT, () => log(`RivanShell gateway listening on :${PORT}`)));
