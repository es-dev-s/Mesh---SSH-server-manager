import { Loader2, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import {
  POSTGRESQL_ENV_PLACEHOLDER,
  REDIS_ENV_PLACEHOLDER,
} from "../../lib/envPlaceholders";
import type { WorkspaceDbDirectUrls } from "../../types/database";
import { getWorkspaceDbDirectUrlsRequest } from "../database/useDatabaseProjects";
import type { EnvVarRow } from "./EnvVarEditor";

function upsertEnvRow(rows: EnvVarRow[], key: string, value: string): EnvVarRow[] {
  const index = rows.findIndex((row) => row.key.trim() === key);
  if (index >= 0) {
    return rows.map((row, rowIndex) =>
      rowIndex === index ? { ...row, key, value } : row,
    );
  }
  return [...rows, { id: crypto.randomUUID(), key, value }];
}

export function DeployEnvDatabasePanel({
  workspaceProjectId,
  envRows,
  onChange,
}: {
  workspaceProjectId: string | null;
  envRows: EnvVarRow[];
  onChange: (rows: EnvVarRow[]) => void;
}) {
  const [urls, setUrls] = useState<WorkspaceDbDirectUrls | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!workspaceProjectId) {
      setUrls(null);
      return;
    }
    setLoading(true);
    void getWorkspaceDbDirectUrlsRequest(workspaceProjectId)
      .then(setUrls)
      .catch(() =>
        setUrls({
          postgresqlUrl: null,
          redisUrl: null,
          postgresqlName: null,
          redisName: null,
        }),
      )
      .finally(() => setLoading(false));
  }, [workspaceProjectId]);

  if (!workspaceProjectId) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
        Link DB
      </span>
      {loading ? <Loader2 className="h-3 w-3 animate-spin text-neutral-500" /> : null}
      <button
        type="button"
        disabled={!urls?.postgresqlUrl}
        onClick={() =>
          onChange(upsertEnvRow(envRows, "DATABASE_URL", POSTGRESQL_ENV_PLACEHOLDER))
        }
        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[10px] font-medium text-neutral-300 hover:bg-white/[0.06] disabled:opacity-40"
        title={POSTGRESQL_ENV_PLACEHOLDER}
      >
        <Plus className="h-3 w-3" />
        Postgres
      </button>
      <button
        type="button"
        disabled={!urls?.redisUrl}
        onClick={() => onChange(upsertEnvRow(envRows, "REDIS_URL", REDIS_ENV_PLACEHOLDER))}
        className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[10px] font-medium text-neutral-300 hover:bg-white/[0.06] disabled:opacity-40"
        title={REDIS_ENV_PLACEHOLDER}
      >
        <Plus className="h-3 w-3" />
        Redis
      </button>
      <span className="text-[10px] text-neutral-600">
        Resolved on deploy · see canvas for links
      </span>
    </div>
  );
}
