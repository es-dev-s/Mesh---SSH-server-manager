import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Loader2,
  ShieldCheck,
} from "lucide-react";
import { useState } from "react";
import { LogTerminal } from "../../components/ui/LogTerminal";
import type { BackupOperationResult, BackupStep } from "../../types/backup";
import type { DbProjectSummary } from "../../types/database";
import { migratePostgresqlFromUrlRequest } from "./useDatabaseProjects";

const fieldClassName =
  "mt-1.5 w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 text-[13px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18]";
const labelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

function stepsToLines(steps: BackupStep[]): string[] {
  return steps.map((step) => {
    const detail = step.detail ? ` — ${step.detail}` : "";
    return `[${step.status}] ${step.label}${detail}`;
  });
}

export function PostgresMigrationSection({ project }: { project: DbProjectSummary }) {
  const [sourceUrl, setSourceUrl] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [sudoPassword, setSudoPassword] = useState("");
  const [migrating, setMigrating] = useState(false);
  const [result, setResult] = useState<BackupOperationResult | null>(null);

  async function handleMigrate() {
    setMigrating(true);
    setResult(null);
    try {
      const next = await migratePostgresqlFromUrlRequest({
        dbProjectId: project.id,
        sourceUrl: sourceUrl.trim(),
        confirmProjectName: confirmName.trim(),
        allowTargetOverwrite: allowOverwrite,
        sudoPassword: sudoPassword.trim() || undefined,
      });
      setResult(next);
    } catch (err) {
      setResult({
        success: false,
        message: err instanceof Error ? err.message : String(err),
        steps: [],
      });
    } finally {
      setMigrating(false);
    }
  }

  const canMigrate =
    sourceUrl.trim().length > 0 &&
    confirmName.trim() === project.name &&
    !migrating;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-500/15 bg-sky-500/5 px-4 py-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-sky-400" />
          <div>
            <p className="text-[12px] font-semibold text-white">Clone from external PostgreSQL</p>
            <p className="mt-1 text-[11px] leading-relaxed text-neutral-400">
              This project database{" "}
              <span className="font-mono text-neutral-200">{project.resourceName}</span> will become
              an exact clone of the source URL. The source database is read-only during migration —
              nothing is modified remotely.
            </p>
          </div>
        </div>
      </div>

      <label className="block">
        <span className={labelClassName}>Source PostgreSQL URL</span>
        <input
          className={fieldClassName}
          value={sourceUrl}
          onChange={(event) => setSourceUrl(event.target.value)}
          placeholder="postgresql://user:password@host:5432/database"
          spellCheck={false}
        />
        <p className="mt-1.5 text-[10px] text-neutral-500">
          Must be reachable from your SSH server. Special characters in passwords must be URL-encoded.
        </p>
      </label>

      <label className="block">
        <span className={labelClassName}>
          Type <span className="text-white">{project.name}</span> to confirm
        </span>
        <input
          className={fieldClassName}
          value={confirmName}
          onChange={(event) => setConfirmName(event.target.value)}
          placeholder={project.name}
        />
      </label>

      <label className="flex items-start gap-3 rounded-xl border border-amber-500/15 bg-amber-500/5 px-4 py-3">
        <input
          type="checkbox"
          className="mt-1"
          checked={allowOverwrite}
          onChange={(event) => setAllowOverwrite(event.target.checked)}
        />
        <div>
          <p className="text-[12px] font-medium text-amber-100">Replace existing project data</p>
          <p className="mt-1 text-[11px] text-amber-100/70">
            Enable only if this project database already has tables or rows. New empty databases do
            not need this.
          </p>
        </div>
      </label>

      <label className="block">
        <span className={labelClassName}>Sudo password (if required)</span>
        <input
          type="password"
          className={fieldClassName}
          value={sudoPassword}
          onChange={(event) => setSudoPassword(event.target.value)}
          placeholder="For local pg_restore on your server"
        />
      </label>

      <button
        type="button"
        disabled={!canMigrate}
        onClick={() => void handleMigrate()}
        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
      >
        {migrating ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <ArrowRightLeft className="h-4 w-4" />
        )}
        {migrating ? "Migrating…" : "Migrate into this project"}
      </button>

      {result ? (
        <div className="space-y-3">
          <div
            className={[
              "rounded-xl border px-4 py-3 text-[13px]",
              result.success
                ? "border-emerald-500/20 bg-emerald-500/5 text-emerald-200"
                : "border-red-500/20 bg-red-500/5 text-red-200",
            ].join(" ")}
          >
            <div className="flex items-start gap-2">
              {result.success ? (
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              )}
              <p>{result.message}</p>
            </div>
          </div>

          {result.verification ? (
            <div className="rounded-xl border border-white/[0.06] bg-[#141416]/80 px-4 py-3 text-[12px] text-neutral-300">
              <p className="font-semibold text-neutral-200">Verification</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-neutral-500">Source</p>
                  <p>
                    {result.verification.source.tableCount} tables ·{" "}
                    {result.verification.source.totalRows.toLocaleString()} rows
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-neutral-500">Before</p>
                  <p>
                    {result.verification.targetBefore.tableCount} tables ·{" "}
                    {result.verification.targetBefore.totalRows.toLocaleString()} rows
                  </p>
                </div>
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-neutral-500">After</p>
                  <p>
                    {result.verification.targetAfter.tableCount} tables ·{" "}
                    {result.verification.targetAfter.totalRows.toLocaleString()} rows
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {result.steps.length > 0 ? (
            <LogTerminal
              lines={stepsToLines(result.steps)}
              title="Migration log"
              subtitle={result.success ? "Verified clone" : "Failed"}
              active={migrating}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
