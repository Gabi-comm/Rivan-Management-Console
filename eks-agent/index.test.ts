import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as fs from "node:fs";
import * as crypto from "node:crypto";
import { SignJWT } from "jose";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContext, runInContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

// Exercise the actual agent functions with Docker/exec replaced at the boundary.
// No daemon, socket, listener or timers are started by this harness.
const directories: string[] = [];
function harness() {
  const directory = mkdtempSync(join(tmpdir(), "eks-agent-review-"));
  directories.push(directory);
  const container = {
    inspect: vi.fn().mockResolvedValue({ State: { Running: true }, HostConfig: { PortBindings: {} } }),
    start: vi.fn().mockResolvedValue(undefined), putArchive: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
  };
  const volume = { remove: vi.fn().mockResolvedValue(undefined) };
  const docker = {
    info: vi.fn().mockResolvedValue({ Runtimes: { "sysbox-runc": {} } }),
    listContainers: vi.fn().mockResolvedValue([]),
    listNetworks: vi.fn().mockResolvedValue([{ Name: "rivanshell-net" }]),
    getContainer: vi.fn().mockReturnValue(container), getVolume: vi.fn().mockReturnValue(volume),
    getImage: vi.fn().mockReturnValue({ inspect: vi.fn().mockResolvedValue({}) }),
    createContainer: vi.fn().mockResolvedValue(container),
  };
  const command = vi.fn().mockResolvedValue({ exitCode: 0, stdout: '{"items":[]}', stderr: "" });
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ review: { status: { authenticated: false } }, bindings: [] }) });
  const context = createContext({
    fs: { ...fs }, path: { join }, crypto, PassThrough: class {},
    Docker: function () { return docker; }, Buffer, TextEncoder, URL, AbortSignal, SignJWT, fetch: fetchMock,
    process: { env: { SESSION_SECRET: "test-agent-secret-123456", DATA_DIR: directory } },
    console: { log: vi.fn() }, setTimeout: vi.fn(), setInterval: vi.fn(), command,
  });
  const source = readFileSync(join(process.cwd(), "eks-agent/index.js"), "utf8")
    .replace(/\r\n/g, "\n").replace(/^import .*;\n/gm, "").split("\nhttp\n")[0];
  runInContext(source + `\nrun = command; recovering = false;
    globalThis.agent = { createNode, pickPort, removeContainerAndVolume, saveSpec, loadSpec,
      modifyCluster, clusterStatus, setNodeGroup, nodeGroupStatus, recover, deleteCluster,
      applyAddons, deleteNodeGroup, kubeconfig, work, createServer, webhookConfig, tokenReview };`, context);
  const agent = context.agent as {
    tokenReview: (req: unknown, res: unknown, id: string, pathSecret?: string) => Promise<void>;
    createServer: (...args: unknown[]) => Promise<void>;
    webhookConfig: (id: string) => string;
    createNode: (...args: unknown[]) => Promise<void>;
    pickPort: (preferred?: number) => Promise<number>;
    removeContainerAndVolume: (name: string) => Promise<void>;
    saveSpec: (spec: object) => void;
    loadSpec: (id: string) => { operation?: string; groups?: Record<string, { count: number }> };
    modifyCluster: (id: string, changes: object) => Promise<void>;
    clusterStatus: (id: string) => Promise<{ state: string; message?: string }>;
    setNodeGroup: (id: string, ng: string, body: object) => Promise<void>;
    nodeGroupStatus: (id: string, ng: string) => Promise<{ state: string; desired?: number }>;
    recover: () => Promise<void>;
    deleteCluster: (id: string) => Promise<void>;
    deleteNodeGroup: (id: string, ng: string) => Promise<void>;
    applyAddons: (spec: object) => Promise<void>;
    kubeconfig: (id: string, server: string, context: string) => Promise<string>;
    work: Map<string, { phase: string }>;
  };
  return { agent, docker, container, volume, command, fetchMock };
}
// Keep the real filesystem scoped to each temporary data directory.
const spec = { id: "c1234", version: "1.33", sans: [], public: false, token: "test", addons: {}, groups: {} };
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe("EKS agent lifecycle regression checks", () => {
  it("applies hard memory and CPU caps to Sysbox nodes", async () => {
    const h = harness();
    await h.agent.createNode(spec, "n1234", 0, "sysbox", { memMb: 768, cpus: 1.5 }, "1.33");
    expect(h.docker.createContainer).toHaveBeenCalledWith(expect.objectContaining({
      HostConfig: expect.objectContaining({ Runtime: "sysbox-runc", Memory: 768 * 1048576, MemorySwap: 768 * 1048576, NanoCpus: 1500000000 }),
    }));
  });
  it("reserves separate ports for overlapping creates", async () => {
    const h = harness();
    expect(await Promise.all([h.agent.pickPort(), h.agent.pickPort()])).toEqual([21000, 21001]);
  });
  it("propagates cleanup failures and only ignores missing resources", async () => {
    const h = harness();
    h.container.remove.mockRejectedValueOnce(Object.assign(new Error("busy"), { statusCode: 409 }));
    await expect(h.agent.removeContainerAndVolume("node")).rejects.toThrow("busy");
    expect(h.volume.remove).not.toHaveBeenCalled();
    h.container.remove.mockRejectedValueOnce({ statusCode: 404 });
    await expect(h.agent.removeContainerAndVolume("node")).resolves.toBeUndefined();
  });
  it("does not report ACTIVE when a control-plane update failed", async () => {
    const h = harness();
    h.agent.saveSpec(spec);
    h.docker.createContainer.mockRejectedValueOnce(new Error("creation failed"));
    await h.agent.modifyCluster(spec.id, { version: "1.32" });
    expect(h.agent.loadSpec(spec.id).operation).toBe("failed");
    expect(await h.agent.clusterStatus(spec.id)).toMatchObject({ state: "failed", message: "creation failed" });
  });
  it("persists desired nodes and resumes an interrupted scale after restart", async () => {
    const h = harness();
    h.agent.saveSpec({ ...spec, groups: { n1234: { count: 2, memMb: 1024, cpus: 2, version: "1.33" } } });
    expect(await h.agent.nodeGroupStatus(spec.id, "n1234")).toMatchObject({ state: "degraded", desired: 2 });
    await h.agent.recover();
    await vi.waitFor(() => expect(h.docker.createContainer).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(h.agent.work.has("c1234/n1234")).toBe(false));
  });
  it("keeps TLS verification enabled for a changed public hostname", async () => {
    const h = harness();
    h.agent.saveSpec(spec);
    h.command.mockResolvedValueOnce({ exitCode: 0, stdout: "client-certificate-data: CERT\nclient-key-data: KEY\n", stderr: "" });
    h.command.mockResolvedValueOnce({ exitCode: 0, stdout: "CA", stderr: "" });
    const config = await h.agent.kubeconfig(spec.id, "https://changed.example:21000", "test");
    expect(config).toContain("certificate-authority-data: Q0E=");
    expect(config).not.toContain("insecure-skip-tls-verify");
  });
  it("surfaces add-on command failures", async () => {
    const h = harness();
    h.command.mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "Forbidden" });
    await expect(h.agent.applyAddons(spec)).rejects.toThrow("Forbidden");
  });
  it("upgrades nodes while keeping data volumes and clearing old registration passwords", async () => {
    const h = harness();
    h.agent.saveSpec({ ...spec, version: "1.32", groups: { n1234: { count: 1, memMb: 1024, cpus: 2, version: "1.32" } } });
    h.docker.listContainers.mockResolvedValue([{
      Id: "old-node", Names: ["/rivaneks-c1234-n1234-0"], State: "running", Image: "rancher/k3s:v1.32.9-k3s1",
      Labels: { "rivan.eks.ng": "n1234", "rivan.eks.index": "0", "rivan.eks.mem": "1024", "rivan.eks.cpus": "2" },
    }]);
    await h.agent.modifyCluster(spec.id, { version: "1.33" });
    expect(h.container.remove).toHaveBeenCalledWith({ force: true, v: false });
    expect(h.volume.remove).not.toHaveBeenCalled();
    expect(h.command.mock.calls.some((call) => call[1].includes("rivaneks-c1234-n1234-0.node-password.k3s"))).toBe(true);
    expect(h.docker.createContainer).toHaveBeenLastCalledWith(expect.objectContaining({
      Image: "rancher/k3s:v1.33.5-k3s1", Cmd: ["agent"],
    }));
    expect(h.agent.loadSpec(spec.id).operation).toBeNull();
  });
  it("scales down from the highest node index and removes its volume", async () => {
    const h = harness();
    h.agent.saveSpec(spec);
    h.docker.listContainers.mockResolvedValue([0, 1].map((index) => ({
      Id: `node-${index}`, Names: [`/rivaneks-c1234-n1234-${index}`], State: "running", Image: "rancher/k3s:v1.33.5-k3s1",
      Labels: { "rivan.eks.ng": "n1234", "rivan.eks.index": String(index), "rivan.eks.mem": "1024", "rivan.eks.cpus": "2" },
    })));
    await h.agent.setNodeGroup(spec.id, "n1234", { count: 1, memMb: 1024, cpus: 2 });
    await vi.waitFor(() => expect(h.agent.work.has("c1234/n1234")).toBe(false));
    expect(h.docker.getVolume).toHaveBeenCalledWith("rivaneks-c1234-n1234-1");
    expect(h.docker.createContainer).not.toHaveBeenCalled();
    expect(h.agent.loadSpec(spec.id).groups?.n1234.count).toBe(1);
  });
  it("rejects fractional node counts and CPU limits above the configured cap", async () => {
    const h = harness();
    h.agent.saveSpec(spec);
    await expect(h.agent.setNodeGroup(spec.id, "n1234", { count: 1.5, memMb: 1024, cpus: 2 })).rejects.toThrow("integer");
    await expect(h.agent.setNodeGroup(spec.id, "n1234", { count: 1, memMb: 1024, cpus: 4 })).rejects.toThrow("CPUs");
  });
  it("removes group intent after deletion and leaves a failed cleanup retryable", async () => {
    const h = harness();
    h.agent.saveSpec({ ...spec, groups: { n1234: { count: 2 } } });
    await h.agent.deleteNodeGroup(spec.id, "n1234");
    expect(h.agent.loadSpec(spec.id).groups).toEqual({});
    h.volume.remove.mockRejectedValueOnce(new Error("volume busy"));
    await expect(h.agent.deleteCluster(spec.id)).rejects.toThrow("volume busy");
    expect(h.agent.loadSpec(spec.id).operation).toBe("deleting");
    await h.agent.deleteCluster(spec.id);
    expect(() => h.agent.loadSpec(spec.id)).toThrow("not found");
  });
});

it("configures a cluster-bound token webhook without replacing client certificate kubeconfig", async () => {
  const h = harness();
  await h.agent.createServer(spec, "sysbox", null);
  expect(h.docker.createContainer).toHaveBeenCalledWith(expect.objectContaining({ Cmd: expect.arrayContaining([
    "--kube-apiserver-arg=authentication-token-webhook-config-file=/etc/rancher/k3s/token-webhook.yaml",
    "--kube-apiserver-arg=authentication-token-webhook-cache-ttl=0s",
  ]) }));
  const config = JSON.parse(h.agent.webhookConfig(spec.id));
  expect(config.clusters[0].cluster.server).toBe(`http://eks-auth:4200/token-review/c1234/${config.users[0].user.token}`);
  expect(config.users[0].user.token).not.toContain("test-agent-secret");
  expect(config.users[0].user.token).not.toBe(JSON.parse(h.agent.webhookConfig("c5678")).users[0].user.token);
});

it("rejects unauthenticated webhook callers before forwarding tokens or touching Docker", async () => {
  const h = harness();
  const res = { writeHead: vi.fn(), end: vi.fn() }; res.writeHead.mockReturnValue(res);
  await h.agent.tokenReview({ headers: { authorization: "Bearer wrong" } }, res, "c1234");
  expect(res.writeHead).toHaveBeenCalledWith(401, expect.anything());
  expect(h.fetchMock).not.toHaveBeenCalled(); expect(h.container.putArchive).not.toHaveBeenCalled();
  const res2 = { writeHead: vi.fn(), end: vi.fn() }; res2.writeHead.mockReturnValue(res2);
  await h.agent.tokenReview({ headers: {} }, res2, "c1234", "x".repeat(43));
  expect(res2.writeHead).toHaveBeenCalledWith(401, expect.anything());
  const other = JSON.parse(h.agent.webhookConfig("c5678")).users[0].user.token;
  const res3 = { writeHead: vi.fn(), end: vi.fn() }; res3.writeHead.mockReturnValue(res3);
  await h.agent.tokenReview({ headers: {} }, res3, "c1234", other);
  expect(res3.writeHead).toHaveBeenCalledWith(401, expect.anything());
});
it("accepts the cluster secret from the webhook URL path, since k3s sends no bearer header over HTTP", async () => {
  const h = harness();
  h.fetchMock.mockResolvedValue({ ok: true, json: async () => ({ review: { status: { authenticated: false } }, bindings: [] }) });
  const secret = JSON.parse(h.agent.webhookConfig("c1234")).users[0].user.token;
  const req = { headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from('{"kind":"TokenReview","spec":{"token":"t"}}'); } };
  const res = { writeHead: vi.fn(), end: vi.fn() }; res.writeHead.mockReturnValue(res);
  await h.agent.tokenReview(req, res, "c1234", secret);
  expect(res.writeHead).toHaveBeenCalledWith(200, expect.anything());
  expect(h.fetchMock).toHaveBeenCalled();
});
it("forwards only authenticated cluster-bound reviews and installs scoped RBAC before returning identity", async () => {
  const h = harness();
  h.fetchMock.mockResolvedValue({ ok: true, json: async () => ({ review: { status: { authenticated: true, user: { username: "viewer", groups: ["rivan:eks:abcd"] } } }, bindings: [{ group: "rivan:eks:abcd", role: "view", namespace: "demo" }] }) });
  const config = JSON.parse(h.agent.webhookConfig("c1234"));
  const req = { headers: { authorization: `Bearer ${config.users[0].user.token}` }, async *[Symbol.asyncIterator]() { yield Buffer.from('{"kind":"TokenReview","spec":{"token":"test"}}'); } };
  const res = { writeHead: vi.fn(), end: vi.fn() }; res.writeHead.mockReturnValue(res);
  await h.agent.tokenReview(req, res, "c1234");
  expect(h.fetchMock.mock.calls[0][0]).toBe("http://web:3000/api/eks/token-review");
  expect(h.fetchMock.mock.calls[0][1].headers.authorization).toMatch(/^Bearer ey/);
  const archive = h.container.putArchive.mock.calls[0][0].toString();
  expect(archive).toContain('"kind":"RoleBinding"'); expect(archive).toContain('"namespace":"demo"'); expect(archive).toContain('"name":"view"');
  expect(h.command.mock.calls.some((c) => c[1].includes("apply"))).toBe(true);
  expect(JSON.parse(res.end.mock.calls[0][0]).status.authenticated).toBe(true);
});
