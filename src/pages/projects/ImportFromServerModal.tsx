import { Database, Loader2, Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Modal } from "../../components/ui/Modal";
import type { DeploymentEntry } from "../../types/deploy";
import type { DiscoverMeshDbResourcesResult, MeshDbResourceCandidate } from "../../types/database";
import {
  discoverMeshDbResourcesRequest,
  importDbProjectRequest,
} from "../database/useDatabaseProjects";

type Props = {
  open: boolean;
  onClose: () => void;
  workspaceProjectId: string;
  deployments: DeploymentEntry[];
  /** Server slugs already on any canvas in this Mesh app. */
  knownDeploySlugs: Set<string>;
  onImportDeployments: (entries: DeploymentEntry[]) => void;
  onImportDbIds: (ids: string[]) => void;
};

function isPm2Interesting(entry: DeploymentEntry) {
  const status = (entry.pm2Status ?? "").toLowerCase();
  return status === "online" || status === "launching" || status === "running" || !!entry.deployDir;
}

export function ImportFromServerModal({
  open,
  onClose,
  workspaceProjectId,
  deployments,
  knownDeploySlugs,
  onImportDeployments,
  onImportDbIds,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [discovery, setDiscovery] = useState<DiscoverMeshDbResourcesResult | null>(null);
  const [sudoPassword, setSudoPassword] = useState("");

  const [selectedDeploys, setSelectedDeploys] = useState<Set<string>>(new Set());
  const [selectedDbResources, setSelectedDbResources] = useState<Set<string>>(new Set());

  // Only server items not already on a canvas / stored in this Mesh app.
  const availableDeploys = useMemo(
    () =>
      deployments.filter(
        (entry) => isPm2Interesting(entry) && !knownDeploySlugs.has(entry.appName),
      ),
    [deployments, knownDeploySlugs],
  );

  const availableServerDbs = useMemo(() => {
    const rows: MeshDbResourceCandidate[] = [
      ...(discovery?.postgresql ?? []),
      ...(discovery?.redis ?? []),
    ];
    return rows.filter((row) => !row.alreadyLinked && !row.localProjectId);
  }, [discovery]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setMessage(null);
    setSelectedDeploys(new Set());
    setSelectedDbResources(new Set());
    setSudoPassword("");
    void (async () => {
      try {
        const next = await discoverMeshDbResourcesRequest();
        if (!cancelled) setDiscovery(next);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setDiscovery(null);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  function toggleSet(setter: (value: Set<string>) => void, current: Set<string>, key: string) {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setter(next);
  }

  async function handleImport() {
    setImporting(true);
    setError(null);
    setMessage(null);
    try {
      const deployEntries = availableDeploys.filter((entry) => selectedDeploys.has(entry.appName));
      if (deployEntries.length > 0) {
        onImportDeployments(deployEntries);
      }

      const importedDbIds: string[] = [];
      let index = 0;
      for (const key of selectedDbResources) {
        const candidate = availableServerDbs.find(
          (row) => `${row.engine}:${row.resourceName}` === key,
        );
        if (!candidate) continue;
        const detail = await importDbProjectRequest({
          workspaceProjectId,
          engine: candidate.engine,
          resourceName: candidate.resourceName,
          displayName: candidate.displayName,
          canvasX: 80 + (index % 3) * 240,
          canvasY: 220 + Math.floor(index / 3) * 130,
          sudoPassword: sudoPassword.trim() || undefined,
        });
        importedDbIds.push(detail.project.id);
        index += 1;
      }

      if (importedDbIds.length > 0) {
        onImportDbIds(importedDbIds);
      }

      const total = deployEntries.length + importedDbIds.length;
      if (total === 0) {
        setError("Select at least one deployment or database to import.");
        return;
      }
      setMessage(`Imported ${total} item(s) onto this project canvas.`);
      window.setTimeout(() => onClose(), 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }

  const selectedCount = selectedDeploys.size + selectedDbResources.size;
  const nothingToImport = !loading && availableDeploys.length === 0 && availableServerDbs.length === 0;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Import from server"
      description="Only shows Mesh deployments and databases that are on this server but not already in this app or on the canvas."
      widthClassName="max-w-2xl"
    >
      <div className="space-y-4">
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-[12px] text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Scanning server…
          </div>
        ) : nothingToImport ? (
          <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-4 text-[12px] text-neutral-500">
            Everything found on this server is already in this Mesh app. Nothing new to import.
          </p>
        ) : (
          <>
            <section className="space-y-2">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                <Server className="h-3.5 w-3.5" />
                Deployments / PM2
              </div>
              {availableDeploys.length === 0 ? (
                <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[12px] text-neutral-500">
                  No new deployments to import.
                </p>
              ) : (
                <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-white/[0.06] p-2">
                  {availableDeploys.map((entry) => {
                    const checked = selectedDeploys.has(entry.appName);
                    return (
                      <li key={entry.appName}>
                        <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.03]">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              toggleSet(setSelectedDeploys, selectedDeploys, entry.appName)
                            }
                            className="mt-1"
                          />
                          <span className="min-w-0">
                            <span className="block text-[12px] font-medium text-white">
                              {entry.appName}
                            </span>
                            <span className="block truncate text-[11px] text-neutral-500">
                              {entry.pm2Name}
                              {entry.pm2Status ? ` · ${entry.pm2Status}` : ""}
                              {entry.deployDir ? ` · ${entry.deployDir}` : ""}
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="space-y-2">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">
                <Database className="h-3.5 w-3.5" />
                PostgreSQL & Redis
              </div>
              {availableServerDbs.length === 0 ? (
                <p className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[12px] text-neutral-500">
                  No new Mesh databases to import.
                </p>
              ) : (
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-white/[0.06] p-2">
                  {availableServerDbs.map((row) => {
                    const key = `${row.engine}:${row.resourceName}`;
                    const checked = selectedDbResources.has(key);
                    return (
                      <li key={key}>
                        <label className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 hover:bg-white/[0.03]">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              toggleSet(setSelectedDbResources, selectedDbResources, key)
                            }
                            className="mt-1"
                          />
                          <span className="min-w-0">
                            <span className="block text-[12px] font-medium text-white">
                              {row.displayName}
                              <span className="ml-2 text-[10px] font-normal uppercase text-neutral-500">
                                {row.engine}
                              </span>
                            </span>
                            <span className="block truncate font-mono text-[11px] text-neutral-500">
                              {row.resourceName} · will reset password on import
                            </span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
              {selectedDbResources.size > 0 ? (
                <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2">
                  <p className="text-[11px] text-amber-100/90">
                    Importing regenerates the database password on the server and saves it in this
                    Mesh app.
                  </p>
                  <label className="mt-2 block text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                    Sudo password (if required)
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={sudoPassword}
                    onChange={(event) => setSudoPassword(event.target.value)}
                    className="mt-1 w-full rounded-lg border border-white/[0.08] bg-[#0c0c0d] px-3 py-2 text-[12px] text-white outline-none"
                    placeholder="••••••••"
                  />
                </div>
              ) : null}
            </section>
          </>
        )}

        {error ? (
          <p className="rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-[12px] text-red-300">
            {error}
          </p>
        ) : null}
        {message ? (
          <p className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-2 text-[12px] text-emerald-300">
            {message}
          </p>
        ) : null}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/[0.08] px-3 py-2 text-[12px] text-neutral-300 hover:bg-white/[0.04]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={loading || importing || selectedCount === 0 || nothingToImport}
            onClick={() => void handleImport()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-2 text-[12px] font-semibold text-black hover:bg-neutral-200 disabled:opacity-40"
          >
            {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
            Import selected ({selectedCount})
          </button>
        </div>
      </div>
    </Modal>
  );
}
