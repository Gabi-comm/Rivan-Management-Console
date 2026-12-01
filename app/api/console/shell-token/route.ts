import { getInstanceView } from "@/lib/ec2-store";
import { runsInContainer } from "@/lib/ec2-runtime";
import { signToken } from "@/lib/jwt";
import { getAccount } from "@/lib/session";

/**
 * Short-lived ticket the browser hands to the RivanShell gateway over WebSocket.
 * With { instanceId }, the ticket is for EC2 Instance Connect: a shell on that instance
 * (checked here: the account's own running Linux instance in a container).
 */
export async function POST(req: Request) {
  const account = await getAccount();
  if (!account) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { instanceId?: unknown };
  let ec2: { ec2Instance: string; ec2User: string } | null = null;
  if (body && typeof body.instanceId === "string") {
    const view = getInstanceView(account, body.instanceId);
    if (!view) return Response.json({ error: "Instance not found." }, { status: 404 });
    if (view.state !== "running") return Response.json({ error: `The instance is ${view.state}. Start it to connect.` }, { status: 409 });
    if (!runsInContainer(view))
      return Response.json({ error: view.platform === "Windows" ? "EC2 Instance Connect isn't available for Windows instances." : "This instance is simulated (no EC2 agent), so there is nothing to connect to." }, { status: 409 });
    ec2 = { ec2Instance: view.id, ec2User: view.defaultUser };
  }
  const token = await signToken(
    { accountId: account.accountId, accountName: account.accountName, region: account.region, ...(ec2 ?? {}) },
    { subject: account.id, audience: "rivanshell", expiresIn: "60s" },
  );
  return Response.json({ token, url: process.env.SHELL_WS_URL || null });
}
