import { describe, expect, it } from "vitest";
import { AMIS } from "./ec2-catalog";
import { allocateIps, defaultLaunchInput, newGroupRules, usableIps, validateLaunchInput, validateTags, type LaunchInput } from "./ec2-plan";

const valid = () => ({ ...defaultLaunchInput(), vpcId: "vpc-test", subnetId: "subnet-test" });

describe("EC2 private IP allocation", () => {
  it("reserves the first four and last address and skips used addresses", () => {
    expect(usableIps("10.0.0.0/29")).toBe(3);
    expect(allocateIps("10.0.0.0/29", ["10.0.0.4"], 2)).toEqual(["10.0.0.5", "10.0.0.6"]);
    expect(allocateIps("10.0.0.0/29", [], 3)).toEqual(["10.0.0.4", "10.0.0.5", "10.0.0.6"]);
    expect(allocateIps("10.0.0.0/29", ["10.0.0.4", "10.0.0.5", "10.0.0.6"], 1)).toBeNull();
    expect(allocateIps("bad", [], 1)).toBeNull();
  });
});

describe("EC2 launch validation", () => {
  it("accepts the defaults with networking selected", () => expect(validateLaunchInput(valid())).toEqual({}));
  it("requires a 30 GiB Windows root volume", () => {
    const input = { ...valid(), amiId: AMIS.find((a) => a.platform === "Windows")!.id };
    expect(validateLaunchInput(input).volumeSize).toMatch(/30/);
    expect(validateLaunchInput({ ...input, volumeSize: 30 })).toEqual({});
  });
  it.each([0, -1, 11, 1.5, NaN])("rejects count %s", (count) => expect(validateLaunchInput({ ...valid(), count }).count).toBeTruthy());
  it("rejects invalid admin CIDRs, Name tags and excessive user data", () => {
    const input = valid(); input.newSecurityGroup.adminSource = "10.0.0.1/24";
    expect(validateLaunchInput(input)["newSecurityGroup.adminSource"]).toBeTruthy();
    expect(validateLaunchInput({ ...valid(), tags: [{ key: "Name", value: "test" }] }).tags).toBeTruthy();
    expect(validateLaunchInput({ ...valid(), userData: "é".repeat(8193) }).userData).toBeTruthy();
    expect(validateLaunchInput({ ...valid(), userData: "x".repeat(16384) })).toEqual({});
  });
  it("returns errors for untrusted bodies and malformed tags", () => {
    for (const input of [null, [], { ...valid(), count: "2" }, { ...valid(), tags: [null] }, { ...valid(), tags: [{ key: 3, value: "v" }] }, { ...valid(), newSecurityGroup: "bad" }]) {
      expect(Object.keys(validateLaunchInput(input as unknown as LaunchInput)).length).toBeGreaterThan(0);
    }
    expect(validateTags([{ key: " x ", value: "v" }, { key: "x", value: "v" }])).toHaveProperty("tag1");
  });
  it("counts Name toward the 50 tag limit", () => {
    const tags = Array.from({ length: 50 }, (_, i) => ({ key: `tag${i}`, value: "" }));
    expect(validateLaunchInput({ ...valid(), name: "test", tags }).tags).toBeTruthy();
  });
});

describe("wizard security group rules", () => {
  it("uses the admin source for SSH/RDP and public sources for HTTP/HTTPS", () => {
    const rules = newGroupRules({ ...defaultLaunchInput().newSecurityGroup, adminSource: "203.0.113.7/32", allowRdp: true, allowHttp: true, allowHttps: true });
    expect(rules.inbound.map((r) => [r.port, r.peer])).toEqual([["22", "203.0.113.7/32"], ["3389", "203.0.113.7/32"], ["80", "0.0.0.0/0"], ["443", "0.0.0.0/0"]]);
    expect(rules.outbound).toEqual([{ protocol: "All", port: "All", peer: "0.0.0.0/0", description: "" }]);
  });
});
