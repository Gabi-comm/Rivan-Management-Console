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

const network = (over: Record<string, unknown> = {}) => ({
  vpcId: "vpc-0a1b2c3d4e5f60718",
  vpcCidrs: ["10.0.0.0/16"],
  subnetCidr: "10.0.1.0/24",
  privateIp: "10.0.1.25",
  routes: [{ cidr: "0.0.0.0/0", out: true, in: true, via: "igw-0a1b2c3d4e5f60718" }],
  awsApi: true,
  naclIn: [{ proto: "all", from: 0, to: 65535, cidr: "0.0.0.0/0", allow: true }],
  naclOut: [{ proto: "all", from: 0, to: 65535, cidr: "0.0.0.0/0", allow: true }],
  sgIn: [{ proto: "tcp", from: 22, to: 22, cidr: "203.0.113.0/24", allow: true }],
  sgOut: [{ proto: "all", from: 0, to: 65535, cidr: "0.0.0.0/0", allow: true }],
  peers: [{ ip: "10.0.2.40", names: ["ip-10-0-2-40.ap-southeast-1.compute.internal", "ip-10-0-2-40", "i-0fedcba9876543210"] }],
  ...over,
});

const spec = (over: Record<string, unknown> = {}) => ({
  id: "i-0123456789abcdef0", accountId: "111111111111", image: "ubuntu-24.04", user: "ubuntu",
  publicKey: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGq7example0123456789abcdef lab-key", userData: "", cpus: 2, memMb: 1024,
  hostname: "ip-10-0-1-25", privateDns: "ip-10-0-1-25.ap-southeast-1.compute.internal", ports: [22, 80], public: true,
  desiredState: "running", metadata: { region: "ap-southeast-1", az: "ap-southeast-1a", privateIp: "10.0.1.25", publicIp: null, roleName: null },
  network: network(),
  ...over,
});

const env = { subnet: "100.64.3.0/24", gateway: "100.64.3.1", imdsIp: "100.64.3.2" };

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
    ["no network", { network: undefined }],
    ["bad vpc id", { network: network({ vpcId: "vpc-$(id)" }) }],
    ["injection in a rule CIDR", { network: network({ sgIn: [{ proto: "tcp", from: 22, to: 22, cidr: "0.0.0.0/0 -j ACCEPT", allow: true }] }) }],
    ["unknown protocol", { network: network({ naclIn: [{ proto: "gre", from: 0, to: 0, cidr: "0.0.0.0/0", allow: true }] }) }],
    ["reversed port range", { network: network({ naclOut: [{ proto: "tcp", from: 90, to: 80, cidr: "0.0.0.0/0", allow: true }] }) }],
    ["bad private IP", { network: network({ privateIp: "10.0.1.256" }) }],
    ["injection in a host name", { network: network({ peers: [{ ip: "10.0.2.40", names: ["x\n1.2.3.4 evil"] }] }) }],
    ["bad route target", { network: network({ routes: [{ cidr: "0.0.0.0/0", out: true, in: true, via: "igw;reboot" }] }) }],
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

describe("ec2-agent VPC networks", () => {
  it("carves the pool into /24 networks", () => {
    const list = agent.poolSubnets("100.64.0.0/16");
    expect(list).toHaveLength(256);
    expect(list[0]).toBe("100.64.0.0/24");
    expect(list[255]).toBe("100.64.255.0/24");
    expect(() => agent.poolSubnets("100.64.0.0/28")).toThrow();
  });

  const rulesOf = (script: string) => script.slice(script.indexOf("*filter"), script.indexOf("COMMIT")).split("\n");

  it("puts the VPC address, routes and /etc/hosts entries in place", () => {
    const script = agent.networkScript(spec(), env);
    expect(script).toContain('ip addr replace 10.0.1.25/32 dev "$DEV"');
    expect(script).toContain('ip route replace 10.0.0.0/16 dev "$DEV" src 10.0.1.25');
    expect(script).toContain("10.0.1.25\tip-10-0-1-25.ap-southeast-1.compute.internal ip-10-0-1-25\t# rivan-vpc");
    expect(script).toContain("10.0.2.40\tip-10-0-2-40.ap-southeast-1.compute.internal ip-10-0-2-40 i-0fedcba9876543210\t# rivan-vpc");
    // Only ${HGW} is expanded in the rules heredoc.
    expect(rulesOf(script).join("\n").replace("${HGW}", "")).not.toMatch(/[$`]/);
  });

  it("evaluates network ACL rules in order, skipping same-subnet traffic, with a final deny", () => {
    const rules = rulesOf(agent.networkScript(spec({
      network: network({
        naclIn: [
          { proto: "tcp", from: 22, to: 22, cidr: "203.0.113.9/32", allow: false },
          { proto: "tcp", from: 22, to: 22, cidr: "0.0.0.0/0", allow: true },
          { proto: "icmp", from: 0, to: 65535, cidr: "10.0.0.0/16", allow: true },
        ],
      }),
    }), env)).filter((l) => l.startsWith("-A RIVAN-NACL-IN"));
    expect(rules).toEqual([
      "-A RIVAN-NACL-IN -s 10.0.1.0/24 -j RETURN",
      "-A RIVAN-NACL-IN -s 203.0.113.9/32 -p tcp --dport 22 -j DROP",
      "-A RIVAN-NACL-IN -p tcp --dport 22 -j RETURN",
      "-A RIVAN-NACL-IN -s 10.0.0.0/16 -p icmp -j RETURN",
      "-A RIVAN-NACL-IN -j DROP",
    ]);
  });

  it("makes security groups stateful and allow-only", () => {
    const rules = rulesOf(agent.networkScript(spec(), env)).filter((l) => l.startsWith("-A RIVAN-SG-IN"));
    expect(rules).toEqual([
      "-A RIVAN-SG-IN -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN",
      "-A RIVAN-SG-IN -s 203.0.113.0/24 -p tcp --dport 22 -j RETURN",
      "-A RIVAN-SG-IN -j DROP",
    ]);
  });

  it("sends traffic out of the VPC only through working routes", () => {
    const rules = rulesOf(agent.networkScript(spec({
      network: network({
        awsApi: false,
        routes: [
          { cidr: "192.168.50.0/24", out: false, in: false, via: "pcx-0a1b2c3d4e5f60718" },
          { cidr: "0.0.0.0/0", out: true, in: false, via: "nat-0a1b2c3d4e5f60718" },
        ],
      }),
    }), env));
    expect(rules.filter((l) => l.startsWith("-A RIVAN-RT-OUT"))).toEqual([
      "-A RIVAN-RT-OUT -d ${HGW}/32 -p tcp --dport 9000 -j DROP",
      "-A RIVAN-RT-OUT -d 192.168.50.0/24 -j DROP",
      "-A RIVAN-RT-OUT -d 0.0.0.0/0 -j RETURN",
      "-A RIVAN-RT-OUT -j DROP",
    ]);
    // A NAT route doesn't accept new connections from outside; replies still get in.
    expect(rules.filter((l) => l.startsWith("-A RIVAN-RT-IN"))).toEqual([
      "-A RIVAN-RT-IN -s 192.168.50.0/24 -j DROP",
      "-A RIVAN-RT-IN -s 0.0.0.0/0 -j DROP",
      "-A RIVAN-RT-IN -j DROP",
    ]);
    expect(rules).toContain("-A RIVAN-INGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
    // The VPC and the Docker network (RivanShell) are local; the Docker gateway (the VM) is not.
    expect(rules.indexOf("-A RIVAN-INGRESS -s 100.64.3.1/32 -g RIVAN-RT-IN")).toBeLessThan(rules.indexOf("-A RIVAN-INGRESS -s 100.64.3.0/24 -j RETURN"));
    expect(rules).toContain("-A RIVAN-ROUTE -d 10.0.0.0/16 -j RETURN");
  });

  it("always lets the instance reach the metadata service, and nothing else on the agent", () => {
    const rules = rulesOf(agent.networkScript(spec(), env));
    expect(rules).toContain("-A OUTPUT -d 100.64.3.2/32 -p tcp --dport 4301 -j ACCEPT");
    expect(rules).toContain("-A OUTPUT -d 100.64.3.2/32 -j DROP");
    expect(rules.indexOf("-A OUTPUT -d 100.64.3.2/32 -p tcp --dport 4301 -j ACCEPT")).toBeLessThan(rules.indexOf("-A OUTPUT -j RIVAN-NACL-OUT"));
  });
});

const fw = (over: Record<string, unknown> = {}) => ({
  id: "fw-0a1b2c3d4e5f60718", cidrs: ["0.0.0.0/0"],
  stateless: [{ proto: "tcp", src: null, dst: "10.0.0.0/16", srcPorts: null, dstPorts: [23, 23], action: "drop" }],
  statelessDefault: "forward",
  stateful: [{ proto: "tcp", src: "10.0.0.0/16", dst: "!10.0.0.0/16", srcPorts: null, dstPorts: [443, 443], action: "pass" }],
  statefulDefault: "drop",
  domains: { deny: ["evil.example"], allow: null },
  ...over,
});

describe("ec2-agent peering, transit gateways and Network Firewall", () => {
  const rulesOf = (script: string) => script.slice(script.indexOf("*filter"), script.indexOf("COMMIT")).split("\n");
  const peerRoute = { cidr: "10.1.0.0/16", out: true, in: true, via: "pcx-0a1b2c3d4e5f60718" };

  it("routes peering traffic through the router's address on the VPC network", () => {
    const s = spec({ network: network({ routes: [peerRoute, ...network().routes] }) });
    const script = agent.networkScript(s, env, { "pcx-0a1b2c3d4e5f60718": "100.64.3.9" });
    expect(script).toContain('ip route replace 10.1.0.0/16 via 100.64.3.9 dev "$DEV" src 10.0.1.25 proto 99');
    expect(rulesOf(script)).toContain("-A RIVAN-RT-OUT -d 10.1.0.0/16 -j RETURN");
    // No router yet: the route doesn't work.
    const none = agent.networkScript(s, env);
    expect(none).not.toContain("via 100.64.3.9");
    expect(rulesOf(none)).toContain("-A RIVAN-RT-OUT -d 10.1.0.0/16 -j DROP");
  });

  it("instances reach other instances only on VPC addresses, not Docker ones", () => {
    const rules = rulesOf(agent.networkScript(spec(), env));
    expect(rules).toContain("-A RIVAN-ROUTE -d 100.64.3.0/24 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN");
    expect(rules).toContain("-A RIVAN-ROUTE -d 100.64.3.0/24 -j DROP");
  });

  it("puts firewall rules on the routes through the firewall endpoint", () => {
    const routes = [peerRoute, { cidr: "0.0.0.0/0", out: true, in: true, via: "vpce-0a1b2c3d4e5f60718" }];
    const script = agent.networkScript(spec({ network: network({ routes, firewalls: [fw()] }) }), env, { "pcx-0a1b2c3d4e5f60718": "100.64.3.9" });
    const rules = rulesOf(script);
    // Peering traffic (the longer prefix) skips the firewall; everything else goes through it.
    expect(rules.filter((l) => l.startsWith("-A RIVAN-FW-OUTX"))).toEqual(["-A RIVAN-FW-OUTX -d 10.1.0.0/16 -j RETURN", "-A RIVAN-FW-OUTX -g RIVAN-FW1"]);
    expect(rules).toContain("-A RIVAN-FW-INX -g RIVAN-FW1");
    expect(rules.filter((l) => l.startsWith("-A RIVAN-FW1 "))).toEqual([
      "-A RIVAN-FW1 -d 10.0.0.0/16 -p tcp --dport 23 -j DROP",
      "-A RIVAN-FW1 -g RIVAN-FW1-S",
    ]);
    expect(rules.filter((l) => l.startsWith("-A RIVAN-FW1-S "))).toEqual([
      "-A RIVAN-FW1-S -j RIVAN-FW1-D",
      "-A RIVAN-FW1-S -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN",
      "-A RIVAN-FW1-S -s 10.0.0.0/16 ! -d 10.0.0.0/16 -p tcp --dport 443 -j RETURN",
      "-A RIVAN-FW1-S -j DROP",
    ]);
    // VPC-local traffic never goes through the firewall.
    expect(rules.indexOf("-A RIVAN-FW-IN -s 10.0.0.0/16 -j RETURN")).toBeLessThan(rules.indexOf("-A RIVAN-FW-IN -g RIVAN-FW-INX"));
    // Domain lists load separately (they need the string module).
    expect(script).toContain('-A RIVAN-FW1-D -p tcp -m multiport --dports 80,443 -m string --algo bm --string "evil.example" -j DROP');
    expect(script).toMatch(/iptables-restore --noflush <<DOMAINS \|\| echo/);
  });

  it("rejects bad firewall rules", () => {
    expect(() => agent.checkSpec(spec({ network: network({ firewalls: [fw({ stateful: [{ proto: "tcp", src: "10.0.0.0/16 -j ACCEPT", dst: null, srcPorts: null, dstPorts: null, action: "pass" }] })] }) }))).toThrow(agent.BadRequest);
    expect(() => agent.checkSpec(spec({ network: network({ firewalls: [fw({ domains: { deny: ['x" -j ACCEPT'], allow: null } })] }) }))).toThrow(agent.BadRequest);
    expect(() => agent.checkSpec(spec({ network: network({ firewalls: [fw()] }) }))).not.toThrow();
  });

  it("validates routers and builds their forwarding rules", () => {
    const r = {
      id: "pcx-0a1b2c3d4e5f60718", accountId: "111111111111",
      legs: [{ vpcId: "vpc-0a1b2c3d4e5f60718", cidrs: ["10.0.0.0/16"] }, { vpcId: "vpc-1a1b2c3d4e5f60718", cidrs: ["10.1.0.0/16"] }],
      forward: [{ src: "10.0.0.0/16", dst: "10.1.0.0/16", allow: true }, { src: "10.1.0.0/16", dst: "10.0.0.0/16", allow: true }],
    };
    expect(() => agent.checkRouter(r)).not.toThrow();
    expect(() => agent.checkRouter({ ...r, id: "igw-0a1b2c3d4e5f60718" })).toThrow(agent.BadRequest);
    expect(() => agent.checkRouter({ ...r, legs: [r.legs[0]] })).toThrow(agent.BadRequest);
    expect(() => agent.checkRouter({ ...r, forward: [{ src: "10.0.0.0/16;reboot", dst: "10.1.0.0/16", allow: true }] })).toThrow(agent.BadRequest);
    const script = agent.routerScript(r, [env, { subnet: "100.64.4.0/24", gateway: "100.64.4.1", imdsIp: "100.64.4.2" }]);
    expect(script).toContain("ip route del default");
    expect(script).toContain(String.raw`awk '$4 ~ /^100\.64\.4\./ {print $2; exit}'`);
    expect(script).toContain('ip route replace 10.1.0.0/16 dev "$DEV1"');
    expect(script).toContain("-A FORWARD -s 10.0.0.0/16 -d 10.1.0.0/16 -j ACCEPT");
    expect(script).toContain(":FORWARD DROP [0:0]");
  });

  it("puts a database on its VPC network with rules on that interface only", () => {
    const a = { id: "db-0a1b2c3d4e5f60718", accountId: "111111111111", network: network({ privateIp: "10.0.2.50", subnetCidr: "10.0.2.0/24" }) };
    expect(() => agent.checkAttachment(a)).not.toThrow();
    expect(() => agent.checkAttachment({ ...a, id: "rivandb-x" })).toThrow(agent.BadRequest);
    const script = agent.attachmentScript(a, env);
    expect(script).toContain('ip addr replace 10.0.2.50/32 dev "$DEV"');
    const rules = rulesOf(script);
    expect(rules).toContain("-A INPUT ! -i ${DEV} -j ACCEPT");
    expect(rules).toContain("-A INPUT -s 100.64.3.0/24 -j ACCEPT");
    expect(rules.some((l) => l.includes("4301"))).toBe(false);
    expect(rules).toContain("-A RIVAN-SG-IN -s 203.0.113.0/24 -p tcp --dport 22 -j RETURN");
  });
});

