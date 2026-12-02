import { describe, expect, it } from "vitest";
import { buildNetPolicy, buildRouters, naclAllows, sshBlockers, type NetInstance, type NetResource } from "./ec2-netpolicy";

/** A small VPC: public subnet (IGW route), private subnet (NAT route), default NACL and SGs. */
function world(changes: (r: Record<string, NetResource>) => void = () => {}) {
  const r: Record<string, NetResource> = {};
  const add = (id: string, type: string, data: Record<string, unknown>, state = "available", vpcId: string | null = "vpc-1111111111") => {
    r[id] = { id, type, state, vpcId, data };
  };
  add("vpc-1111111111", "vpc", { cidr: "10.0.0.0/16", mainRouteTableId: "rtb-aaaaaaaa01", mainNetworkAclId: "acl-aaaaaaaa01" });
  add("subnet-aaaaaaaa01", "subnet", { cidr: "10.0.1.0/24", routeTableId: "rtb-aaaaaaaa02", networkAclId: "acl-aaaaaaaa01" });
  add("subnet-aaaaaaaa02", "subnet", { cidr: "10.0.2.0/24", routeTableId: "rtb-aaaaaaaa03" });
  add("igw-aaaaaaaa01", "igw", {}, "attached");
  add("nat-aaaaaaaa01", "nat", { subnetId: "subnet-aaaaaaaa01", connectivity: "public" });
  add("vpce-aaaaaaaa01", "endpoint", { serviceName: "com.rivan.ap-southeast-1.s3", endpointType: "Gateway" });
  add("rtb-aaaaaaaa01", "route-table", { main: true, routes: [{ destination: "10.0.0.0/16", target: "local" }] });
  add("rtb-aaaaaaaa02", "route-table", { routes: [{ destination: "10.0.0.0/16", target: "local" }, { destination: "0.0.0.0/0", target: "igw-aaaaaaaa01" }] });
  add("rtb-aaaaaaaa03", "route-table", { routes: [{ destination: "10.0.0.0/16", target: "local" }, { destination: "0.0.0.0/0", target: "nat-aaaaaaaa01" }] });
  add("acl-aaaaaaaa01", "nacl", {
    default: true,
    // The default NACL from "Create VPC" names the peer "source"; edited rules use "peer".
    inbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
    outbound: [{ rule: 100, protocol: "All", port: "All", source: "0.0.0.0/0", action: "Allow" }, { rule: "*", protocol: "All", port: "All", source: "0.0.0.0/0", action: "Deny" }],
  });
  add("sg-aaaaaaaa01", "sg", { inbound: [{ protocol: "All", port: "All", source: "sg-aaaaaaaa01" }], outbound: [{ protocol: "All", port: "All", destination: "0.0.0.0/0" }] });
  add("sg-aaaaaaaa02", "sg", {
    inbound: [
      { protocol: "TCP", port: "22", peer: "0.0.0.0/0" },
      { protocol: "TCP", port: "3306", peer: "sg-aaaaaaaa01" },
      { protocol: "TCP", port: "443", peer: "pl-aaaaaaaa01" },
      { protocol: "TCP", port: "80", peer: "::/0" },
    ],
    outbound: [{ protocol: "All", port: "All", peer: "0.0.0.0/0" }],
  });
  add("pl-aaaaaaaa01", "prefix-list", { entries: [{ cidr: "198.51.100.0/24" }, { cidr: "203.0.113.7/32" }] }, "create-complete", null);
  changes(r);
  return (id: string) => r[id] ?? null;
}
const findIn = (lookup: (id: string) => NetResource | null, ids: string[]) => (type: string) => ids.map(lookup).filter((x): x is NetResource => !!x && x.type === type);

const inst = (over: Partial<NetInstance> = {}): NetInstance => ({
  id: "i-00000000000000001", state: "running", vpcId: "vpc-1111111111", subnetId: "subnet-aaaaaaaa01",
  privateIp: "10.0.1.25", privateDns: "ip-10-0-1-25.ap-southeast-1.compute.internal", publicIp: "13.250.1.2",
  securityGroups: [{ id: "sg-aaaaaaaa02" }], ...over,
});
const web = inst();
const db = inst({ id: "i-00000000000000002", subnetId: "subnet-aaaaaaaa02", privateIp: "10.0.2.40", privateDns: "ip-10-0-2-40.ap-southeast-1.compute.internal", publicIp: null, securityGroups: [{ id: "sg-aaaaaaaa01" }] });

describe("VPC network policy", () => {
  it("public subnet: the IGW route works both ways for an instance with a public IP", () => {
    const p = buildNetPolicy(web, [web, db], world())!;
    expect(p.routes).toEqual([{ cidr: "0.0.0.0/0", out: true, in: true, via: "igw-aaaaaaaa01" }]);
    expect(p.awsApi).toBe(true);
    expect(p.vpcCidrs).toEqual(["10.0.0.0/16"]);
    expect(p.subnetCidr).toBe("10.0.1.0/24");
  });

  it("an IGW route does nothing for an instance without a public IP", () => {
    const p = buildNetPolicy(inst({ publicIp: null }), [], world())!;
    expect(p.routes[0]).toMatchObject({ out: false, in: false });
    expect(p.awsApi).toBe(false);
  });

  it("a detached internet gateway breaks the route", () => {
    const p = buildNetPolicy(web, [], world((r) => { r["igw-aaaaaaaa01"].state = "detached"; r["igw-aaaaaaaa01"].vpcId = null; }))!;
    expect(p.routes[0]).toMatchObject({ out: false, in: false });
    expect(sshBlockers(p)[0]).toMatch(/isn't attached/);
  });

  it("private subnet: a NAT gateway gives outbound only, and only if its own subnet reaches the IGW", () => {
    expect(buildNetPolicy(db, [web, db], world())!.routes).toEqual([{ cidr: "0.0.0.0/0", out: true, in: false, via: "nat-aaaaaaaa01" }]);
    const broken = world((r) => { r["rtb-aaaaaaaa02"].data.routes = [{ destination: "10.0.0.0/16", target: "local" }]; });
    expect(buildNetPolicy(db, [web, db], broken)!.routes[0].out).toBe(false);
    const privateNat = world((r) => { r["nat-aaaaaaaa01"].data.connectivity = "private"; });
    expect(buildNetPolicy(db, [web, db], privateNat)!.routes[0].out).toBe(false);
  });

  it("no route out: only the local route (main route table)", () => {
    const p = buildNetPolicy(inst({ subnetId: "subnet-aaaaaaaa03" }), [], world((r) => {
      r["subnet-aaaaaaaa03"] = { id: "subnet-aaaaaaaa03", type: "subnet", state: "available", vpcId: "vpc-1111111111", data: { cidr: "10.0.3.0/24" } };
    }))!;
    expect(p.routeTableId).toBe("rtb-aaaaaaaa01");
    expect(p.networkAclId).toBe("acl-aaaaaaaa01");
    expect(p.routes).toEqual([]);
    expect(sshBlockers(p)).toEqual([expect.stringMatching(/no 0\.0\.0\.0\/0 route/)]);
  });

  it("an S3 gateway endpoint opens the AWS API endpoints without internet access", () => {
    const p = buildNetPolicy(inst({ subnetId: "subnet-aaaaaaaa03", publicIp: null }), [], world((r) => {
      r["subnet-aaaaaaaa03"] = { id: "subnet-aaaaaaaa03", type: "subnet", state: "available", vpcId: "vpc-1111111111", data: { cidr: "10.0.3.0/24" } };
      r["rtb-aaaaaaaa01"].data.routes = [{ destination: "10.0.0.0/16", target: "local" }, { destination: "pl-s3 (com.rivan.ap-southeast-1.s3)", target: "vpce-aaaaaaaa01" }];
    }))!;
    expect(p.routes).toEqual([]);
    expect(p.awsApi).toBe(true);
  });

  it("sorts routes longest prefix first and drops blackholes and unsupported targets", () => {
    const p = buildNetPolicy(web, [], world((r) => {
      r["rtb-aaaaaaaa02"].data.routes = [
        { destination: "10.0.0.0/16", target: "local" },
        { destination: "0.0.0.0/0", target: "igw-aaaaaaaa01" },
        { destination: "172.16.0.0/12", target: "pcx-aaaaaaaa01", state: "active" },
        { destination: "203.0.113.0/24", target: "igw-aaaaaaaa01", state: "blackhole" },
      ];
    }))!;
    expect(p.routes.map((x) => [x.cidr, x.out])).toEqual([["203.0.113.0/24", false], ["172.16.0.0/12", false], ["0.0.0.0/0", true]]);
  });

  it("flattens NACL rules in rule-number order and ignores the * rule", () => {
    const p = buildNetPolicy(web, [], world((r) => {
      r["acl-aaaaaaaa01"].data.inbound = [
        { rule: "*", protocol: "All", port: "All", peer: "0.0.0.0/0", action: "Deny" },
        { rule: 200, protocol: "TCP", port: "22", peer: "0.0.0.0/0", action: "Allow" },
        { rule: 100, protocol: "TCP", port: "22", peer: "203.0.113.9/32", action: "Deny" },
        { rule: 300, protocol: "TCP", port: "1024-65535", peer: "10.0.0.0/16", action: "Allow" },
      ];
    }))!;
    expect(p.naclIn).toEqual([
      { proto: "tcp", from: 22, to: 22, cidr: "203.0.113.9/32", allow: false },
      { proto: "tcp", from: 22, to: 22, cidr: "0.0.0.0/0", allow: true },
      { proto: "tcp", from: 1024, to: 65535, cidr: "10.0.0.0/16", allow: true },
    ]);
    expect(naclAllows(p.naclIn, "tcp", 22)).toBe(true);
    expect(naclAllows(p.naclIn, "tcp", 22, "203.0.113.9/32")).toBe(false);
  });

  it("resolves security group references to members' private IPs, and prefix lists to their CIDRs", () => {
    const p = buildNetPolicy(web, [web, db], world())!;
    expect(p.sgIn).toEqual([
      { proto: "tcp", from: 22, to: 22, cidr: "0.0.0.0/0", allow: true },
      { proto: "tcp", from: 3306, to: 3306, cidr: "10.0.2.40/32", allow: true },
      { proto: "tcp", from: 443, to: 443, cidr: "198.51.100.0/24", allow: true },
      { proto: "tcp", from: 443, to: 443, cidr: "203.0.113.7/32", allow: true },
    ]);
    // The default group's self-reference: members of sg-aaaaaaaa01 (only the db itself here).
    const d = buildNetPolicy(db, [web, db], world())!;
    expect(d.sgIn).toEqual([{ proto: "all", from: 0, to: 65535, cidr: "10.0.2.40/32", allow: true }]);
    // Stopped instances drop out of references and /etc/hosts.
    const stopped = buildNetPolicy(web, [web, { ...db, state: "stopped" }], world())!;
    expect(stopped.sgIn.some((x) => x.cidr === "10.0.2.40/32")).toBe(false);
    expect(stopped.peers).toEqual([]);
  });

  it("lists live peers for /etc/hosts", () => {
    expect(buildNetPolicy(web, [web, db], world())!.peers).toEqual([
      { ip: "10.0.2.40", names: ["ip-10-0-2-40.ap-southeast-1.compute.internal", "ip-10-0-2-40", "i-00000000000000002"] },
    ]);
  });

  it("explains a NACL that blocks SSH or its replies", () => {
    const p = buildNetPolicy(web, [], world((r) => {
      r["acl-aaaaaaaa01"].data.inbound = [{ rule: 100, protocol: "TCP", port: "22", peer: "0.0.0.0/0", action: "Allow" }];
      r["acl-aaaaaaaa01"].data.outbound = [{ rule: 100, protocol: "TCP", port: "22", peer: "0.0.0.0/0", action: "Allow" }];
    }))!;
    expect(sshBlockers(p)).toEqual([expect.stringMatching(/outbound TCP 1024-65535.*stateless/)]);
    expect(sshBlockers(buildNetPolicy(web, [], world())!)).toEqual([]);
  });

  it("returns null when the subnet is gone", () => {
    expect(buildNetPolicy(inst({ subnetId: "subnet-gone" }), [], world())).toBeNull();
  });

});

/** A second VPC (10.1.0.0/16) peered with the first, and a transit gateway joining both. */
function twoVpcs(changes: (r: Record<string, NetResource>) => void = () => {}) {
  return world((r) => {
    const add = (id: string, type: string, data: Record<string, unknown>, state = "available", vpcId: string | null = "vpc-2222222222") => {
      r[id] = { id, type, state, vpcId, data };
    };
    add("vpc-2222222222", "vpc", { cidr: "10.1.0.0/16", mainRouteTableId: "rtb-bbbbbbbb01", mainNetworkAclId: "acl-aaaaaaaa01" });
    add("subnet-bbbbbbbb01", "subnet", { cidr: "10.1.1.0/24", routeTableId: "rtb-bbbbbbbb01" });
    add("rtb-bbbbbbbb01", "route-table", { main: true, routes: [{ destination: "10.1.0.0/16", target: "local" }, { destination: "10.0.0.0/16", target: "pcx-aaaaaaaa01" }] });
    add("pcx-aaaaaaaa01", "pcx", { peerVpcId: "vpc-2222222222" }, "active", "vpc-1111111111");
    add("tgw-aaaaaaaa01", "tgw", {}, "available", null);
    add("tgw-attach-aaaaaaaa01", "tgw-attachment", { tgwId: "tgw-aaaaaaaa01", attachmentType: "vpc" }, "available", "vpc-1111111111");
    add("tgw-attach-aaaaaaaa02", "tgw-attachment", { tgwId: "tgw-aaaaaaaa01", attachmentType: "vpc" }, "available", "vpc-2222222222");
    add("tgw-rtb-aaaaaaaa01", "tgw-route-table", {
      tgwId: "tgw-aaaaaaaa01", attachmentIds: ["tgw-attach-aaaaaaaa01", "tgw-attach-aaaaaaaa02"], routes: [{ destination: "10.1.2.0/24", attachmentId: null, blackhole: true }],
      propagated: [{ destination: "10.0.0.0/16", attachmentId: "tgw-attach-aaaaaaaa01" }, { destination: "10.1.0.0/16", attachmentId: "tgw-attach-aaaaaaaa02" }],
    }, "available", null);
    changes(r);
  });
}
const ALL = ["pcx-aaaaaaaa01", "tgw-aaaaaaaa01", "tgw-attach-aaaaaaaa01", "tgw-attach-aaaaaaaa02", "tgw-rtb-aaaaaaaa01", "vpc-1111111111", "vpc-2222222222",
  "fw-aaaaaaaa01", "fwp-aaaaaaaa01", "nfw-rg-aaaaaaaa01", "nfw-rg-aaaaaaaa02", "nfw-rg-aaaaaaaa03"];

describe("peering connections, transit gateways and routers", () => {
  it("a route to an active peering connection carries traffic both ways", () => {
    const look = twoVpcs((r) => { (r["rtb-aaaaaaaa02"].data.routes as unknown[]).push({ destination: "10.1.0.0/16", target: "pcx-aaaaaaaa01" }); });
    const p = buildNetPolicy(web, [web], look, findIn(look, ALL))!;
    expect(p.routes.find((x) => x.via === "pcx-aaaaaaaa01")).toEqual({ cidr: "10.1.0.0/16", out: true, in: true, via: "pcx-aaaaaaaa01" });
    const pending = twoVpcs((r) => { r["pcx-aaaaaaaa01"].state = "pending-acceptance"; (r["rtb-aaaaaaaa02"].data.routes as unknown[]).push({ destination: "10.1.0.0/16", target: "pcx-aaaaaaaa01" }); });
    expect(buildNetPolicy(web, [web], pending, findIn(pending, ALL))!.routes.find((x) => x.via === "pcx-aaaaaaaa01")!.out).toBe(false);
  });

  it("a transit gateway route works only with an attachment in this VPC", () => {
    const look = twoVpcs((r) => { (r["rtb-aaaaaaaa02"].data.routes as unknown[]).push({ destination: "10.1.0.0/16", target: "tgw-aaaaaaaa01" }); });
    expect(buildNetPolicy(web, [], look, findIn(look, ALL))!.routes.find((x) => x.via === "tgw-aaaaaaaa01")).toMatchObject({ out: true, in: true });
    const noAttach = findIn(look, ALL.filter((x) => x !== "tgw-attach-aaaaaaaa01"));
    expect(buildNetPolicy(web, [], look, noAttach)!.routes.find((x) => x.via === "tgw-aaaaaaaa01")).toMatchObject({ out: false, in: false });
  });

  it("builds a router per active peering connection and per transit gateway", () => {
    const look = twoVpcs();
    const routers = buildRouters(look, findIn(look, ALL));
    expect(routers.find((x) => x.id === "pcx-aaaaaaaa01")).toEqual({
      id: "pcx-aaaaaaaa01",
      legs: [{ vpcId: "vpc-1111111111", cidrs: ["10.0.0.0/16"] }, { vpcId: "vpc-2222222222", cidrs: ["10.1.0.0/16"] }],
      forward: [{ src: "10.0.0.0/16", dst: "10.1.0.0/16", allow: true }, { src: "10.1.0.0/16", dst: "10.0.0.0/16", allow: true }],
    });
    const tgw = routers.find((x) => x.id === "tgw-aaaaaaaa01")!;
    // Longest prefix first: the blackhole /24 beats the propagated /16.
    expect(tgw.forward.filter((f) => f.src === "10.0.0.0/16")).toEqual([
      { src: "10.0.0.0/16", dst: "10.1.2.0/24", allow: false },
      { src: "10.0.0.0/16", dst: "10.1.0.0/16", allow: true },
      { src: "10.0.0.0/16", dst: "10.1.0.0/16", allow: false },
    ]);
    const inactive = twoVpcs((r) => { r["pcx-aaaaaaaa01"].state = "deleted"; r["tgw-attach-aaaaaaaa02"].state = "deleting"; });
    expect(buildRouters(inactive, findIn(inactive, ALL))).toEqual([]);
  });

  it("security group references and /etc/hosts include databases", () => {
    const dbm: NetInstance = { ...db, id: "db-0123456789abcdef0", privateIp: "10.0.2.50", names: ["shop.0123456789ab.ap-southeast-1.rds.rivan.internal", "rivandb-db-0123456789abcdef0"] };
    const p = buildNetPolicy(web, [web, dbm], world())!;
    expect(p.peers).toContainEqual({ ip: "10.0.2.50", names: ["shop.0123456789ab.ap-southeast-1.rds.rivan.internal", "rivandb-db-0123456789abcdef0"] });
    expect(p.sgIn).toContainEqual({ proto: "tcp", from: 3306, to: 3306, cidr: "10.0.2.50/32", allow: true });
  });
});

describe("Network Firewall", () => {
  const withFirewall = (policy: Record<string, unknown> = {}) => twoVpcs((r) => {
    const add = (id: string, type: string, data: Record<string, unknown>, state = "ready", vpcId: string | null = "vpc-1111111111") => {
      r[id] = { id, type, state, vpcId, data };
    };
    add("subnet-aaaaaaaa09", "subnet", { cidr: "10.0.9.0/24", routeTableId: "rtb-aaaaaaaa09" }, "available");
    add("rtb-aaaaaaaa09", "route-table", { routes: [{ destination: "10.0.0.0/16", target: "local" }, { destination: "0.0.0.0/0", target: "igw-aaaaaaaa01" }] }, "available");
    add("fw-aaaaaaaa01", "firewall", { policyId: "fwp-aaaaaaaa01", endpoints: [{ az: "ap-southeast-1a", subnetId: "subnet-aaaaaaaa09", endpointId: "vpce-fwfwfwfw01" }] });
    add("fwp-aaaaaaaa01", "firewall-policy", { statelessDefault: "forward", ruleOrder: "strict", statefulDefault: "drop-established",
      statelessRuleGroupIds: ["nfw-rg-aaaaaaaa01"], statefulRuleGroupIds: ["nfw-rg-aaaaaaaa02", "nfw-rg-aaaaaaaa03"], ...policy }, "available", null);
    add("nfw-rg-aaaaaaaa01", "nfw-rule-group", { ruleGroupType: "STATELESS", parsed: [
      { priority: 20, action: "forward", protocol: "ALL", source: "0.0.0.0/0", sourcePort: "ANY", destination: "0.0.0.0/0", destinationPort: "ANY" },
      { priority: 10, action: "drop", protocol: "TCP", source: "0.0.0.0/0", sourcePort: "ANY", destination: "10.0.0.0/16", destinationPort: "23" },
    ] }, "available", null);
    add("nfw-rg-aaaaaaaa02", "nfw-rule-group", { ruleGroupType: "STATEFUL", format: "standard", parsed: [
      { action: "pass", protocol: "TLS", source: "$HOME_NET", sourcePort: "ANY", direction: "->", destination: "$EXTERNAL_NET", destinationPort: "443" },
      { action: "alert", protocol: "TCP", source: "ANY", sourcePort: "ANY", direction: "->", destination: "ANY", destinationPort: "80" },
      { action: "pass", protocol: "SSH", source: "203.0.113.0/24", sourcePort: "ANY", direction: "<>", destination: "$HOME_NET", destinationPort: "22" },
    ] }, "available", null);
    add("nfw-rg-aaaaaaaa03", "nfw-rule-group", { ruleGroupType: "STATEFUL", format: "domain-list", domainAction: "DENYLIST", domains: [".evil.example", "bad.example"] }, "available", null);
    r["rtb-aaaaaaaa02"].data.routes = [{ destination: "10.0.0.0/16", target: "local" }, { destination: "0.0.0.0/0", target: "vpce-fwfwfwfw01" }];
  });

  it("a route through a firewall endpoint follows the firewall subnet's route and compiles the policy", () => {
    const look = withFirewall();
    const p = buildNetPolicy(web, [], look, findIn(look, [...ALL, "subnet-aaaaaaaa09"]))!;
    expect(p.routes).toEqual([{ cidr: "0.0.0.0/0", out: true, in: true, via: "vpce-fwfwfwfw01" }]);
    expect(p.firewalls).toHaveLength(1);
    const fw = p.firewalls[0];
    expect(fw.cidrs).toEqual(["0.0.0.0/0"]);
    expect(fw.stateless.map((x) => x.action)).toEqual(["drop", "forward"]);
    expect(fw.stateless[0]).toEqual({ proto: "tcp", src: null, dst: "10.0.0.0/16", srcPorts: null, dstPorts: [23, 23], action: "drop" });
    expect(fw.stateful).toEqual([
      { proto: "tcp", src: "10.0.0.0/16", dst: "!10.0.0.0/16", srcPorts: null, dstPorts: [443, 443], action: "pass" },
      { proto: "tcp", src: "203.0.113.0/24", dst: "10.0.0.0/16", srcPorts: null, dstPorts: [22, 22], action: "pass" },
      { proto: "tcp", src: "10.0.0.0/16", dst: "203.0.113.0/24", srcPorts: [22, 22], dstPorts: null, action: "pass" },
    ]);
    expect(fw.statefulDefault).toBe("drop");
    expect(fw.domains).toEqual({ deny: ["evil.example", "bad.example"], allow: null });
  });

  it("action order puts pass rules first and passes what nothing matched", () => {
    const look = withFirewall({ ruleOrder: "action" });
    const fw = buildNetPolicy(web, [], look, findIn(look, ALL))!.firewalls[0];
    expect(fw.statefulDefault).toBe("pass");
    expect(fw.stateful.every((x) => x.action === "pass")).toBe(true);
  });

  it("no firewall subnet route out means the firewall route goes nowhere", () => {
    const look = twoVpcs((r) => {
      r["fw-aaaaaaaa01"] = { id: "fw-aaaaaaaa01", type: "firewall", state: "ready", vpcId: "vpc-1111111111", data: { endpoints: [{ subnetId: "subnet-aaaaaaaa02", endpointId: "vpce-fwfwfwfw01" }] } };
      r["rtb-aaaaaaaa02"].data.routes = [{ destination: "0.0.0.0/0", target: "vpce-fwfwfwfw01" }];
      r["rtb-aaaaaaaa03"].data.routes = [];
    });
    const p = buildNetPolicy(web, [], look, findIn(look, ALL))!;
    expect(p.routes[0]).toMatchObject({ out: false, in: false });
    expect(p.firewalls).toEqual([]);
  });
});
