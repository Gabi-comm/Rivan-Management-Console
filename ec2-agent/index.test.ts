// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("dockerode", () => ({ default: class {} }));

type Agent = typeof import("./index.js");
let agent: Agent;
beforeAll(async () => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("EC2_MAX_CPUS", "1");
  vi.stubEnv("EC2_MAX_MB", "1024");
  agent = (await import("./index.js")) as Agent;
});

const spec = (over: Record<string, unknown> = {}) => ({
  id: "i-0123456789abcdef0", accountId: "111111111111", image: "ubuntu-24.04", user: "ubuntu",
  publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7example0123456789abcdef lab-key", userData: "", cpus: 2, memMb: 1024,
  hostname: "ip-10-0-1-25", privateDns: "ip-10-0-1-25.ap-southeast-1.compute.internal", ports: [22, 80], public: true,
  desiredState: "running", metadata: { region: "ap-southeast-1", az: "ap-southeast-1a", privateIp: "10.0.1.25", publicIp: null, roleName: null },
  ...over,
});

describe("ec2-agent spec validation", () => {
  it("accepts a launch spec from the console", () => {
    expect(() => agent.checkSpec(spec())).not.toThrow();
  });
  it.each([
    ["bad id", { id: "i-xyz" }],
    ["unknown image", { image: "alpine" }],
    ["shell injection in user", { user: "ubuntu;rm" }],
    ["bad key", { publicKey: "ssh-rsa $(reboot)" }],
    ["too many ports", { ports: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] }],
    ["port out of range", { ports: [70000] }],
    ["user data not base64", { userData: "#!/bin/bash\nrm -rf /" }],
    ["metadata with control chars", { metadata: { region: "ap\nsoutheast" } }],
  ])("rejects %s", (_name, over) => {
    expect(() => agent.checkSpec(spec(over))).toThrow(agent.BadRequest);
  });
});

describe("ec2-agent limits and ports", () => {
  it("caps CPU and memory at the VM limits", () => {
    expect(agent.limits(spec({ cpus: 4, memMb: 16384 }))).toEqual({ cpus: 1, memMb: 1024 });
    expect(agent.limits(spec({ cpus: 0.5, memMb: 512 }))).toEqual({ cpus: 0.5, memMb: 512 });
  });
  it("publishes only public instances' ports, sorted and deduplicated", () => {
    expect(agent.publicPorts(spec({ ports: [80, 22, 80] }))).toEqual([22, 80]);
    expect(agent.publicPorts(spec({ public: false }))).toEqual([]);
  });
});
