import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  CheckCircle2,
  ChevronRight,
  File,
  Folder,
  FolderOpen,
  HardDriveUpload,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PageHeader } from "../../components/ui/PageHeader";
import {
  ModulePrimaryButton,
  ModuleSecondaryButton,
  PageModule,
} from "../../components/ui/PageModule";
import { useSshStore } from "../../hooks/useSshMonitor";
import type { TransferResult } from "../../types/import";
import {
  formatTransferBytes,
  formatTransferSpeed,
} from "../../types/import";
import type { RemoteEntry } from "../../types/ssh";
import { getPageMeta } from "../page-config";
import {
  downloadFromServerRequest,
  uploadToServerRequest,
  useImportTransferProgress,
} from "./useImportTransfer";

const fieldClassName =
  "w-full rounded-xl border border-white/[0.06] bg-[#0c0c0d]/80 px-3.5 py-2.5 font-mono text-[12px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.18]";
const labelClassName =
  "text-[11px] font-semibold uppercase tracking-[0.08em] text-neutral-500";

type PathCrumb = { label: string; path: string };

function buildCrumbs(path: string): PathCrumb[] {
  const parts = path.split("/").filter(Boolean);
  const list: PathCrumb[] = [{ label: "/", path: "/" }];
  let built = "";
  for (const part of parts) {
    built += `/${part}`;
    list.push({ label: part, path: built });
  }
  return list;
}

function joinRemotePath(base: string, name: string) {
  const trimmed = base.replace(/\/+$/, "");
  if (trimmed === "") return `/${name}`;
  return `${trimmed}/${name}`;
}

function TransferProgressBar({
  active,
}: {
  active: boolean;
}) {
  const { progress } = useImportTransferProgress(active);
  const lastSample = useRef<{ at: number; bytes: number } | null>(null);
  const [speed, setSpeed] = useState(0);

  useEffect(() => {
    if (!progress || progress.phase === "complete") {
      lastSample.current = null;
      return;
    }
    const now = Date.now();
    if (lastSample.current) {
      const elapsed = (now - lastSample.current.at) / 1000;
      if (elapsed > 0.2) {
        const delta = progress.bytesTransferred - lastSample.current.bytes;
        setSpeed(Math.max(0, delta / elapsed));
        lastSample.current = { at: now, bytes: progress.bytesTransferred };
      }
    } else {
      lastSample.current = { at: now, bytes: progress.bytesTransferred };
    }
  }, [progress]);

  if (!progress) return null;

  return (
    <div className="rounded-xl border border-white/[0.08] bg-[#0c0c0d]/60 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <span className="font-medium capitalize text-neutral-200">
          {progress.direction} · {progress.phase}
        </span>
        <span className="text-neutral-500">
          {progress.bytesTotal > 0
            ? `${formatTransferBytes(progress.bytesTransferred)} / ${formatTransferBytes(progress.bytesTotal)}`
            : progress.message}
          {speed > 0 ? ` · ${formatTransferSpeed(speed)}` : ""}
        </span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
        <div
          className="h-full rounded-full bg-violet-500 transition-all duration-300"
          style={{ width: `${Math.min(100, progress.percent)}%` }}
        />
      </div>
      <p className="mt-2 truncate font-mono text-[11px] text-neutral-500">{progress.currentItem}</p>
    </div>
  );
}

export function ImportPage() {
  const meta = getPageMeta("import");
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";

  const [remotePath, setRemotePath] = useState("");
  const [entries, setEntries] = useState<RemoteEntry[]>([]);
  const [loadingRemote, setLoadingRemote] = useState(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const [selectedRemote, setSelectedRemote] = useState<Set<string>>(new Set());
  const [localUploadPaths, setLocalUploadPaths] = useState<string[]>([]);
  const [localDownloadDir, setLocalDownloadDir] = useState("");

  const [transferring, setTransferring] = useState(false);
  const [result, setResult] = useState<TransferResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const crumbs = useMemo(() => buildCrumbs(remotePath || "/"), [remotePath]);

  const loadRemoteDirectory = useCallback(async (path: string) => {
    setLoadingRemote(true);
    setRemoteError(null);
    try {
      const next = await invoke<RemoteEntry[]>("list_remote_directory", { path });
      setEntries(next);
      setRemotePath(path);
      setSelectedRemote(new Set());
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err));
      setEntries([]);
    } finally {
      setLoadingRemote(false);
    }
  }, []);

  const initRemotePath = useCallback(async () => {
    try {
      const home = await invoke<string>("get_remote_home");
      const importDir = joinRemotePath(home, "mesh-imports");
      await invoke("create_remote_directory", { path: importDir });
      await loadRemoteDirectory(importDir);
    } catch (err) {
      setRemoteError(err instanceof Error ? err.message : String(err));
    }
  }, [loadRemoteDirectory]);

  useEffect(() => {
    if (!isConnected) {
      setRemotePath("");
      setEntries([]);
      setSelectedRemote(new Set());
      return;
    }
    void initRemotePath();
  }, [isConnected, snapshot.sessionId, initRemotePath]);

  async function handleAddLocalFiles() {
    const picked = await open({ multiple: true, directory: false });
    if (!picked) return;
    const paths = Array.isArray(picked) ? picked : [picked];
    setLocalUploadPaths((prev) => [...new Set([...prev, ...paths])]);
  }

  async function handleAddLocalFolder() {
    const picked = await open({ multiple: false, directory: true });
    if (!picked || Array.isArray(picked)) return;
    setLocalUploadPaths((prev) => [...new Set([...prev, picked])]);
  }

  async function handlePickDownloadDir() {
    const picked = await open({ multiple: false, directory: true });
    if (!picked || Array.isArray(picked)) return;
    setLocalDownloadDir(picked);
  }

  function toggleRemote(name: string) {
    setSelectedRemote((prev) => {
      const next = new Set(prev);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  async function handleUpload() {
    if (!remotePath || localUploadPaths.length === 0) return;
    setTransferring(true);
    setError(null);
    setResult(null);
    try {
      const next = await uploadToServerRequest({
        localPaths: localUploadPaths,
        remoteDirectory: remotePath,
      });
      setResult(next);
      setLocalUploadPaths([]);
      await loadRemoteDirectory(remotePath);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTransferring(false);
    }
  }

  async function handleDownload() {
    if (!localDownloadDir || selectedRemote.size === 0) return;
    const remotePaths = [...selectedRemote].map((name) => joinRemotePath(remotePath, name));
    setTransferring(true);
    setError(null);
    setResult(null);
    try {
      const next = await downloadFromServerRequest({
        remotePaths,
        localDirectory: localDownloadDir,
      });
      setResult(next);
      setSelectedRemote(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTransferring(false);
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="shrink-0 border-b border-white/[0.05] px-6 py-5">
        <PageHeader
          title={meta.title}
          subtitle={meta.description}
          actions={
            <ModuleSecondaryButton
              onClick={() => remotePath && void loadRemoteDirectory(remotePath)}
              disabled={!isConnected || loadingRemote || !remotePath}
            >
              {loadingRemote ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Refresh
            </ModuleSecondaryButton>
          }
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto flex max-w-6xl flex-col gap-5">
          {!isConnected ? (
            <div className="rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.015] px-6 py-12 text-center">
              <HardDriveUpload className="mx-auto mb-3 h-9 w-9 text-neutral-700" />
              <p className="text-[14px] font-semibold text-neutral-300">Connect to your server</p>
              <p className="mt-1 text-[13px] text-neutral-500">
                Set an active SSH profile in Settings to upload and download files.
              </p>
            </div>
          ) : null}

          {isConnected ? (
            <>
              <PageModule
                title="Server destination"
                subtitle="Files you upload land in this folder on the connected Linux server."
              >
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-1 rounded-xl border border-white/[0.06] bg-[#0c0c0d] px-3 py-2">
                    {crumbs.map((crumb, index) => (
                      <div key={crumb.path} className="flex items-center gap-1">
                        {index > 0 ? (
                          <ChevronRight className="h-3 w-3 text-neutral-600" />
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void loadRemoteDirectory(crumb.path)}
                          className={[
                            "rounded-md px-2 py-1 text-[12px] font-medium transition-colors",
                            crumb.path === remotePath
                              ? "bg-white/[0.08] text-white"
                              : "text-neutral-400 hover:text-white",
                          ].join(" ")}
                        >
                          {crumb.label}
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <code className="min-w-0 flex-1 truncate rounded-xl border border-violet-500/20 bg-violet-500/5 px-3 py-2.5 font-mono text-[12px] text-violet-100">
                      {remotePath || "…"}
                    </code>
                    <ModuleSecondaryButton
                      onClick={() =>
                        remotePath && void invoke("create_remote_directory", { path: remotePath })
                      }
                    >
                      Ensure folder
                    </ModuleSecondaryButton>
                  </div>
                </div>
              </PageModule>

              {transferring ? <TransferProgressBar active={transferring} /> : null}

              {error ? (
                <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/5 px-4 py-3 text-[13px] text-red-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  {error}
                </div>
              ) : null}

              {result ? (
                <div className="flex items-start gap-2 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 text-[13px] text-emerald-200">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  {result.message}
                </div>
              ) : null}

              <div className="grid gap-5 lg:grid-cols-2">
                <PageModule
                  title="Upload to server"
                  subtitle="Add files or folders from your device. Folders are compressed for a fast single transfer."
                  action={
                    <ModulePrimaryButton
                      disabled={transferring || localUploadPaths.length === 0 || !remotePath}
                      onClick={() => void handleUpload()}
                    >
                      {transferring ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowUpFromLine className="h-3.5 w-3.5" />
                      )}
                      Upload
                    </ModulePrimaryButton>
                  }
                >
                  <div className="flex flex-wrap gap-2">
                    <ModuleSecondaryButton onClick={() => void handleAddLocalFiles()}>
                      <Plus className="h-3.5 w-3.5" />
                      Add files
                    </ModuleSecondaryButton>
                    <ModuleSecondaryButton onClick={() => void handleAddLocalFolder()}>
                      <FolderOpen className="h-3.5 w-3.5" />
                      Add folder
                    </ModuleSecondaryButton>
                  </div>
                  {localUploadPaths.length === 0 ? (
                    <p className="mt-4 text-[12px] text-neutral-500">
                      Nothing queued — add local paths to upload into{" "}
                      <span className="font-mono text-neutral-400">{remotePath}</span>
                    </p>
                  ) : (
                    <ul className="mt-4 max-h-48 space-y-1 overflow-y-auto rounded-xl border border-white/[0.06] p-2">
                      {localUploadPaths.map((path) => (
                        <li
                          key={path}
                          className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-white/[0.03]"
                        >
                          <File className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
                          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-neutral-300">
                            {path}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setLocalUploadPaths((prev) => prev.filter((item) => item !== path))
                            }
                            className="rounded p-1 text-neutral-600 hover:text-red-400"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </PageModule>

                <PageModule
                  title="Download to device"
                  subtitle="Select items in the browser below, choose a local folder, then download."
                  action={
                    <ModulePrimaryButton
                      disabled={
                        transferring || selectedRemote.size === 0 || !localDownloadDir
                      }
                      onClick={() => void handleDownload()}
                    >
                      {transferring ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowDownToLine className="h-3.5 w-3.5" />
                      )}
                      Download
                    </ModulePrimaryButton>
                  }
                >
                  <label className={labelClassName}>Local save folder</label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      readOnly
                      value={localDownloadDir}
                      placeholder="Choose a folder on your device…"
                      className={fieldClassName}
                    />
                    <ModuleSecondaryButton onClick={() => void handlePickDownloadDir()}>
                      Browse
                    </ModuleSecondaryButton>
                  </div>
                  <p className="mt-3 text-[12px] text-neutral-500">
                    {selectedRemote.size} item(s) selected from server
                  </p>
                </PageModule>
              </div>

              <PageModule
                title="Server files"
                subtitle="Browse, open folders, and select files or directories to download."
              >
                {remoteError ? (
                  <p className="mb-3 text-[12px] text-red-300">{remoteError}</p>
                ) : null}
                <div className="max-h-[360px] overflow-y-auto rounded-xl border border-white/[0.06] bg-[#0c0c0d]/50">
                  {loadingRemote ? (
                    <div className="flex items-center justify-center gap-2 py-12 text-[13px] text-neutral-500">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading…
                    </div>
                  ) : entries.length === 0 ? (
                    <p className="px-4 py-12 text-center text-[13px] text-neutral-500">
                      Empty folder — upload files to get started.
                    </p>
                  ) : (
                    <ul className="divide-y divide-white/[0.04]">
                      {entries.map((entry) => {
                        const isFolder = entry.entryType === "folder";
                        const selected = selectedRemote.has(entry.name);
                        return (
                          <li key={entry.name}>
                            <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-white/[0.03]">
                              <input
                                type="checkbox"
                                checked={selected}
                                onChange={() => toggleRemote(entry.name)}
                                className="h-3.5 w-3.5 accent-violet-500"
                              />
                              <button
                                type="button"
                                disabled={!isFolder}
                                onClick={() =>
                                  isFolder &&
                                  void loadRemoteDirectory(joinRemotePath(remotePath, entry.name))
                                }
                                className={[
                                  "flex min-w-0 flex-1 items-center gap-2 text-left",
                                  isFolder ? "cursor-pointer" : "cursor-default",
                                ].join(" ")}
                              >
                                {isFolder ? (
                                  <Folder className="h-4 w-4 shrink-0 text-sky-300" />
                                ) : (
                                  <File className="h-4 w-4 shrink-0 text-neutral-400" />
                                )}
                                <span className="truncate text-[13px] text-neutral-200">
                                  {entry.name}
                                </span>
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
                {selectedRemote.size > 0 ? (
                  <button
                    type="button"
                    onClick={() => setSelectedRemote(new Set())}
                    className="mt-3 inline-flex items-center gap-1.5 text-[11px] text-neutral-500 hover:text-neutral-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Clear selection
                  </button>
                ) : null}
              </PageModule>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
