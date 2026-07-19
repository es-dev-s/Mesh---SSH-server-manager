import { ChevronLeft, Loader2, Table2 } from "lucide-react";
import { useEffect, useState } from "react";
import { LogTerminal } from "../../components/ui/LogTerminal";
import type {
  DatabaseServiceId,
  PostgresProjectDetail,
  PostgresTablePreview,
  RedisProject,
} from "../../types/database";
import { formatBytes } from "../../types/database";
import {
  fetchPostgresProjectRequest,
  fetchPostgresTablePreviewRequest,
  fetchRedisProjectRequest,
  fetchServiceLogsRequest,
} from "./useDatabaseInventory";

type DetailTab = "projects" | "logs";

export function DatabaseDetailPanel({
  serviceId,
  serverHost,
  postgresProjects,
  redisProjects,
  onBack,
}: {
  serviceId: DatabaseServiceId;
  serverHost: string;
  postgresProjects: { name: string; sizeBytes: number; tableCount: number }[];
  redisProjects: { dbIndex: number; keyCount: number }[];
  onBack: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>("projects");
  const [selectedPgDb, setSelectedPgDb] = useState<string | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [selectedRedisDb, setSelectedRedisDb] = useState<number | null>(null);
  const [pgDetail, setPgDetail] = useState<PostgresProjectDetail | null>(null);
  const [tablePreview, setTablePreview] = useState<PostgresTablePreview | null>(null);
  const [redisDetail, setRedisDetail] = useState<RedisProject | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const serviceLabel = serviceId === "postgresql" ? "PostgreSQL" : "Redis";

  useEffect(() => {
    setTab("projects");
    setSelectedPgDb(null);
    setSelectedTable(null);
    setSelectedRedisDb(null);
    setPgDetail(null);
    setTablePreview(null);
    setRedisDetail(null);
    setError(null);
  }, [serviceId]);

  useEffect(() => {
    if (tab !== "logs") return;
    setLoading(true);
    setError(null);
    void fetchServiceLogsRequest(serviceId)
      .then((result) => setLogs(result.lines))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [tab, serviceId]);

  async function openPostgresDb(name: string) {
    setSelectedPgDb(name);
    setSelectedTable(null);
    setTablePreview(null);
    setLoading(true);
    setError(null);
    try {
      setPgDetail(await fetchPostgresProjectRequest(name));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function openTable(database: string, table: string) {
    setSelectedTable(table);
    setLoading(true);
    setError(null);
    try {
      setTablePreview(await fetchPostgresTablePreviewRequest(database, table));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  async function openRedisDb(dbIndex: number) {
    setSelectedRedisDb(dbIndex);
    setLoading(true);
    setError(null);
    try {
      setRedisDetail(await fetchRedisProjectRequest(dbIndex));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#141416]/90 backdrop-blur-xl">
      <div className="flex items-center justify-between gap-3 border-b border-white/[0.06] px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/[0.05] hover:text-white"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-[14px] font-semibold text-white">{serviceLabel}</p>
            <p className="truncate text-[11px] text-neutral-500">{serverHost}</p>
          </div>
        </div>
        <div className="flex rounded-lg border border-white/[0.06] p-0.5">
          {(["projects", "logs"] as DetailTab[]).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setTab(item)}
              className={[
                "rounded-md px-2.5 py-1 text-[11px] font-semibold capitalize",
                tab === item ? "bg-white text-black" : "text-neutral-400 hover:text-white",
              ].join(" ")}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {error ? (
          <p className="mb-3 rounded-lg border border-[#ff453a]/20 bg-[#ff453a]/10 px-3 py-2 text-[12px] text-[#ff6961]">
            {error}
          </p>
        ) : null}

        {loading ? (
          <div className="flex items-center gap-2 py-8 text-[12px] text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading…
          </div>
        ) : null}

        {tab === "logs" ? (
          <LogTerminal lines={logs} title={`${serviceLabel} logs`} subtitle="journalctl" maxHeight={420} />
        ) : serviceId === "postgresql" ? (
          <PostgresProjectsView
            projects={postgresProjects}
            selectedDb={selectedPgDb}
            pgDetail={pgDetail}
            selectedTable={selectedTable}
            tablePreview={tablePreview}
            onSelectDb={openPostgresDb}
            onSelectTable={openTable}
            onBackDb={() => {
              setSelectedPgDb(null);
              setSelectedTable(null);
              setPgDetail(null);
              setTablePreview(null);
            }}
            onBackTable={() => {
              setSelectedTable(null);
              setTablePreview(null);
            }}
          />
        ) : (
          <RedisProjectsView
            projects={redisProjects}
            selectedDb={selectedRedisDb}
            detail={redisDetail}
            onSelectDb={openRedisDb}
            onBack={() => {
              setSelectedRedisDb(null);
              setRedisDetail(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

function PostgresProjectsView({
  projects,
  selectedDb,
  pgDetail,
  selectedTable,
  tablePreview,
  onSelectDb,
  onSelectTable,
  onBackDb,
  onBackTable,
}: {
  projects: { name: string; sizeBytes: number; tableCount: number }[];
  selectedDb: string | null;
  pgDetail: PostgresProjectDetail | null;
  selectedTable: string | null;
  tablePreview: PostgresTablePreview | null;
  onSelectDb: (name: string) => void;
  onSelectTable: (database: string, table: string) => void;
  onBackDb: () => void;
  onBackTable: () => void;
}) {
  if (selectedTable && tablePreview) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBackTable} className="text-[12px] text-neutral-400 hover:text-white">
          ← Back to tables
        </button>
        <div>
          <h4 className="text-[13px] font-semibold text-white">{tablePreview.table}</h4>
          <p className="text-[11px] text-neutral-500">{tablePreview.database} · sample rows</p>
        </div>
        <SchemaTable columns={tablePreview.columns} rows={tablePreview.rows} />
      </div>
    );
  }

  if (selectedDb && pgDetail) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBackDb} className="text-[12px] text-neutral-400 hover:text-white">
          ← All projects
        </button>
        <div>
          <h4 className="text-[13px] font-semibold text-white">{pgDetail.name}</h4>
          <p className="text-[11px] text-neutral-500">
            {formatBytes(pgDetail.sizeBytes)} · {pgDetail.tables.length} tables
          </p>
        </div>
        <div className="space-y-2">
          {pgDetail.tables.map((table) => (
            <button
              key={table.name}
              type="button"
              onClick={() => onSelectTable(pgDetail.name, table.name)}
              className="flex w-full items-start gap-3 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-3 text-left hover:bg-white/[0.04]"
            >
              <Table2 className="mt-0.5 h-4 w-4 shrink-0 text-neutral-400" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-semibold text-white">{table.name}</p>
                <p className="mt-0.5 text-[11px] text-neutral-500">
                  ~{table.rowEstimate.toLocaleString()} rows · {table.columns.length} columns
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {table.columns.slice(0, 4).map((col) => (
                    <span
                      key={col.name}
                      className="rounded-md bg-white/[0.04] px-2 py-0.5 font-mono text-[10px] text-neutral-400"
                    >
                      {col.name}
                      {col.isPrimaryKey ? " · pk" : ""}
                    </span>
                  ))}
                </div>
              </div>
            </button>
          ))}
          {pgDetail.tables.length === 0 ? (
            <p className="text-[12px] text-neutral-500">No public tables in this database.</p>
          ) : null}
        </div>
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <p className="py-8 text-center text-[12px] text-neutral-500">
        No PostgreSQL databases found. Install PostgreSQL from the Apps page.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
        Production projects
      </p>
      {projects.map((project) => (
        <button
          key={project.name}
          type="button"
          onClick={() => onSelectDb(project.name)}
          className="flex w-full items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-left hover:bg-white/[0.04]"
        >
          <div>
            <p className="text-[13px] font-semibold text-white">{project.name}</p>
            <p className="text-[11px] text-neutral-500">
              {project.tableCount} tables · {formatBytes(project.sizeBytes)}
            </p>
          </div>
          <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]" />
        </button>
      ))}
    </div>
  );
}

function RedisProjectsView({
  projects,
  selectedDb,
  detail,
  onSelectDb,
  onBack,
}: {
  projects: { dbIndex: number; keyCount: number }[];
  selectedDb: number | null;
  detail: RedisProject | null;
  onSelectDb: (dbIndex: number) => void;
  onBack: () => void;
}) {
  if (selectedDb !== null && detail) {
    return (
      <div className="space-y-3">
        <button type="button" onClick={onBack} className="text-[12px] text-neutral-400 hover:text-white">
          ← All Redis DBs
        </button>
        <div>
          <h4 className="text-[13px] font-semibold text-white">DB {detail.dbIndex}</h4>
          <p className="text-[11px] text-neutral-500">
            {detail.keyCount.toLocaleString()} keys · {detail.expires.toLocaleString()} with TTL
          </p>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-black/20 p-3">
          <p className="mb-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
            Sample keys
          </p>
          <div className="max-h-[320px] space-y-1 overflow-y-auto font-mono text-[11px] text-neutral-300">
            {detail.sampleKeys.map((key) => (
              <div key={key} className="truncate rounded bg-white/[0.03] px-2 py-1">
                {key}
              </div>
            ))}
            {detail.sampleKeys.length === 0 ? (
              <p className="text-neutral-600">No keys sampled in this database.</p>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <p className="py-8 text-center text-[12px] text-neutral-500">
        No Redis keyspaces found. Install Redis from the Apps page.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500">
        Redis databases
      </p>
      {projects.map((project) => (
        <button
          key={project.dbIndex}
          type="button"
          onClick={() => onSelectDb(project.dbIndex)}
          className="flex w-full items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-4 py-3 text-left hover:bg-white/[0.04]"
        >
          <div>
            <p className="text-[13px] font-semibold text-white">DB {project.dbIndex}</p>
            <p className="text-[11px] text-neutral-500">{project.keyCount.toLocaleString()} keys</p>
          </div>
          <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]" />
        </button>
      ))}
    </div>
  );
}

function SchemaTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return (
    <div className="overflow-hidden rounded-xl border border-white/[0.06]">
      <div className="overflow-x-auto">
        <table className="min-w-full text-left text-[11px]">
          <thead className="border-b border-white/[0.06] bg-white/[0.03]">
            <tr>
              {columns.map((column) => (
                <th key={column} className="px-3 py-2 font-semibold text-neutral-300">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index} className="border-b border-white/[0.04] last:border-0">
                {row.map((cell, cellIndex) => (
                  <td key={cellIndex} className="max-w-[180px] truncate px-3 py-2 font-mono text-neutral-400">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-[11px] text-neutral-600">No rows in this table.</p>
      ) : null}
    </div>
  );
}
