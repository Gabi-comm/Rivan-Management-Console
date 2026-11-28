import { db } from "./db";
import { TERMINATED_VISIBLE_MS } from "./ec2-catalog";

const NEXT_STATE: Record<string, string> = {
  pending: "running",
  stopping: "stopped",
  "shutting-down": "terminated",
};

type DueInstance = {
  id: string;
  state: string;
  data: string;
  created_at: number;
};

const DUE_INSTANCES = `FROM ec2_resources
  WHERE account_id = ? AND type = 'instance'
    AND ((state IN ('pending', 'stopping', 'shutting-down')
      AND json_extract(data, '$.transitionAt') <= ?)
    OR (state = 'terminated'
      AND COALESCE(json_extract(data, '$.terminatedAt'), created_at) <= ?))`;

/** Finish due transitions and purge expired instances, including on VPC access. */
export function settle(accountUuid: string): void {
  const now = Date.now();
  const purgeBefore = now - TERMINATED_VISIBLE_MS;
  const due = db.prepare(`SELECT 1 ${DUE_INSTANCES} LIMIT 1`).get(accountUuid, now, purgeBefore);
  if (!due) return;

  // A caller's transaction owns its commit/rollback. Idle polls never take a write lock.
  const ownTransaction = !db.isTransaction;
  if (ownTransaction) db.exec("BEGIN IMMEDIATE");
  try {
    // Re-read after acquiring the lock: another connection may have settled the rows.
    const instances = db
      .prepare(`SELECT id, state, data, created_at ${DUE_INSTANCES}`)
      .all(accountUuid, now, purgeBefore) as DueInstance[];
    for (const instance of instances) {
      const data = JSON.parse(instance.data) as {
        transitionAt?: number;
        terminatedAt?: number;
      };
      const next = NEXT_STATE[instance.state];
      if (next && data.transitionAt !== undefined && data.transitionAt <= now) {
        instance.state = next;
        if (next === "terminated") data.terminatedAt = data.transitionAt;
        delete data.transitionAt;
        db.prepare("UPDATE ec2_resources SET state = ?, data = ? WHERE account_id = ? AND id = ?").run(
          next,
          JSON.stringify(data),
          accountUuid,
          instance.id,
        );
      }
      if (instance.state === "terminated" && (data.terminatedAt ?? instance.created_at) <= purgeBefore) {
        db.prepare("DELETE FROM ec2_resources WHERE account_id = ? AND id = ?").run(accountUuid, instance.id);
      }
    }
    if (ownTransaction) db.exec("COMMIT");
  } catch (err) {
    if (ownTransaction) db.exec("ROLLBACK");
    throw err;
  }
}
