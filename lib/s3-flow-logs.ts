import "server-only";
import { db } from "./db";
import { getBucketView, putObjectFromBuffer, type Account } from "./s3-store";

/** One lab-generated sample on flow-log creation; never presented as captured traffic. */
export function writeFlowLog(
  account: Account,
  vpc: { id: string; region: string },
  flow: { id: string; destinationName: string; trafficType: string; interval: number },
) {
  if (!getBucketView(account, flow.destinationName)?.isOwner) {
    throw new Error("Choose an existing S3 bucket owned by this account.");
  }
  const now = Date.now(),
    stamp = new Date(now).toISOString(),
    sec = Math.floor(now / 1000);
  const lines = [
    "# Lab-generated flow log sample; these records are derived from EC2 configuration, not captured network traffic.",
    "version account-id interface-id srcaddr dstaddr srcport dstport protocol packets bytes start end action log-status",
  ];
  const instances = db
    .prepare(
      `SELECT id, data
       FROM ec2_resources
       WHERE account_id = ? AND vpc_id = ? AND type = 'instance' AND state != 'terminated'`,
    )
    .all(account.id, vpc.id) as { id: string; data: string }[];
  for (const instance of instances) {
    const data = JSON.parse(instance.data);
    for (const groupId of (data.securityGroupIds ?? []) as string[]) {
      const group = db
        .prepare("SELECT data FROM vpc_resources WHERE id = ? AND account_id = ? AND type = 'sg'")
        .get(groupId, account.id) as { data: string } | undefined;
      if (!group) {
        continue;
      }
      const rules = JSON.parse(group.data).inbound as { port?: string; protocol?: string }[] | undefined;
      for (const rule of rules ?? []) {
        const port = /^\d+/.exec(String(rule.port ?? ""))?.[0] ?? "0";
        const protocol = rule.protocol === "UDP" ? 17 : rule.protocol === "ICMP" ? 1 : 6;
        const interfaceId = `eni-${instance.id.replace(/^i-/, "")}`;
        const action = flow.trafficType === "REJECT" ? "REJECT" : "ACCEPT";
        const addresses = `${data.privateIp} ${data.privateIp} 49152 ${port}`;
        const traffic = `${protocol} 1 64 ${sec - flow.interval} ${sec} ${action} OK`;
        lines.push(`2 ${account.accountId} ${interfaceId} ${addresses} ${traffic}`);
      }
    }
  }
  const compact = stamp.slice(0, 16).replace(/[-:]/g, "") + "Z";
  const datePath = `${stamp.slice(0, 4)}/${stamp.slice(5, 7)}/${stamp.slice(8, 10)}`;
  const filename = `${account.accountId}_vpcflowlogs_${vpc.region}_${flow.id}_${compact}.log`;
  const key = `AWSLogs/${account.accountId}/vpcflowlogs/${vpc.region}/${datePath}/${filename}`;
  return putObjectFromBuffer(account, flow.destinationName, key, lines.join("\n") + "\n", {
    contentType: "text/plain",
    metadata: { "lab-generated": "true", "vpc-id": vpc.id, "flow-log-id": flow.id },
  });
}
