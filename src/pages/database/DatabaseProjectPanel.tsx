import {
  AlertTriangle,
  Check,
  Copy,
  Database,
  Eye,
  EyeOff,
  Loader2,
  Table2,
  Trash2,
  Wifi,
} from "lucide-react";
import { useEffect, useState } from "react";
import type {
  ConfigureRemoteAccessResult,
  DbProjectDetail,
  DbProjectSummary,
  PostgresProjectDetail,
  PostgresTablePreview,
  RedisProject,
} from "../../types/database";
import { formatBytes } from "../../types/database";
import {
  fetchPostgresProjectRequest,
  fetchPostgresTablePreviewRequest,
  fetchRedisProjectRequest,
} from "./useDatabaseInventory";
import {
  configureDbRemoteAccessRequest,
  deleteDbProjectRequest,
  getDbProjectRequest,
} from "./useDatabaseProjects";
import { PostgresMigrationSection } from "./PostgresMigrationSection";

type PanelTab = "variables" | "data" | "migrate" | "access" | "settings";

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

function VariableRow({
  variable,
  revealed,
  onToggle,
  onCopy,
  copiedKey,
}: {
  variable: { key: string; value: string; secret: boolean; description: string };
  revealed: boolean;
  onToggle: () => void;
  onCopy: () => void;
  copiedKey: string | null;
}) {
  const displayValue =
    variable.secret && !revealed ? "••••••••••••••••" : variable.value;

  return (
    <div className="rounded-xl border border-white/[0.06] bg-[#141416]/80 px-3 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="font-mono text-[11px] font-semibold text-violet-300">{variable.key}</p>
          <p className="mt-0.5 text-[10px] text-neutral-500">{variable.description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {variable.secret ? (
            <button
              type="button"
              onClick={onToggle}
              className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/[0.06] hover:text-white"
              aria-label={revealed ? "Hide value" : "Reveal value"}
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onCopy}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-white/[0.06] hover:text-white"
            aria-label={`Copy ${variable.key}`}
          >
            {copiedKey === variable.key ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </div>
      <p className="mt-2 break-all font-mono text-[11px] text-neutral-200">{displayValue}</p>
    </div>
  );
}

export function DatabaseProjectPanel({
  project,
  onClose,
  onDeleted,
}: {
  project: DbProjectSummary;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [tab, setTab] = useState<PanelTab>("variables");
  const [detail, setDetail] = useState<DbProjectDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revealedSecrets, setRevealedSecrets] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [pgDetail, setPgDetail] = useState<PostgresProjectDetail | null>(null);
  const [tablePreview, setTablePreview] = useState<PostgresTablePreview | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [redisDetail, setRedisDetail] = useState<RedisProject | null>(null);
  const [dataLoading, setDataLoading] = useState(false);

  const [confirmName, setConfirmName] = useState("");
  const [sudoPassword, setSudoPassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  const [accessSudo, setAccessSudo] = useState("");
  const [configuringAccess, setConfiguringAccess] = useState(false);
  const [accessResult, setAccessResult] = useState<ConfigureRemoteAccessResult | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);

  useEffect(() => {
    setTab("variables");
    setDetail(null);
    setError(null);
    setPgDetail(null);
    setTablePreview(null);
    setSelectedTable(null);
    setRedisDetail(null);
    setConfirmName("");
    setSudoPassword("");
    setAccessSudo("");
    setAccessResult(null);
    setAccessError(null);
    setLoading(true);

    void getDbProjectRequest(project.id)
      .then(setDetail)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [project.id]);

  useEffect(() => {
    if (tab !== "data") return;

    setDataLoading(true);
    setError(null);
    setPgDetail(null);
    setTablePreview(null);
    setSelectedTable(null);
    setRedisDetail(null);

    const load = async () => {
      try {
        if (project.engine === "postgresql") {
          setPgDetail(await fetchPostgresProjectRequest(project.resourceName));
        } else if (project.redisDbIndex !== null) {
          setRedisDetail(await fetchRedisProjectRequest(project.redisDbIndex));
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setDataLoading(false);
      }
    };

    void load();
  }, [tab, project.engine, project.resourceName, project.redisDbIndex]);

  async function openTable(table: string) {
    setSelectedTable(table);
    setDataLoading(true);
    setError(null);
    try {
      setTablePreview(
        await fetchPostgresTablePreviewRequest(project.resourceName, table),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDataLoading(false);
    }
  }

  async function handleCopy(key: string, value: string) {
    await copyText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  async function handleCopyAll() {
    if (!detail) return;
    const env = detail.variables.map((v) => `${v.key}=${v.value}`).join("\n");
    await copyText(env);
    setCopiedKey("__all__");
    window.setTimeout(() => setCopiedKey(null), 1500);
  }

  async function handleDelete() {
    setDeleting(true);
    setError(null);
    try {
      await deleteDbProjectRequest({
        id: project.id,
        confirmName: confirmName.trim(),
        sudoPassword: sudoPassword || undefined,
      });
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  }

  async function handleConfigureAccess() {
    setConfiguringAccess(true);
    setAccessResult(null);
    setAccessError(null);
    try {
      const result = await configureDbRemoteAccessRequest(accessSudo || undefined);
      setAccessResult(result);
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : String(err));
    } finally {
      setConfiguringAccess(false);
    }
  }

  const engineLabel = project.engine === "postgresql" ? "PostgreSQL" : "Redis";
  const engineAccent =
    project.engine === "postgresql" ? "text-[#6cb2eb]" : "text-[#f87171]";

  return (
    <div className="flex h-full min-h-[360px] flex-col overflow-hidden rounded-2xl border border-white/[0.08] bg-[#161618]/95 shadow-[0_8px_40px_rgba(0,0,0,0.35)]">
      <div className="border-b border-white/[0.06] px-4 py-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span
                className={[
                  "inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/[0.04] ring-1 ring-white/[0.06]",
                  engineAccent,
                ].join(" ")}
              >
                <Database className="h-4 w-4" />
              </span>
              <div className="min-w-0">
                <h3 className="truncate text-[15px] font-semibold text-white">{project.name}</h3>
                <p className="text-[11px] text-neutral-500">
                  {engineLabel} · isolated · <span className="font-mono">{project.resourceName}</span>
                </p>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-neutral-400 hover:bg-white/[0.06] hover:text-white"
          >
            Close
          </button>
        </div>

        <div className="mt-4 flex gap-1 rounded-xl bg-white/[0.03] p-1">
          {(
            [
              "variables",
              "data",
              ...(project.engine === "postgresql" ? (["migrate"] as const) : []),
              "access",
              "settings",
            ] as PanelTab[]
          ).map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => setTab(item)}
              className={[
                "flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold capitalize transition-colors",
                tab === item
                  ? "bg-white/[0.08] text-white"
                  : "text-neutral-500 hover:text-neutral-300",
              ].join(" ")}
            >
              {item}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {error ? (
          <p className="mb-3 rounded-xl border border-[#ff453a]/20 bg-[#ff453a]/10 px-3 py-2 text-[11px] text-[#ff6961]">
            {error}
          </p>
        ) : null}

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading project…
          </div>
        ) : null}

        {!loading && tab === "variables" && detail ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-neutral-500">
                Connection variables for your app — each project is fully isolated.
              </p>
              <button
                type="button"
                onClick={() => void handleCopyAll()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/[0.08] px-2 py-1 text-[10px] font-medium text-neutral-300 hover:bg-white/[0.04]"
              >
                {copiedKey === "__all__" ? (
                  <Check className="h-3 w-3 text-emerald-400" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                Copy .env
              </button>
            </div>
            {detail.variables.map((variable) => (
              <VariableRow
                key={variable.key}
                variable={variable}
                revealed={revealedSecrets.has(variable.key)}
                onToggle={() =>
                  setRevealedSecrets((current) => {
                    const next = new Set(current);
                    if (next.has(variable.key)) next.delete(variable.key);
                    else next.add(variable.key);
                    return next;
                  })
                }
                onCopy={() => void handleCopy(variable.key, variable.value)}
                copiedKey={copiedKey}
              />
            ))}
          </div>
        ) : null}

        {!loading && tab === "data" ? (
          <div>
            {dataLoading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-[12px] text-neutral-400">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading data…
              </div>
            ) : project.engine === "postgresql" && pgDetail ? (
              <div className="space-y-3">
                <p className="text-[11px] text-neutral-500">
                  {formatBytes(pgDetail.sizeBytes)} · {pgDetail.tables.length} tables
                </p>
                {!selectedTable ? (
                  <div className="space-y-1">
                    {pgDetail.tables.map((table) => (
                      <button
                        key={table.name}
                        type="button"
                        onClick={() => void openTable(table.name)}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.04]"
                      >
                        <Table2 className="h-3.5 w-3.5 text-neutral-500" />
                        <span className="font-mono">{table.name}</span>
                        <span className="ml-auto text-[10px] text-neutral-500">
                          ~{table.rowEstimate.toLocaleString()} rows
                        </span>
                      </button>
                    ))}
                  </div>
                ) : tablePreview ? (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedTable(null);
                        setTablePreview(null);
                      }}
                      className="mb-3 text-[11px] font-medium text-violet-300 hover:text-violet-200"
                    >
                      ← Back to tables
                    </button>
                    <div className="overflow-x-auto rounded-xl border border-white/[0.06]">
                      <table className="min-w-full text-left text-[10px]">
                        <thead className="bg-white/[0.03] text-neutral-400">
                          <tr>
                            {tablePreview.columns.map((col) => (
                              <th key={col} className="px-2 py-2 font-medium">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {tablePreview.rows.map((row, rowIndex) => (
                            <tr key={rowIndex} className="border-t border-white/[0.04]">
                              {row.map((cell, cellIndex) => (
                                <td key={cellIndex} className="max-w-[140px] truncate px-2 py-1.5">
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : redisDetail ? (
              <div className="space-y-3">
                <p className="text-[11px] text-neutral-500">
                  DB {project.redisDbIndex} · {redisDetail.keyCount.toLocaleString()} keys
                  {project.redisKeyPrefix ? (
                    <>
                      {" "}
                      · prefix <span className="font-mono">{project.redisKeyPrefix}</span>
                    </>
                  ) : null}
                </p>
                <div className="rounded-xl border border-white/[0.06] bg-[#141416]/80 px-3 py-3">
                  <p className="text-[10px] uppercase tracking-wider text-neutral-500">
                    Sample keys
                  </p>
                  <ul className="mt-2 space-y-1">
                    {redisDetail.sampleKeys.length === 0 ? (
                      <li className="text-[11px] text-neutral-500">No keys yet</li>
                    ) : (
                      redisDetail.sampleKeys.map((key) => (
                        <li key={key} className="truncate font-mono text-[11px] text-neutral-300">
                          {key}
                        </li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {!loading && tab === "migrate" && project.engine === "postgresql" ? (
          <PostgresMigrationSection key={project.id} project={project} />
        ) : null}

        {!loading && tab === "access" ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-white/[0.06] bg-[#141416]/80 px-4 py-3">
              <div className="flex items-start gap-2.5">
                <Wifi className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
                <div>
                  <p className="text-[12px] font-semibold text-white">Enable Remote Access</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">
                    Configures <span className="text-neutral-200">PostgreSQL</span> to listen on all
                    interfaces (<code className="font-mono text-sky-300">listen_addresses = '*'</code>
                    ) and updates <code className="font-mono text-sky-300">pg_hba.conf</code> to allow
                    password-authenticated connections from any IP.
                  </p>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-neutral-400">
                    Configures <span className="text-neutral-200">Redis</span> to bind to all
                    interfaces (<code className="font-mono text-red-300">bind 0.0.0.0</code>) and
                    disables protected-mode. Redis is restarted.
                  </p>
                  <p className="mt-2 text-[10px] text-amber-400">
                    After enabling, open ports <strong>5432</strong> (PostgreSQL) and{" "}
                    <strong>6379</strong> (Redis) in your server firewall.
                  </p>
                </div>
              </div>
            </div>

            {project.host && (
              <div className="rounded-xl border border-white/[0.06] bg-[#141416]/80 px-3 py-3">
                <p className="text-[10px] uppercase tracking-wider text-neutral-500">
                  External connection host
                </p>
                <p className="mt-1 font-mono text-[12px] text-neutral-200">{project.host}</p>
                <p className="mt-0.5 text-[10px] text-neutral-500">
                  Use this IP from your Windows PC. PostgreSQL port: {project.engine === "postgresql" ? project.port : 5432},
                  Redis port: {project.engine === "redis" ? project.port : 6379}.
                </p>
              </div>
            )}

            {accessResult ? (
              <div className="space-y-2">
                <div
                  className={[
                    "rounded-xl border px-3 py-3",
                    accessResult.postgresqlConfigured
                      ? "border-emerald-500/20 bg-emerald-500/10"
                      : "border-red-500/20 bg-red-500/10",
                  ].join(" ")}
                >
                  <p
                    className={[
                      "text-[11px] font-semibold",
                      accessResult.postgresqlConfigured ? "text-emerald-300" : "text-red-400",
                    ].join(" ")}
                  >
                    PostgreSQL {accessResult.postgresqlConfigured ? "✓" : "✗"}
                  </p>
                  <p className="mt-0.5 text-[10px] leading-relaxed text-neutral-300">
                    {accessResult.postgresqlMessage}
                  </p>
                </div>
                <div
                  className={[
                    "rounded-xl border px-3 py-3",
                    accessResult.redisConfigured
                      ? "border-emerald-500/20 bg-emerald-500/10"
                      : "border-red-500/20 bg-red-500/10",
                  ].join(" ")}
                >
                  <p
                    className={[
                      "text-[11px] font-semibold",
                      accessResult.redisConfigured ? "text-emerald-300" : "text-red-400",
                    ].join(" ")}
                  >
                    Redis {accessResult.redisConfigured ? "✓" : "✗"}
                  </p>
                  <p className="mt-0.5 text-[10px] leading-relaxed text-neutral-300">
                    {accessResult.redisMessage}
                  </p>
                </div>
                {(accessResult.postgresqlConfigured || accessResult.redisConfigured) && (
                  <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-2">
                    <p className="text-[10px] font-semibold text-amber-300">Firewall reminder</p>
                    <p className="mt-0.5 text-[10px] text-amber-200/80">
                      Open ports <strong>5432</strong> (PostgreSQL) and <strong>6379</strong>{" "}
                      (Redis) in your server firewall/security group if not already open.
                    </p>
                    <p className="mt-1 text-[10px] font-mono text-amber-200/60">
                      sudo ufw allow 5432/tcp && sudo ufw allow 6379/tcp
                    </p>
                  </div>
                )}
              </div>
            ) : null}

            {accessError ? (
              <p className="rounded-xl border border-[#ff453a]/20 bg-[#ff453a]/10 px-3 py-2 text-[11px] text-[#ff6961]">
                {accessError}
              </p>
            ) : null}

            <label className="block">
              <span className="text-[11px] font-medium text-neutral-400">
                Sudo password (required for config file changes)
              </span>
              <input
                type="password"
                value={accessSudo}
                onChange={(event) => setAccessSudo(event.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0d0d0f] px-3 py-2 text-[12px] text-white outline-none focus:border-white/20"
                placeholder="Required for this operation"
              />
            </label>

            <button
              type="button"
              disabled={configuringAccess || !accessSudo}
              onClick={() => void handleConfigureAccess()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
            >
              {configuringAccess ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
              {configuringAccess ? "Configuring…" : "Enable remote access"}
            </button>
          </div>
        ) : null}

        {!loading && tab === "settings" ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-500/20 bg-amber-500/10 px-3 py-3">
              <div className="flex gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <div>
                  <p className="text-[12px] font-semibold text-amber-200">Destructive action</p>
                  <p className="mt-1 text-[11px] leading-relaxed text-amber-100/80">
                    Deletes only this Mesh-managed project ({project.resourceName}). Other databases
                    on your server are never touched.
                  </p>
                </div>
              </div>
            </div>

            <label className="block">
              <span className="text-[11px] font-medium text-neutral-400">
                Type <span className="font-semibold text-white">{project.name}</span> to confirm
              </span>
              <input
                value={confirmName}
                onChange={(event) => setConfirmName(event.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0d0d0f] px-3 py-2 text-[12px] text-white outline-none focus:border-white/20"
                placeholder={project.name}
              />
            </label>

            <label className="block">
              <span className="text-[11px] font-medium text-neutral-400">
                Sudo password (if required)
              </span>
              <input
                type="password"
                value={sudoPassword}
                onChange={(event) => setSudoPassword(event.target.value)}
                className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0d0d0f] px-3 py-2 text-[12px] text-white outline-none focus:border-white/20"
                placeholder="Optional"
              />
            </label>

            <button
              type="button"
              disabled={deleting || confirmName.trim() !== project.name}
              onClick={() => void handleDelete()}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-[#ff453a]/30 bg-[#ff453a]/10 px-4 py-2.5 text-[12px] font-semibold text-[#ff6961] hover:bg-[#ff453a]/15 disabled:opacity-40"
            >
              {deleting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              Delete project permanently
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
