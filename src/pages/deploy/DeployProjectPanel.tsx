import { openUrl } from "@tauri-apps/plugin-opener";
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  RotateCw,
  Rocket,
  Terminal,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildDeployConfigSnapshot,
  describeDeployConfigChanges,
  parseDeployConfigSnapshot,
} from "../../lib/deployConfig";
import { LogTerminal } from "../../components/ui/LogTerminal";
import { useNavigationStore } from "../../stores/useNavigationStore";
import { useServerTabsStore } from "../../stores/useServerTabsStore";
import type {
  DeployCanvasProject,
  DeployDraft,
  DeployPanelTab,
  DeployResult,
  DeploySelection,
  DeployStackDetection,
  DeployUploadProgress,
} from "../../types/deploy";
import {
  deployRuntimeStatus,
  deployRuntimeStatusDotClass,
  deployRuntimeStatusLabel,
  deploymentAccess,
  enrichDeploymentEntry,
  findBoundProxyForEntry,
  mergeDeployResultPort,
} from "../../types/deploy";
import { useProxyOverview } from "../proxy/useProxyOverview";
import { executableApplyCommands } from "../proxy/proxy-domain";
import { DeployAccessSection } from "./DeployAccessSection";
import { DeployDomainSection } from "./DeployDomainSection";
import { DeployEnvDatabasePanel } from "./DeployEnvDatabasePanel";
import { EnvVarEditor, parseEnvContent, serializeEnvRows, type EnvVarRow } from "./EnvVarEditor";
import {
  detectDeployStackRequest,
  pullDeployRequest,
  readDeployCommandsRequest,
  readDeployEnvRequest,
  removeDeploymentRequest,
  restartDeploymentRequest,
  runDeployFromLocalRequest,
  runDeployFromServerPathRequest,
  runDeployRequest,
  useDeployOverview,
} from "./useDeployOverview";
import { ServerTerminal } from "../server/ServerTerminal";

type PanelTab = DeployPanelTab;

function shellCdCommand(remotePath: string): string {
  const escaped = remotePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `cd "${escaped}" && pwd\n`;
}

function resolveDeployTerminalPath(
  entry: { appName: string; deployDir: string } | null,
  lastResult: DeployResult | null,
): string | null {
  if (entry?.deployDir?.trim()) return entry.deployDir.trim();
  if (lastResult?.success && lastResult.deployDir?.trim()) {
    return lastResult.deployDir.trim();
  }
  if (entry?.appName) return `~/mesh-deployments/${entry.appName}`;
  if (lastResult?.success && lastResult.appName) {
    return `~/mesh-deployments/${lastResult.appName}`;
  }
  return null;
}

const fieldClassName =
  "mt-1 w-full rounded-lg border border-white/[0.06] bg-[#0c0c0d]/80 px-3 py-2 text-[12px] text-white outline-none transition-colors placeholder:text-neutral-600 focus:border-white/[0.14]";
const labelClassName = "text-[10px] font-medium uppercase tracking-wide text-neutral-500";

function sourceLabel(sourceType: DeployDraft["sourceType"]) {
  switch (sourceType) {
    case "github":
      return "GitHub";
    case "local":
      return "Local folder";
    case "external":
      return "External codebase";
    case "server":
      return "Server folder";
  }
}

function deployButtonLabel(
  sourceType: DeployDraft["sourceType"],
  isDraft: boolean,
  pendingRedeploy: boolean,
) {
  if (!isDraft && pendingRedeploy) return "Apply & redeploy";
  if (!isDraft) return "Redeploy";
  if (sourceType === "local" || sourceType === "external") return "Upload & deploy";
  if (sourceType === "server") return "Deploy from server folder";
  return "Deploy to server";
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

function isValidGithubRepoUrl(url: string) {
  const trimmed = url.trim();
  return (
    trimmed.startsWith("https://github.com/") ||
    trimmed.startsWith("http://github.com/") ||
    trimmed.startsWith("git@github.com:")
  );
}

function displayNameFromGithubUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
  const segment = trimmed.split("/").filter(Boolean).pop() ?? "app";
  const slug = segment
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "app";
}

function applyDeployOutcome(
  result: DeployResult,
  setError: (value: string | null) => void,
  setMessage: (value: string | null) => void,
  setLastResult: (value: DeployResult) => void,
) {
  setLastResult(result);
  if (result.success) {
    setError(null);
    setMessage(result.message);
  } else {
    setMessage(null);
    setError(result.message);
  }
}

export function DeployProjectPanel({
  selection,
  selectionId,
  serverHost,
  workspaceProjectId = null,
  tab,
  onTabChange,
  logLines,
  deployActive,
  uploadProgress,
  onClose,
  onDraftChange,
  onDraftRemove,
  onDeployed,
  onDeleted,
  onDeployStart,
  onDeployFinish,
  onDeployComplete,
  resolveServerAppName,
  validateDisplayAppName,
}: {
  selection: DeploySelection;
  selectionId: string;
  serverHost: string | null;
  workspaceProjectId?: string | null;
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  logLines: string[];
  deployActive: boolean;
  uploadProgress: DeployUploadProgress | null;
  onClose: () => void;
  onDraftChange: (draft: DeployDraft) => void;
  onDraftRemove: (id: string) => void;
  onDeployed: (result: DeployResult) => void;
  onDeleted: (appName: string) => void;
  onDeployStart: () => void;
  onDeployFinish: () => void;
  onDeployComplete: (
    result: DeployResult,
    context?: { draftId: string; project: DeployCanvasProject },
  ) => void;
  resolveServerAppName?: (displayName: string) => string;
  validateDisplayAppName?: (
    displayName: string,
    context?: { draftId?: string; deployNodeId?: string },
  ) => string | null;
}) {
  const setPage = useNavigationStore((state) => state.setPage);
  const addTab = useServerTabsStore((state) => state.addTab);
  const { overview: deployOverview, refresh: refreshDeployOverview } = useDeployOverview();
  const { overview: proxyOverview, refresh: refreshProxy } = useProxyOverview();
  const hydratedSelectionId = useRef<string | null>(null);
  const draftIdRef = useRef<string | null>(null);
  const draftCanvasRef = useRef({ x: 0, y: 0 });
  const [submitting, setSubmitting] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [configHydrated, setConfigHydrated] = useState(false);
  const deployedBaselineRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<DeployResult | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const isDraft = selection.kind === "draft";
  const draft = isDraft ? selection.draft : null;
  const entry = !isDraft ? selection.entry : null;
  const deployProject = !isDraft ? selection.project : null;

  const resolvedServerHost =
    serverHost ?? deployOverview?.serverHost ?? lastResult?.serverHost ?? null;

  const mergedEntry = useMemo(() => {
    if (!entry) return null;
    return mergeDeployResultPort(entry, lastResult);
  }, [entry, lastResult]);

  const effectiveEntry = useMemo(
    () =>
      mergedEntry
        ? enrichDeploymentEntry(mergedEntry, resolvedServerHost, proxyOverview)
        : null,
    [mergedEntry, resolvedServerHost, proxyOverview],
  );

  const boundProxy = useMemo(
    () => (effectiveEntry ? findBoundProxyForEntry(effectiveEntry, proxyOverview) : null),
    [effectiveEntry, proxyOverview],
  );

  const access = useMemo(
    () =>
      effectiveEntry
        ? deploymentAccess(effectiveEntry, resolvedServerHost, proxyOverview)
        : null,
    [effectiveEntry, resolvedServerHost, proxyOverview],
  );

  const publicUrl = useMemo(
    () => access?.primaryUrl ?? null,
    [access],
  );

  const [appName, setAppName] = useState("");
  const [repoUrl, setRepoUrl] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [serverPath, setServerPath] = useState("");
  const [projectRoot, setProjectRoot] = useState("");
  const [installCommand, setInstallCommand] = useState("");
  const [buildCommand, setBuildCommand] = useState("");
  const [startCommand, setStartCommand] = useState("");
  const [envRows, setEnvRows] = useState<EnvVarRow[]>([]);
  const [sourceType, setSourceType] = useState<DeployDraft["sourceType"]>("github");
  const [stackDetection, setStackDetection] = useState<DeployStackDetection | null>(null);
  const [stackDetecting, setStackDetecting] = useState(false);
  const [showManualConfig, setShowManualConfig] = useState(false);
  const lastAutoDetectPath = useRef<string | null>(null);

  const deployFailed = lastResult != null && !lastResult.success;
  const githubZeroConfig = sourceType === "github";
  const showAdvancedConfig =
    !githubZeroConfig || showManualConfig || deployFailed;

  useEffect(() => {
    if (hydratedSelectionId.current === selectionId) return;
    hydratedSelectionId.current = selectionId;
    deployedBaselineRef.current = null;
    setConfigHydrated(false);

    setError(null);
    setMessage(null);
    setLastResult(null);
    setShowManualConfig(false);

    if (selection.kind === "draft") {
      const next = selection.draft;
      draftIdRef.current = next.id;
      draftCanvasRef.current = { x: next.canvasX, y: next.canvasY };
      setAppName(next.appName);
      setRepoUrl(next.repoUrl);
      setLocalPath(next.localPath);
      setServerPath(next.serverPath);
      setProjectRoot(next.projectRoot ?? "");
      setInstallCommand(next.installCommand ?? "");
      setBuildCommand(next.buildCommand ?? "");
      setStartCommand(next.startCommand ?? "");
      setEnvRows(next.envRows ?? []);
      setSourceType(next.sourceType);
      return;
    }

    draftIdRef.current = null;
    const deployed = selection.entry;
    setAppName(deployed.appName);
    setRepoUrl(deployed.repoUrl ?? "");
    setLocalPath(
      deployed.sourceType === "local" || deployed.sourceType === "external"
        ? deployed.sourcePath ?? ""
        : "",
    );
    setServerPath(deployed.sourceType === "server" ? deployed.sourcePath ?? "" : "");
    setSourceType(deployed.sourceType);
    setProjectRoot("");
    setStartCommand("");
    setBuildCommand("");
    setInstallCommand("");
    setEnvRows([]);

    void Promise.all([
      readDeployCommandsRequest(deployed.appName),
      readDeployEnvRequest(deployed.appName),
    ])
      .then(([commands, envContent]) => {
        if (hydratedSelectionId.current !== deployed.appName) return;
        const [install, build, start] = commands;
        const nextInstall = install;
        const nextBuild = build;
        const nextStart = start.trim() ? start : "";
        const nextEnvRows = envContent.trim() ? parseEnvContent(envContent) : [];
        setInstallCommand(nextInstall);
        setBuildCommand(nextBuild);
        setStartCommand(nextStart);
        setEnvRows(nextEnvRows);
        deployedBaselineRef.current = buildDeployConfigSnapshot({
          installCommand: nextInstall,
          buildCommand: nextBuild,
          startCommand: nextStart,
          envRows: nextEnvRows,
        });
        setConfigHydrated(true);
      })
      .catch(() => {
        if (hydratedSelectionId.current !== deployed.appName) return;
        setConfigHydrated(true);
      });
  }, [selectionId, selection]);

  useEffect(() => {
    if (sourceType !== "github" || !repoUrl.trim()) return;
    setAppName(displayNameFromGithubUrl(repoUrl));
  }, [repoUrl, sourceType]);

  useEffect(() => {
    if (deployFailed) {
      setShowManualConfig(true);
    }
  }, [deployFailed]);

  const scanPath = useMemo(() => {
    if (sourceType === "local" || sourceType === "external") {
      return localPath.trim();
    }
    return "";
  }, [sourceType, localPath]);

  useEffect(() => {
    if (!scanPath) {
      setStackDetection(null);
      setStackDetecting(false);
      lastAutoDetectPath.current = null;
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setStackDetecting(true);
      void detectDeployStackRequest(scanPath)
        .then((detection) => {
          if (cancelled) return;
          setStackDetection(detection);
          if (lastAutoDetectPath.current !== scanPath) {
            lastAutoDetectPath.current = scanPath;
            setProjectRoot(detection.projectRoot === "." ? "" : detection.projectRoot);
            if (detection.detected) {
              setInstallCommand(detection.installCommand);
              setBuildCommand(detection.buildCommand);
              setStartCommand(detection.startCommand);
            }
          }
        })
        .catch(() => {
          if (cancelled) return;
          setStackDetection(null);
        })
        .finally(() => {
          if (!cancelled) setStackDetecting(false);
        });
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [scanPath]);

  const currentConfigSnapshot = useMemo(
    () =>
      buildDeployConfigSnapshot({
        installCommand,
        buildCommand,
        startCommand,
        envRows,
      }),
    [installCommand, buildCommand, startCommand, envRows],
  );

  const pendingRedeploy = useMemo(() => {
    if (isDraft || !configHydrated || !deployedBaselineRef.current) return false;
    return currentConfigSnapshot !== deployedBaselineRef.current;
  }, [isDraft, configHydrated, currentConfigSnapshot]);

  const pendingChangeLabels = useMemo(() => {
    if (!pendingRedeploy || !deployedBaselineRef.current) return [];
    const baseline = parseDeployConfigSnapshot(deployedBaselineRef.current);
    const current = parseDeployConfigSnapshot(currentConfigSnapshot);
    if (!baseline || !current) return ["configuration"];
    return describeDeployConfigChanges(baseline, current);
  }, [pendingRedeploy, currentConfigSnapshot]);

  const commitDeployedBaseline = useCallback(() => {
    deployedBaselineRef.current = currentConfigSnapshot;
  }, [currentConfigSnapshot]);

  const syncDeployedConfigFromServer = useCallback(async (serverApp: string) => {
    try {
      const [commands, envContent] = await Promise.all([
        readDeployCommandsRequest(serverApp),
        readDeployEnvRequest(serverApp),
      ]);
      if (hydratedSelectionId.current !== serverApp) return;
      const [install, build, start] = commands;
      const nextInstall = install;
      const nextBuild = build;
      const nextStart = start.trim() ? start : "npm start";
      const nextEnvRows = envContent.trim() ? parseEnvContent(envContent) : [];
      setInstallCommand(nextInstall);
      setBuildCommand(nextBuild);
      setStartCommand(nextStart);
      setEnvRows(nextEnvRows);
      deployedBaselineRef.current = buildDeployConfigSnapshot({
        installCommand: nextInstall,
        buildCommand: nextBuild,
        startCommand: nextStart,
        envRows: nextEnvRows,
      });
      setConfigHydrated(true);
    } catch {
      // Keep local editor state if server read fails.
    }
  }, []);

  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  useEffect(() => {
    if (selection.kind !== "draft" || !draftIdRef.current) return;
    const draftId = draftIdRef.current;
    const timer = window.setTimeout(() => {
      onDraftChangeRef.current({
        id: draftId,
        canvasX: draftCanvasRef.current.x,
        canvasY: draftCanvasRef.current.y,
        sourceType,
        appName,
        repoUrl,
        localPath,
        serverPath,
        projectRoot,
        installCommand,
        buildCommand,
        startCommand,
        envRows,
      });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [
    selection.kind,
    appName,
    repoUrl,
    localPath,
    serverPath,
    projectRoot,
    installCommand,
    buildCommand,
    startCommand,
    envRows,
    sourceType,
  ]);

  function flushDraft() {
    if (selection.kind !== "draft" || !draftIdRef.current) return;
    onDraftChange({
      id: draftIdRef.current,
      canvasX: draftCanvasRef.current.x,
      canvasY: draftCanvasRef.current.y,
      sourceType,
      appName,
      repoUrl,
      localPath,
      serverPath,
      projectRoot,
      installCommand,
      buildCommand,
      startCommand,
      envRows,
    });
  }

  async function handleDeploy() {
    setError(null);
    setMessage(null);
    flushDraft();

    if (sourceType === "github" && !repoUrl.trim()) {
      setError("Repository URL is required.");
      return;
    }
    if (sourceType === "github" && !isValidGithubRepoUrl(repoUrl)) {
      setError("Use a valid GitHub URL (https://github.com/org/repo or git@github.com:org/repo).");
      return;
    }
    if ((sourceType === "local" || sourceType === "external") && !localPath.trim()) {
      setError("Local folder path is required.");
      return;
    }
    if (sourceType === "server" && !serverPath.trim()) {
      setError("Server folder path is required.");
      return;
    }

    const displayName =
      appName.trim() ||
      (sourceType === "github" ? displayNameFromGithubUrl(repoUrl) : "");
    const nameError = validateDisplayAppName?.(displayName, {
      draftId: draft?.id,
      deployNodeId: entry?.appName,
    });
    if (nameError) {
      setError(nameError);
      return;
    }

    const serverAppName = resolveServerAppName?.(displayName) ?? displayName;

    setSubmitting(true);
    onTabChange("logs");
    onDeployStart();
    try {
      const envContent = serializeEnvRows(envRows) || undefined;
      const useAutoDetect = githubZeroConfig && !showAdvancedConfig;
      const installOverride = useAutoDetect ? undefined : (installCommand ?? "").trim() || undefined;
      const buildOverride = useAutoDetect ? undefined : (buildCommand ?? "").trim() || undefined;
      const startOverride = useAutoDetect ? "" : (startCommand ?? "").trim();
      let result: DeployResult;

      if (sourceType === "github") {
        result = await runDeployRequest({
          repoUrl: repoUrl.trim(),
          installCommand: installOverride,
          buildCommand: buildOverride,
          startCommand: startOverride,
          appName: serverAppName || undefined,
          projectRoot: useAutoDetect ? undefined : (projectRoot ?? "").trim() || undefined,
          workspaceProjectId: workspaceProjectId ?? undefined,
          envContent,
        });
      } else if (sourceType === "server") {
        result = await runDeployFromServerPathRequest({
          serverPath: serverPath.trim(),
          installCommand: installOverride,
          buildCommand: buildOverride,
          startCommand: startOverride,
          appName: serverAppName || undefined,
          projectRoot: (projectRoot ?? "").trim() || undefined,
          workspaceProjectId: workspaceProjectId ?? undefined,
          envContent,
        });
      } else {
        result = await runDeployFromLocalRequest({
          localPath: localPath.trim(),
          sourceType: sourceType === "external" ? "external" : "local",
          installCommand: installOverride,
          buildCommand: buildOverride,
          startCommand: startOverride,
          appName: serverAppName || undefined,
          projectRoot: (projectRoot ?? "").trim() || undefined,
          envContent,
        });
      }

      applyDeployOutcome(result, setError, setMessage, setLastResult);
      if (!result.success) {
        setShowManualConfig(true);
        onTabChange("config");
      }
      void refreshDeployOverview();
      void refreshProxy();
      if (result.success) {
        commitDeployedBaseline();
        if (!isDraft && entry) {
          void syncDeployedConfigFromServer(entry.appName);
        }
        onDeployComplete(
          result,
          isDraft && draft
            ? {
                draftId: draft.id,
                project: {
                  appName: displayName || result.appName,
                  serverAppName: result.appName,
                  sourceType: draft.sourceType,
                  sourceLabel:
                    draft.repoUrl ||
                    draft.localPath ||
                    draft.serverPath ||
                    result.repoUrl ||
                    displayName ||
                    result.appName,
                },
              }
            : undefined,
        );
        // Land in the project-folder terminal after deploy (local upload, GitHub, or server path).
        onTabChange("terminal");
      } else {
        await onDeployed(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
      onDeployFinish();
    }
  }

  async function handlePull() {
    if (!entry) return;
    if (pendingRedeploy) {
      setError(
        "Pull & redeploy won't apply your env or command edits. Use Apply & redeploy to run a full install, build, and restart.",
      );
      return;
    }
    setPulling(true);
    setError(null);
    onTabChange("logs");
    onDeployStart();
    try {
      const result = await pullDeployRequest(entry.appName, workspaceProjectId ?? undefined);
      applyDeployOutcome(result, setError, setMessage, setLastResult);
      void refreshDeployOverview();
      void refreshProxy();
      if (result.success) {
        commitDeployedBaseline();
        onDeployed(result);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPulling(false);
      onDeployFinish();
    }
  }

  function handleClosePanel() {
    if (
      pendingRedeploy &&
      !window.confirm(
        "You have undeployed changes. Redeploy to apply them, or close anyway and leave the running app on the previous config?",
      )
    ) {
      return;
    }
    onClose();
  }

  function openApplyInTerminal(commands: string[]) {
    const runnable = executableApplyCommands(commands);
    setPage("server");
    addTab({
      type: "terminal",
      id: `proxy-apply-${Date.now()}`,
      title: "Apply Proxy",
      startupCommand: `${runnable.join("\n")}\n`,
    });
  }

  async function handleRestart() {
    if (!entry) return;
    setRestarting(true);
    setError(null);
    setMessage(null);
    try {
      const msg = await restartDeploymentRequest(entry.pm2Name);
      setMessage(msg || "PM2 process restarted.");
      void refreshDeployOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestarting(false);
    }
  }

  async function handleRemove() {
    if (!entry) return;
    const domainNote = boundProxy ? ` Custom domain ${boundProxy.domain} will also be removed.` : "";
    if (
      !window.confirm(
        `Delete project "${deployProject?.appName ?? entry.appName}"? This removes PM2, nginx config, and the deploy directory from the server.${domainNote}`,
      )
    ) {
      return;
    }
    setRemoving(true);
    setError(null);
    setMessage(null);
    try {
      const removed = await removeDeploymentRequest(entry.appName);
      void refreshProxy();
      void refreshDeployOverview();
      if (removed.manualCommands.length > 0) {
        openApplyInTerminal(removed.manualCommands);
        setError(
          removed.message ||
            "PM2 and codebase removed. Run the commands in Terminal to finish nginx cleanup.",
        );
        return;
      }
      if (!removed.removed) {
        setError(removed.message || "Project deletion did not fully complete.");
        return;
      }
      setMessage(removed.message || "Project deleted from server.");
      onDeleted(entry.appName);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemoving(false);
    }
  }

  function openPm2Logs(name: string) {
    setPage("server");
    addTab({
      type: "terminal",
      id: `deploy-logs-${name}-${Date.now()}`,
      title: `PM2 ${name}`,
      startupCommand: `pm2 logs '${name.replace(/'/g, `'\\''`)}' --lines 80\n`,
    });
  }

  const terminalPath = resolveDeployTerminalPath(entry, lastResult);
  const terminalSessionId = terminalPath
    ? `deploy-term-${entry?.appName ?? lastResult?.appName ?? selectionId}`
    : null;

  const title = isDraft ? appName || "New deployment" : entry!.appName;
  const subtitle = sourceLabel(sourceType);
  const busy = submitting || pulling || deployActive;
  const runtimeStatus = entry ? deployRuntimeStatus(entry.pm2Status) : null;
  const liveUrl = publicUrl;

  async function handleCopyUrl() {
    if (!liveUrl) return;
    await copyText(liveUrl);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 1500);
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/[0.06] px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2">
            {!isDraft && entry && runtimeStatus ? (
              <span
                title={deployRuntimeStatusLabel(runtimeStatus)}
                className={[
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  deployRuntimeStatusDotClass(runtimeStatus),
                ].join(" ")}
              />
            ) : null}
            <p className="truncate text-[13px] font-semibold text-white">{title}</p>
          </div>
          <p className="truncate text-[10px] text-neutral-500">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={handleClosePanel}
          className="rounded-md p-1 text-neutral-500 hover:bg-white/[0.06] hover:text-white"
          aria-label="Close panel"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {!isDraft && liveUrl ? (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-white/[0.04] px-3 py-1.5">
          <code className="min-w-0 flex-1 truncate font-mono text-[10px] text-sky-300/90">
            {liveUrl}
          </code>
          <button
            type="button"
            onClick={() => void handleCopyUrl()}
            className="shrink-0 rounded px-1.5 py-0.5 text-[9px] text-neutral-400 hover:bg-white/[0.04]"
          >
            {copiedUrl ? "Copied" : "Copy"}
          </button>
          <button
            type="button"
            onClick={() => void openUrl(liveUrl)}
            className="shrink-0 rounded p-0.5 text-neutral-400 hover:bg-white/[0.04]"
          >
            <ExternalLink className="h-3 w-3" />
          </button>
        </div>
      ) : null}

      <div className="flex shrink-0 gap-0.5 border-b border-white/[0.06] px-2 py-1.5">
        {(
          [
            ["config", "Config"],
            ["environment", "Env"],
            ["logs", "Logs"],
            ["terminal", "Terminal"],
            ["manage", "Manage"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => onTabChange(id)}
            className={[
              "relative rounded-md px-2.5 py-1 text-[10px] font-medium transition-colors",
              tab === id
                ? "bg-white/[0.08] text-white"
                : "text-neutral-500 hover:text-neutral-300",
            ].join(" ")}
          >
            {label}
            {!isDraft &&
            pendingRedeploy &&
            (id === "config" || id === "environment") ? (
              <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.65)]" />
            ) : null}
          </button>
        ))}
      </div>

      <div
        className={[
          "min-h-0 flex-1 px-3 py-3",
          tab === "terminal" ? "flex flex-col overflow-hidden" : "overflow-y-auto",
        ].join(" ")}
      >
        {uploadProgress && deployActive ? (
          <div className="mb-3 rounded-lg border border-sky-500/15 bg-sky-500/[0.06] px-3 py-2">
            <div className="flex items-center justify-between gap-2 text-[10px] text-sky-200/90">
              <span>{uploadProgress.message}</span>
              <span className="tabular-nums">{uploadProgress.percent}%</span>
            </div>
            <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-black/30">
              <div
                className="h-full rounded-full bg-sky-400 transition-all duration-300"
                style={{ width: `${uploadProgress.percent}%` }}
              />
            </div>
          </div>
        ) : null}

        {error ? (
          <p className="mb-2 rounded-lg border border-red-500/20 bg-red-500/10 px-2.5 py-1.5 text-[10px] text-red-300">
            {error}
          </p>
        ) : null}
        {message ? (
          <p className="mb-2 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-2.5 py-1.5 text-[10px] text-emerald-300">
            {message}
          </p>
        ) : null}

        {tab === "config" ? (
          <div className="space-y-3">
            {!isDraft && entry?.sourceType === "github" ? (
              <button
                type="button"
                disabled={busy || pendingRedeploy}
                onClick={() => void handlePull()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] px-3 py-2 text-[11px] text-neutral-400 hover:bg-white/[0.03] disabled:opacity-40"
              >
                {pulling ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                Pull latest (code only)
              </button>
            ) : null}

            {sourceType === "github" ? (
              <div className="rounded-lg border border-sky-400/20 bg-sky-400/[0.06] px-3 py-2.5">
                <p className="text-[11px] leading-relaxed text-sky-100/90">
                  Paste a GitHub URL and deploy. Mesh auto-detects{" "}
                  <span className="text-sky-200">Go</span>,{" "}
                  <span className="text-sky-200">Next.js</span>, or{" "}
                  <span className="text-sky-200">Node.js</span>, installs dependencies, builds, and
                  starts with PM2 — no manual commands needed.
                </p>
              </div>
            ) : null}

            {sourceType === "github" ? (
              <label className="block">
                <span className={labelClassName}>GitHub repository</span>
                <input
                  value={repoUrl}
                  onChange={(event) => setRepoUrl(event.target.value)}
                  placeholder="https://github.com/org/my-app.git"
                  className={`${fieldClassName} font-mono text-[12px]`}
                />
                {appName.trim() ? (
                  <p className="mt-1 text-[10px] text-neutral-500">
                    Deploy slug:{" "}
                    <span className="font-mono text-neutral-400">{appName.trim()}</span>
                  </p>
                ) : null}
              </label>
            ) : null}

            {sourceType !== "github" ? (
              <label className="block">
                <span className={labelClassName}>App name</span>
                <input
                  value={appName}
                  onChange={(event) => setAppName(event.target.value)}
                  placeholder="my-app"
                  className={fieldClassName}
                />
              </label>
            ) : null}

            {sourceType === "local" || sourceType === "external" ? (
              <label className="block">
                <span className={labelClassName}>
                  {sourceType === "external" ? "External folder path" : "Local folder path"}
                </span>
                <input
                  value={localPath}
                  onChange={(event) => setLocalPath(event.target.value)}
                  placeholder="C:\Projects\my-app"
                  className={`${fieldClassName} font-mono text-[12px]`}
                />
              </label>
            ) : null}

            {sourceType === "server" ? (
              <label className="block">
                <span className={labelClassName}>Server folder</span>
                <input
                  value={serverPath}
                  onChange={(event) => setServerPath(event.target.value)}
                  placeholder="/home/user/projects/my-app"
                  className={`${fieldClassName} font-mono text-[12px]`}
                />
              </label>
            ) : null}

            {scanPath && showAdvancedConfig ? (
              <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className={labelClassName}>Detected stack</p>
                    {stackDetecting ? (
                      <p className="mt-1 flex items-center gap-1.5 text-[11px] text-neutral-400">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Scanning folder…
                      </p>
                    ) : stackDetection?.detected ? (
                      <p className="mt-1 text-[11px] text-emerald-300">{stackDetection.summary}</p>
                    ) : stackDetection ? (
                      <p className="mt-1 text-[11px] text-amber-300">{stackDetection.summary}</p>
                    ) : (
                      <p className="mt-1 text-[11px] text-neutral-500">
                        Could not scan this folder.
                      </p>
                    )}
                    {stackDetection?.mainPath ? (
                      <p className="mt-1 font-mono text-[10px] text-neutral-500">
                        Main package: {stackDetection.mainPath}
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            {showAdvancedConfig ? (
              <>
                <label className="block">
                  <span className={labelClassName}>Project root (optional)</span>
                  <input
                    value={projectRoot}
                    onChange={(event) => setProjectRoot(event.target.value)}
                    placeholder="apps/web or cmd/signaling — leave empty for auto-detect"
                    className={`${fieldClassName} font-mono text-[12px]`}
                  />
                  <p className="mt-1 text-[10px] text-neutral-500">
                    Use when the app lives in a nested subdirectory (monorepo).
                  </p>
                </label>

                <div className="grid gap-2.5 rounded-lg border border-white/[0.06] bg-white/[0.02] p-3">
                  <p className="text-[10px] text-neutral-500">
                    Override auto-detection only if the build failed or your repo needs custom
                    commands.
                  </p>
                  <label className="block">
                    <span className={labelClassName}>Install</span>
                    <input
                      value={installCommand}
                      onChange={(event) => setInstallCommand(event.target.value)}
                      placeholder="Auto — e.g. npm ci or go mod download"
                      className={`${fieldClassName} font-mono`}
                    />
                  </label>
                  <label className="block">
                    <span className={labelClassName}>Build</span>
                    <input
                      value={buildCommand}
                      onChange={(event) => setBuildCommand(event.target.value)}
                      placeholder="Auto — e.g. npm run build or go build -o out ./cmd/signaling"
                      className={`${fieldClassName} font-mono`}
                    />
                  </label>
                  <label className="block">
                    <span className={labelClassName}>Start</span>
                    <input
                      value={startCommand}
                      onChange={(event) => setStartCommand(event.target.value)}
                      placeholder="Auto — e.g. npm run start or ./out"
                      className={`${fieldClassName} font-mono`}
                    />
                  </label>
                </div>
              </>
            ) : githubZeroConfig ? (
              <button
                type="button"
                onClick={() => setShowManualConfig(true)}
                className="w-full rounded-lg border border-white/[0.08] px-3 py-2 text-[11px] font-medium text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200"
              >
                Advanced build settings
              </button>
            ) : null}

            {githubZeroConfig && showAdvancedConfig && !deployFailed ? (
              <button
                type="button"
                onClick={() => setShowManualConfig(false)}
                className="text-[10px] text-neutral-500 underline-offset-2 hover:text-neutral-300 hover:underline"
              >
                Hide advanced settings
              </button>
            ) : null}

            {deployFailed && githubZeroConfig ? (
              <p className="text-[10px] text-amber-300/90">
                Build failed — adjust commands above, then redeploy.
              </p>
            ) : null}
          </div>
        ) : null}

        {tab === "environment" ? (
          <div className="space-y-3">
            <DeployEnvDatabasePanel
              workspaceProjectId={workspaceProjectId}
              envRows={envRows}
              onChange={setEnvRows}
            />
            <EnvVarEditor rows={envRows} onChange={setEnvRows} />
          </div>
        ) : null}

        {tab === "logs" ? (
          <div className="space-y-2">
            {lastResult && lastResult.steps.length > 0 && !deployActive ? (
              <ul className="space-y-1 rounded-lg border border-white/[0.05] bg-white/[0.02] px-2.5 py-2">
                {lastResult.steps.map((step, index) => (
                  <li
                    key={`${step.label}-${step.detail}-${index}`}
                    className="flex items-start gap-1.5 text-[10px]"
                  >
                    {step.success ? (
                      <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-emerald-400" />
                    ) : (
                      <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-red-400" />
                    )}
                    <span className="text-neutral-400">
                      <span className="text-neutral-200">{step.label}</span>
                      {step.detail ? <> — {step.detail}</> : null}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            <LogTerminal
              lines={logLines}
              title="Output"
              active={deployActive}
              maxHeight={360}
            />
          </div>
        ) : null}

        {tab === "terminal" && !terminalPath ? (
          <div className="flex h-full min-h-[220px] flex-col items-start justify-center gap-2 rounded-xl border border-dashed border-white/[0.08] bg-white/[0.02] px-4 py-6">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.04]">
              <Terminal className="h-4 w-4 text-neutral-400" />
            </div>
            <p className="text-[13px] font-medium text-neutral-200">Deploy first to open a terminal</p>
            <p className="max-w-sm text-[12px] leading-relaxed text-neutral-500">
              After you upload or deploy this codebase, Mesh opens an SSH terminal in{" "}
              <span className="font-mono text-neutral-400">~/mesh-deployments/…</span> so you can
              run installs, builds, and any shell commands against that project.
            </p>
          </div>
        ) : null}

        {/* Keep the PTY mounted while the panel is open so switching tabs does not kill the session. */}
        {terminalPath && terminalSessionId ? (
          <div
            className={[
              "min-h-0 flex-1 flex-col",
              tab === "terminal" ? "flex" : "hidden",
            ].join(" ")}
          >
            <div className="mb-2 shrink-0 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5">
              <p className="text-[10px] font-medium uppercase tracking-wide text-neutral-500">
                Project directory
              </p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-neutral-300">
                {terminalPath}
              </p>
            </div>
            <div className="min-h-0 flex-1">
              <ServerTerminal
                id={terminalSessionId}
                startupCommand={shellCdCommand(terminalPath)}
                isActive={tab === "terminal"}
                className="min-h-[280px]"
              />
            </div>
          </div>
        ) : null}

        {tab === "manage" ? (
          <div className="space-y-2">
            {!isDraft && entry ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={restarting || busy}
                  onClick={() => void handleRestart()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-white/[0.06] px-3 py-2 text-[11px] text-neutral-300 hover:bg-white/[0.03] disabled:opacity-40"
                >
                  {restarting ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCw className="h-3 w-3" />
                  )}
                  Restart
                </button>
                <button
                  type="button"
                  disabled={removing || busy}
                  onClick={() => void handleRemove()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-500/15 px-3 py-2 text-[11px] text-red-300/90 hover:bg-red-500/[0.06] disabled:opacity-40"
                >
                  {removing ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  Delete
                </button>
              </div>
            ) : null}

            {!isDraft && access ? (
              <DeployAccessSection
                access={access}
                runtimeOnline={runtimeStatus === "running"}
              />
            ) : null}

            {!isDraft && effectiveEntry ? (
              <DeployDomainSection
                entry={effectiveEntry}
                displayName={deployProject?.appName ?? entry!.appName}
                proxyOverview={proxyOverview}
                onRefreshProxy={refreshProxy}
                onOpenTerminal={openApplyInTerminal}
              />
            ) : null}

            {terminalPath ? (
              <button
                type="button"
                onClick={() => onTabChange("terminal")}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] px-4 py-2.5 text-[12px] font-medium text-neutral-200 hover:bg-white/[0.04]"
              >
                <Terminal className="h-4 w-4" />
                Open project terminal
              </button>
            ) : null}

            {!isDraft && entry ? (
              <button
                type="button"
                onClick={() => openPm2Logs(entry.pm2Name)}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] px-4 py-2.5 text-[12px] font-medium text-neutral-200 hover:bg-white/[0.04]"
              >
                <Terminal className="h-4 w-4" />
                View PM2 logs
              </button>
            ) : null}

            {isDraft ? (
              <button
                type="button"
                onClick={() => draft && onDraftRemove(draft.id)}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-red-500/15 px-3 py-2 text-[11px] text-red-300/90 hover:bg-red-500/[0.06]"
              >
                <Trash2 className="h-3 w-3" />
                Discard draft
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-white/[0.06] bg-[#0d0d0f]/95 px-3 py-2.5 backdrop-blur-sm">
        {!isDraft && pendingRedeploy ? (
          <p className="mb-1.5 text-center text-[9px] text-amber-400/90">
            Unsaved {pendingChangeLabels.join(", ")} — deploy to apply
          </p>
        ) : null}
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleDeploy()}
          className={[
            "inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2.5 text-[12px] font-semibold transition-colors disabled:opacity-50",
            pendingRedeploy
              ? "bg-amber-500 text-black hover:bg-amber-400"
              : "bg-sky-600 text-white hover:bg-sky-500",
          ].join(" ")}
        >
          {submitting ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Rocket className="h-3.5 w-3.5" />
          )}
          {deployButtonLabel(sourceType, isDraft, pendingRedeploy)}
        </button>
      </div>
    </div>
  );
}
