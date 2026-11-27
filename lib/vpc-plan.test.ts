import { describe, expect, it } from "vitest";
import { ipCountLabel, validateBlock } from "./cidr";
import { availabilityZones, defaultInput, defaultSubnetCidrs, planVpc, regionShortId, validateVpcInput } from "./vpc-plan";

describe("cidr", () => {
  it("validates VPC blocks", () => {
    expect(validateBlock("10.0.0.0/16")).toBeNull();
    expect(validateBlock("10.0.0.0/15")).toMatch(/between \/16 and \/28/);
    expect(validateBlock("10.0.1.0/16")).toMatch(/10\.0\.0\.0\/16/);
    expect(validateBlock("10.0.0/16")).toMatch(/CIDR block like/);
  });
  it("labels IP counts", () => {
    expect(ipCountLabel("10.0.0.0/16")).toBe("65,536 IPs");
    expect(ipCountLabel("10.0.0.0/20")).toBe("4,096 IPs");
  });
});

describe("regions", () => {
  it("builds AZ ids", () => {
    expect(regionShortId("ap-southeast-1")).toBe("apse1");
    expect(regionShortId("us-east-1")).toBe("use1");
    expect(availabilityZones("ap-southeast-1")[0]).toEqual({ name: "ap-southeast-1a", id: "apse1-az2" });
  });
});

describe("planVpc", () => {
  it("default subnet blocks match the console defaults", () => {
    expect(defaultSubnetCidrs("10.0.0.0/16", 2, 2)).toEqual({
      public: ["10.0.0.0/20", "10.0.16.0/20"],
      private: ["10.0.128.0/20", "10.0.144.0/20"],
    });
  });

  it("VPC and more: 2 AZs, 2 public, 2 private, S3 endpoint", () => {
    const input = { ...defaultInput("ap-southeast-1"), mode: "vpc-and-more" as const, name: "project" };
    const plan = planVpc(input);
    expect(plan.vpcName).toBe("project-vpc");
    expect(plan.subnets.map((s) => s.name)).toEqual([
      "project-subnet-public1-ap-southeast-1a",
      "project-subnet-public2-ap-southeast-1b",
      "project-subnet-private1-ap-southeast-1a",
      "project-subnet-private2-ap-southeast-1b",
    ]);
    expect(plan.routeTables.filter((r) => !r.main).map((r) => r.name)).toEqual([
      "project-rtb-public",
      "project-rtb-private1-ap-southeast-1a",
      "project-rtb-private2-ap-southeast-1b",
    ]);
    expect(plan.connections.map((c) => c.name)).toEqual(["project-igw", "project-vpce-s3"]);
    expect(validateVpcInput(input)).toEqual({});
  });

  it("zonal NAT puts one NAT per AZ and routes private subnets to it", () => {
    const input = { ...defaultInput("ap-southeast-1"), mode: "vpc-and-more" as const, name: "lab", nat: "zonal" as const };
    const plan = planVpc(input);
    const nats = plan.connections.filter((c) => c.kind === "nat");
    expect(nats).toHaveLength(2);
    const priv1 = plan.routeTables.find((r) => r.key === "rtb-private1")!;
    expect(priv1.routes[0]).toEqual({ destination: "0.0.0.0/0", targetKey: "nat-ap-southeast-1a" });
  });

  it("rejects subnets outside the VPC or overlapping", () => {
    const input = {
      ...defaultInput("ap-southeast-1"),
      mode: "vpc-and-more" as const,
      name: "x",
      subnetCidrs: { public: ["10.1.0.0/20", "10.0.0.0/20"], private: ["10.0.0.0/24", ""] },
    };
    const errors = validateVpcInput(input);
    expect(errors["subnet-public1"]).toMatch(/inside the VPC/);
    expect(errors["subnet-private1"]).toMatch(/Overlaps/);
  });
});
