import type { EnvVarRow } from "../pages/deploy/EnvVarEditor";

export const POSTGRESQL_ENV_PLACEHOLDER = "{PostgreSQL.direct}";
export const REDIS_ENV_PLACEHOLDER = "{Redis.direct}";

export const POSTGRESQL_ENV_PLACEHOLDERS = [
  "{PostgreSQL.direct}",
  "{Postgresql.direct}",
  "{POSTGRESQL.direct}",
] as const;

export const REDIS_ENV_PLACEHOLDERS = ["{Redis.direct}", "{REDIS.direct}"] as const;

export const ENV_PLACEHOLDER_HINT =
  "Use {PostgreSQL.direct} or {Redis.direct} to bind this app's isolated databases from the same project.";

function envText(rows: EnvVarRow[]): string {
  return rows.map((row) => `${row.key}=${row.value}`).join("\n");
}

export function envContentUsesPostgresql(content: string): boolean {
  return POSTGRESQL_ENV_PLACEHOLDERS.some((token) => content.includes(token));
}

export function envContentUsesRedis(content: string): boolean {
  return REDIS_ENV_PLACEHOLDERS.some((token) => content.includes(token));
}

export function envRowsUsePostgresql(rows: EnvVarRow[]): boolean {
  return envContentUsesPostgresql(envText(rows));
}

export function envRowsUseRedis(rows: EnvVarRow[]): boolean {
  return envContentUsesRedis(envText(rows));
}

export type DbEnvBinding = {
  engine: "postgresql" | "redis";
  envKey: string;
  placeholder: string;
};

export function detectDbEnvBindings(rows: EnvVarRow[]): DbEnvBinding[] {
  const bindings: DbEnvBinding[] = [];
  for (const row of rows) {
    const key = row.key.trim();
    const value = row.value.trim();
    if (!key || !value) continue;
    // Check both independently — a single value could contain both placeholders
    if (POSTGRESQL_ENV_PLACEHOLDERS.some((token) => value.includes(token))) {
      bindings.push({
        engine: "postgresql",
        envKey: key,
        placeholder: POSTGRESQL_ENV_PLACEHOLDER,
      });
    }
    if (REDIS_ENV_PLACEHOLDERS.some((token) => value.includes(token))) {
      bindings.push({
        engine: "redis",
        envKey: key,
        placeholder: REDIS_ENV_PLACEHOLDER,
      });
    }
  }
  return bindings;
}
