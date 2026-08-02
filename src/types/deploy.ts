import type { Pm2Process } from "./ssh";
import type { NginxProxyOverview } from "./proxy";

export type DeployStep = {
  label: string;
  success: boolean;
  detail: string;
};

export type DeploySourceType = "github" | "local" | "external" | "server";

export type DeployResult = {
  appName: string;
  repoUrl: string;
  deployDir: string;
  pm2Name: string;
  success: boolean;
  steps: DeployStep[];
  port: number | null;
  localUrl: string | null;
  serverHost: string;
  message: string;
  logOutput: string;
};

export type DeploymentEntry = {
  appName: string;
  repoUrl: string | null;
  deployDir: string;
  pm2Name: string;
  pm2Status: string | null;
  port: number | null;
  localUrl: string | null;
  sourceType: DeploySourceType;
  sourcePath: string | null;
};

export type DeployOverview = {
  deployments: DeploymentEntry[];
  serverHost: string;
  deployRoot: string;
  fetchedAt: string;
};

export type RemoveDeployResult = {
  appName: string;
  removed: boolean;
  message: string;
  manualCommands: string[];
};

export type DeployUploadProgress = {
  phase: string;
  bytesSent: number;
  bytesTotal: number;
  percent: number;
  message: string;
};

export type DeployDraft = {
  id: string;
  canvasX: number;
  canvasY: number;
  sourceType: DeploySourceType;
  appName: string;
  repoUrl: string;
  localPath: string;
  serverPath: string;
  projectRoot: string;
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  envRows: { id: string; key: string; value: string }[];
};

/** Backfill fields missing from older persisted drafts. */
export function normalizeDeployDraft(draft: Partial<DeployDraft> & Pick<DeployDraft, "id">): DeployDraft {
  return {
    id: draft.id,
    canvasX: draft.canvasX ?? 0,
    canvasY: draft.canvasY ?? 0,
    sourceType: draft.sourceType ?? "github",
    appName: draft.appName ?? "",
    repoUrl: draft.repoUrl ?? "",
    localPath: draft.localPath ?? "",
    serverPath: draft.serverPath ?? "",
    projectRoot: draft.projectRoot ?? "",
    installCommand: draft.installCommand ?? "",
    buildCommand: draft.buildCommand ?? "",
    startCommand: draft.startCommand ?? "",
    envRows: draft.envRows ?? [],
  };
}

export function normalizeDeployDrafts(drafts: DeployDraft[] | undefined): DeployDraft[] {
  return (drafts ?? []).map((draft) => normalizeDeployDraft(draft));
}

export type DeployStackDetection = {
  detected: boolean;
  stack: string;
  projectRoot: string;
  mainPath: string | null;
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  summary: string;
};

export type DeployCanvasProject = {
  appName: string;
  /** Server-side deploy slug (namespaced per workspace project). */
  serverAppName?: string;
  sourceType: DeploySourceType;
  sourceLabel: string;
};

export type DeployPanelTab = "config" | "environment" | "logs" | "terminal" | "manage";

export type DeployCanvasLayout = {
  positions: Record<string, { x: number; y: number }>;
  drafts: DeployDraft[];
  projects: DeployCanvasProject[];
  panelWidth?: number;
  selectedId?: string | null;
  panelTabs?: Record<string, DeployPanelTab>;
};

export type DeploySelection =
  | { kind: "draft"; draft: DeployDraft }
  | { kind: "deployment"; entry: DeploymentEntry; project: DeployCanvasProject };

function pm2StatusForApp(
  appName: string,
  pm2Processes?: Pm2Process[] | null,
): string | null {
  const pm2Name = `mesh-${appName}`;
  return pm2Processes?.find((process) => process.name === pm2Name)?.status ?? null;
}

export function resolveDeploymentEntry(
  project: DeployCanvasProject,
  overview: DeployOverview | null,
  pm2Processes?: Pm2Process[] | null,
  proxyOverview?: NginxProxyOverview | null,
): DeploymentEntry {
  const serverAppName = project.serverAppName ?? project.appName;
  const live = overview?.deployments.find((entry) => entry.appName === serverAppName);
  const pm2Status = live?.pm2Status ?? pm2StatusForApp(serverAppName, pm2Processes);

  const base: DeploymentEntry = live
    ? pm2Status && live.pm2Status !== pm2Status
      ? { ...live, pm2Status }
      : live
    : {
        appName: serverAppName,
        repoUrl: project.sourceType === "github" ? project.sourceLabel : null,
        deployDir: "",
        pm2Name: `mesh-${serverAppName}`,
        pm2Status,
        port: null,
        localUrl: null,
        sourceType: project.sourceType,
        sourcePath: project.sourceType !== "github" ? project.sourceLabel : null,
      };

  return enrichDeploymentEntry(base, overview?.serverHost ?? null, proxyOverview);
}

export function findBoundProxyForEntry(
  entry: DeploymentEntry,
  proxyOverview: NginxProxyOverview | null | undefined,
) {
  if (!proxyOverview) return null;
  return (
    proxyOverview.proxies.find((proxy) => proxy.pm2App === entry.pm2Name) ??
    (entry.port
      ? proxyOverview.proxies.find(
          (proxy) =>
            proxy.targetPort === entry.port &&
            (proxy.pm2App === entry.pm2Name || proxy.pm2App === null),
        )
      : null) ??
    null
  );
}

export function resolveDeploymentPort(
  entry: DeploymentEntry,
  proxyOverview?: NginxProxyOverview | null,
): number | null {
  if (entry.port) return entry.port;
  const bound = findBoundProxyForEntry(entry, proxyOverview);
  if (bound?.targetPort) return bound.targetPort;
  if (!proxyOverview) return null;
  const unproxied = proxyOverview.unproxiedApps.find((app) => app.name === entry.pm2Name);
  if (unproxied?.port) return unproxied.port;
  const listening = proxyOverview.listeningPorts.find((port) => port.pm2App === entry.pm2Name);
  return listening?.port ?? null;
}

export function enrichDeploymentEntry(
  entry: DeploymentEntry,
  serverHost?: string | null,
  proxyOverview?: NginxProxyOverview | null,
): DeploymentEntry {
  const port = resolveDeploymentPort(entry, proxyOverview);
  if (!port) return entry;
  const localUrl =
    entry.localUrl ?? (serverHost ? `http://${serverHost}:${port}` : null);
  if (port === entry.port && localUrl === entry.localUrl) return entry;
  return { ...entry, port, localUrl };
}

export function deploymentPublicUrl(
  entry: DeploymentEntry,
  serverHost?: string | null,
  proxyOverview?: NginxProxyOverview | null,
): string | null {
  return deploymentAccess(entry, serverHost, proxyOverview).primaryUrl;
}

export type DeployRuntimeStatus = "running" | "crashed" | "stopped";

export function deployRuntimeStatus(
  pm2Status: string | null | undefined,
): DeployRuntimeStatus {
  if (!pm2Status) return "stopped";
  const status = pm2Status.toLowerCase();
  if (status === "online") return "running";
  if (status === "errored" || status === "waiting restart" || status === "unstable") {
    return "crashed";
  }
  return "stopped";
}

export function deployRuntimeStatusDotClass(status: DeployRuntimeStatus): string {
  switch (status) {
    case "running":
      return "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]";
    case "crashed":
      return "bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.5)]";
    case "stopped":
      return "bg-neutral-500";
  }
}

export function deployRuntimeStatusLabel(status: DeployRuntimeStatus): string {
  switch (status) {
    case "running":
      return "Running";
    case "crashed":
      return "Crashed";
    case "stopped":
      return "Not running";
  }
}

export function deploymentLiveUrl(
  entry: Pick<DeploymentEntry, "localUrl" | "port">,
  serverHost?: string | null,
): string | null {
  if (entry.localUrl) return entry.localUrl;
  if (entry.port && serverHost) return `http://${serverHost}:${entry.port}`;
  return null;
}

export type DeploymentAccess = {
  serverHost: string;
  port: number | null;
  directUrl: string | null;
  domainUrl: string | null;
  primaryUrl: string | null;
};

export function deploymentAccess(
  entry: DeploymentEntry,
  serverHost?: string | null,
  proxyOverview?: NginxProxyOverview | null,
): DeploymentAccess {
  const host = serverHost?.trim() || proxyOverview?.serverHost?.trim() || "";
  const enriched = enrichDeploymentEntry(entry, host || null, proxyOverview);
  const port = resolveDeploymentPort(enriched, proxyOverview);
  const bound = findBoundProxyForEntry(enriched, proxyOverview);
  const directUrl = host && port ? `http://${host}:${port}` : null;
  const domainUrl = bound ? `https://${bound.domain}` : null;

  return {
    serverHost: host,
    port,
    directUrl,
    domainUrl,
    primaryUrl: domainUrl ?? directUrl,
  };
}

export function mergeDeployResultPort(
  entry: DeploymentEntry,
  result: DeployResult | null,
): DeploymentEntry {
  if (!result?.port || result.port <= 0) return entry;
  if (entry.port === result.port && entry.localUrl === result.localUrl) return entry;
  return {
    ...entry,
    port: result.port,
    localUrl: result.localUrl ?? entry.localUrl,
  };
}
