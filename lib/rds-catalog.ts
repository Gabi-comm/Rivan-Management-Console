/** RDS engines, versions, instance classes and tunable parameters (client + server safe). */

export type RdsEngine = "mysql" | "mariadb" | "postgres";

export const RDS_ENGINES: {
  id: RdsEngine;
  label: string;
  port: number;
  /** Console version → the agent's image tag. */
  versions: { version: string; major: string }[];
  logo: string;
}[] = [
  {
    id: "mysql", label: "MySQL Community", port: 3306, logo: "#00758f",
    versions: [{ version: "8.4.4", major: "8.4" }, { version: "8.0.41", major: "8.0" }],
  },
  {
    id: "mariadb", label: "MariaDB", port: 3306, logo: "#c0765a",
    versions: [{ version: "11.4.5", major: "11.4" }, { version: "10.11.11", major: "10.11" }],
  },
  {
    id: "postgres", label: "PostgreSQL", port: 5432, logo: "#336791",
    versions: [{ version: "17.4", major: "17" }, { version: "16.8", major: "16" }, { version: "15.12", major: "15" }],
  },
];

export const engineInfo = (id: string) => RDS_ENGINES.find((e) => e.id === id);
export const majorOf = (engine: string, version: string) =>
  engineInfo(engine)?.versions.find((v) => v.version === version)?.major ?? version.split(".").slice(0, engine === "postgres" ? 1 : 2).join(".");
export const familyOf = (engine: string, version: string) => `${engine}${majorOf(engine, version)}`;

/** Instance classes. "Lab" is what the container really gets on the Rivan VM. */
export const RDS_CLASSES: { id: string; vcpu: number; memGiB: number; lab: string }[] = [
  { id: "db.t3.micro", vcpu: 2, memGiB: 1, lab: "0.5 vCPU, 384 MiB on this lab server" },
  { id: "db.t3.small", vcpu: 2, memGiB: 2, lab: "1 vCPU, 768 MiB on this lab server" },
  { id: "db.t3.medium", vcpu: 2, memGiB: 4, lab: "2 vCPUs, 1.5 GiB on this lab server" },
];

export const RDS_FAMILIES = RDS_ENGINES.flatMap((e) => e.versions.map((v) => `${e.id}${v.major}`));

/** Parameters you can change in a custom parameter group, with their defaults. */
export const RDS_PARAMETERS: Record<RdsEngine, { name: string; default: string; description: string; pattern: RegExp }[]> = {
  mysql: [
    { name: "max_connections", default: "151", description: "Most client connections at once.", pattern: /^\d{1,5}$/ },
    { name: "character_set_server", default: "utf8mb4", description: "Default character set.", pattern: /^[a-z0-9_]+$/ },
    { name: "collation_server", default: "utf8mb4_0900_ai_ci", description: "Default collation.", pattern: /^[a-z0-9_]+$/ },
    { name: "wait_timeout", default: "28800", description: "Seconds before an idle connection is closed.", pattern: /^\d{1,7}$/ },
    { name: "slow_query_log", default: "0", description: "Log slow queries (1 = on).", pattern: /^[01]$/ },
    { name: "long_query_time", default: "10", description: "Seconds before a query counts as slow.", pattern: /^\d{1,4}(\.\d+)?$/ },
    { name: "sql_mode", default: "STRICT_TRANS_TABLES,NO_ENGINE_SUBSTITUTION", description: "SQL modes, separated by commas.", pattern: /^[A-Z_,]*$/ },
    { name: "log_bin_trust_function_creators", default: "0", description: "Let users create functions without SUPER (1 = on).", pattern: /^[01]$/ },
  ],
  mariadb: [
    { name: "max_connections", default: "151", description: "Most client connections at once.", pattern: /^\d{1,5}$/ },
    { name: "character_set_server", default: "utf8mb4", description: "Default character set.", pattern: /^[a-z0-9_]+$/ },
    { name: "wait_timeout", default: "28800", description: "Seconds before an idle connection is closed.", pattern: /^\d{1,7}$/ },
    { name: "slow_query_log", default: "0", description: "Log slow queries (1 = on).", pattern: /^[01]$/ },
    { name: "long_query_time", default: "10", description: "Seconds before a query counts as slow.", pattern: /^\d{1,4}(\.\d+)?$/ },
    { name: "sql_mode", default: "STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION", description: "SQL modes.", pattern: /^[A-Z_,]*$/ },
  ],
  postgres: [
    { name: "max_connections", default: "100", description: "Most client connections at once.", pattern: /^\d{1,5}$/ },
    { name: "shared_buffers", default: "64MB", description: "Memory for caching data (keep under the class's memory).", pattern: /^\d{1,6}(kB|MB|GB)$/ },
    { name: "work_mem", default: "4MB", description: "Memory per sort or hash operation.", pattern: /^\d{1,6}(kB|MB|GB)$/ },
    { name: "log_min_duration_statement", default: "-1", description: "Log statements slower than this many ms (-1 = off).", pattern: /^-?\d{1,7}$/ },
    { name: "statement_timeout", default: "0", description: "Cancel statements running longer than this many ms (0 = never).", pattern: /^\d{1,8}$/ },
    { name: "timezone", default: "UTC", description: "Time zone for timestamps.", pattern: /^[A-Za-z0-9_+-]{1,40}$/ },
  ],
};

export const engineOfFamily = (family: string): RdsEngine =>
  family.startsWith("mariadb") ? "mariadb" : family.startsWith("postgres") ? "postgres" : "mysql";

export const RDS_EVENT_CATEGORIES = ["availability", "backup", "configuration change", "creation", "deletion", "failure", "notification", "restoration"];

/** Option group options per engine (recorded settings; not plugins installed in the container). */
export const RDS_OPTIONS: Record<string, { name: string; description: string }[]> = {
  mysql: [
    { name: "MARIADB_AUDIT_PLUGIN", description: "Records database activity, like logins and queries, for auditing." },
    { name: "MEMCACHED", description: "Memcached interface to InnoDB tables (MySQL 8.0 only)." },
  ],
  mariadb: [{ name: "MARIADB_AUDIT_PLUGIN", description: "Records database activity, like logins and queries, for auditing." }],
};

export const RDS_CA = { current: "rds-ca-rsa2048-g1", expires: "2061-05-23" };
