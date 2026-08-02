import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Database,
  Folder,
  FolderInput,
  GitBranch,
  HardDrive,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Upload,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigationStore } from "../../stores/useNavigationStore";
import { FolderPickerDialog } from "../../components/ui/FolderPickerDialog";
import { Modal } from "../../components/ui/Modal";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  DeployCanvasProject,
  DeployDraft,
  DeployPanelTab,
  DeployResult,
  DeployRuntimeStatus,
  DeploySelection,
  DeploySourceType,
  DeploymentEntry,
} from "../../types/deploy";
import {
  deployRuntimeStatus,
  deployRuntimeStatusDotClass,
  deployRuntimeStatusLabel,
  resolveDeploymentEntry,
} from "../../types/deploy";
import type { DbProjectSummary } from "../../types/database";
import type { WorkspaceCanvasState } from "../../types/workspace";
import {
  collectWorkspaceServiceNames,
  dbNodeId,
  deployCanvasNodeId,
  deployServerAppName,
  isServiceNameTaken,
  parseDbNodeId,
  profileScopeFromConnection,
} from "../../types/workspace";
import { DatabaseProjectPanel } from "../database/DatabaseProjectPanel";
import {
  claimDbProjectsForWorkspaceRequest,
  createDbProjectRequest,
  useDatabaseProjects,
} from "../database/useDatabaseProjects";
import { DeployProjectPanel } from "../deploy/DeployProjectPanel";
import { useDeployLog } from "../deploy/useDeployLog";
import { useDeployOverview } from "../deploy/useDeployOverview";
import { useDeployUploadProgress } from "../deploy/useDeployUploadProgress";
import { useWorkspaceStore } from "./useWorkspaceStore";
import { CanvasConnectionLayer } from "./CanvasConnectionLayer";
import { useCanvasEnvBindings } from "./useCanvasEnvBindings";
import { ImportFromServerModal } from "./ImportFromServerModal";

function isPm2Live(status: string | null | undefined): boolean {
  if (!status) return false;
  const normalized = status.toLowerCase();
  return (
    normalized === "online" ||
    normalized === "launching" ||
    normalized === "running" ||
    normalized === "waiting"
  );
}

function slugifyAppName(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "app";
}

function displayNameFromServerSlug(slug: string): string {
  const match = slug.match(/^[a-f0-9]{8}-(.+)$/i);
  return match?.[1] ?? slug;
}

function draftCandidateSlugs(draft: DeployDraft, workspaceProjectId: string): string[] {
  const display = draft.appName.trim();
  if (!display) return [];
  return [
    ...new Set([deployServerAppName(workspaceProjectId, display), slugifyAppName(display)]),
  ];
}

function canvasProjectFromEntry(entry: DeploymentEntry): DeployCanvasProject {
  return {
    appName: displayNameFromServerSlug(entry.appName),
    serverAppName: entry.appName,
    sourceType: entry.sourceType,
    sourceLabel:
      entry.sourcePath ||
      entry.repoUrl ||
      entry.deployDir ||
      displayNameFromServerSlug(entry.appName),
  };
}

function canvasProjectFromDraft(draft: DeployDraft, serverAppName: string): DeployCanvasProject {
  return {
    appName: draft.appName.trim() || displayNameFromServerSlug(serverAppName),
    serverAppName,
    sourceType: draft.sourceType,
    sourceLabel:
      draft.repoUrl ||
      draft.localPath ||
      draft.serverPath ||
      draft.appName ||
      serverAppName,
  };
}

type ContextMenuState = {
  x: number;
  y: number;
  canvasX: number;
  canvasY: number;
};

type CreateEngine = "postgresql" | "redis";

const CARD_WIDTH = 210;
const CANVAS_PADDING = 16;
const PANEL_MIN = 320;
const PANEL_DEFAULT = 440;
const PANEL_MAX_RATIO = 0.5;

function clampPanelWidth(width: number, layoutWidth: number) {
  if (layoutWidth <= 0) return width;
  const max = layoutWidth * PANEL_MAX_RATIO;
  const min = Math.min(PANEL_MIN, max);
  return Math.max(min, Math.min(max, width));
}

function maxCardX(canvasWidth: number) {
  return Math.max(CANVAS_PADDING, canvasWidth - CARD_WIDTH - CANVAS_PADDING);
}

function pushCards(
  ids: string[],
  positions: Record<string, { x: number; y: number }>,
  fallback: (id: string) => { x: number; y: number },
  canvasWidth: number,
) {
  const limit = maxCardX(canvasWidth);
  let changed = false;
  const next = { ...positions };
  for (const id of ids) {
    const current = next[id] ?? fallback(id);
    if (current.x > limit) {
      next[id] = { x: limit, y: current.y };
      changed = true;
    }
  }
  return changed ? next : positions;
}

function sourceIcon(sourceType: DeploySourceType) {
  switch (sourceType) {
    case "github":
      return GitBranch;
    case "local":
      return HardDrive;
    case "external":
      return Upload;
    case "server":
      return Folder;
  }
}

function sourceColor(sourceType: DeploySourceType) {
  switch (sourceType) {
    case "github":
      return "text-neutral-200 bg-white/[0.06]";
    case "local":
      return "text-sky-300 bg-sky-500/10";
    case "external":
      return "text-violet-300 bg-violet-500/10";
    case "server":
      return "text-amber-300 bg-amber-500/10";
  }
}

function createDraft(
  sourceType: DeploySourceType,
  canvasX: number,
  canvasY: number,
  partial?: Partial<DeployDraft>,
): DeployDraft {
  return {
    id: crypto.randomUUID(),
    canvasX,
    canvasY,
    sourceType,
    appName: partial?.appName ?? "",
    repoUrl: partial?.repoUrl ?? "",
    localPath: partial?.localPath ?? "",
    serverPath: partial?.serverPath ?? "",
    projectRoot: partial?.projectRoot ?? "",
    installCommand: partial?.installCommand ?? "",
    buildCommand: partial?.buildCommand ?? "",
    startCommand: partial?.startCommand ?? "",
    envRows: partial?.envRows ?? [{ id: crypto.randomUUID(), key: "PORT", value: "8080" }],
  };
}

function generateDbName(engine: CreateEngine, existing: string[]): string {
  const prefix = engine === "postgresql" ? "postgres" : "redis";
  const taken = new Set(existing.map((name) => name.toLowerCase()));
  for (let i = 0; i < 32; i += 1) {
    const suffix = crypto.randomUUID().slice(0, 4);
    const candidate = `${prefix}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${prefix}-${Date.now().toString(36)}`;
}

function DeployNode({
  title,
  subtitle,
  sourceType,
  selected,
  runtimeStatus,
  draft,
  position,
  onSelect,
  onMouseDown,
}: {
  title: string;
  subtitle: string;
  sourceType: DeploySourceType;
  selected: boolean;
  runtimeStatus?: DeployRuntimeStatus;
  draft?: boolean;
  position: { x: number; y: number };
  onSelect: () => void;
  onMouseDown: (event: React.MouseEvent) => void;
}) {
  const Icon = sourceIcon(sourceType);
  return (
    <button
      type="button"
      style={{ left: position.x, top: position.y }}
      onMouseDown={onMouseDown}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      className={[
        "absolute w-[210px] cursor-grab rounded-2xl border px-3.5 py-3 text-left transition-shadow active:cursor-grabbing",
        selected
          ? "border-sky-400/40 bg-[#141c24]/90 shadow-[0_0_32px_rgba(56,189,248,0.12)]"
          : "border-white/[0.08] bg-[#1c1c1e]/90 hover:border-white/[0.14]",
      ].join(" ")}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={[
            "inline-flex h-8 w-8 items-center justify-center rounded-lg ring-1 ring-white/[0.06]",
            sourceColor(sourceType),
          ].join(" ")}
        >
          <Icon className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-white">{title}</p>
          <p className="truncate text-[10px] text-neutral-500">{subtitle}</p>
        </div>
        {draft ? (
          <span className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-neutral-400">
            Draft
          </span>
        ) : runtimeStatus ? (
          <span
            title={deployRuntimeStatusLabel(runtimeStatus)}
            className={[
              "h-1.5 w-1.5 shrink-0 rounded-full",
              deployRuntimeStatusDotClass(runtimeStatus),
            ].join(" ")}
          />
        ) : null}
      </div>
    </button>
  );
}

function DatabaseNode({
  project,
  selected,
  position,
  onSelect,
  onMouseDown,
}: {
  project: DbProjectSummary;
  selected: boolean;
  position: { x: number; y: number };
  onSelect: () => void;
  onMouseDown: (event: React.MouseEvent) => void;
}) {
  const isPg = project.engine === "postgresql";
  return (
    <button
      type="button"
      style={{ left: position.x, top: position.y }}
      onMouseDown={onMouseDown}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      className={[
        "absolute w-[210px] cursor-grab rounded-2xl border px-3.5 py-3 text-left transition-shadow active:cursor-grabbing",
        selected
          ? "border-violet-400/40 bg-[#1f1a2e]/90 shadow-[0_0_32px_rgba(139,92,246,0.15)]"
          : "border-white/[0.08] bg-[#1c1c1e]/90 hover:border-white/[0.14]",
      ].join(" ")}
    >
      <div className="flex items-center gap-2.5">
        <span
          className={[
            "inline-flex h-8 w-8 items-center justify-center rounded-lg ring-1 ring-white/[0.06]",
            isPg ? "bg-[#336791]/25 text-[#6cb2eb]" : "bg-[#dc382d]/15 text-[#f87171]",
          ].join(" ")}
        >
          <Database className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-semibold text-white">{project.name}</p>
          <p className="text-[10px] text-neutral-500">{isPg ? "PostgreSQL" : "Redis"}</p>
        </div>
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.5)]" />
      </div>
    </button>
  );
}

function PanelResizeHandle({
  active,
  onStart,
}: {
  active: boolean;
  onStart: (event: React.MouseEvent) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      onMouseDown={onStart}
      className="group relative z-20 flex w-0 shrink-0 cursor-col-resize items-stretch justify-center"
    >
      <span className="absolute inset-y-0 -left-[5px] w-[10px]" aria-hidden />
      <span
        className={[
          "w-px transition-colors duration-150",
          active
            ? "bg-violet-400/70 shadow-[0_0_12px_rgba(139,92,246,0.35)]"
            : "bg-white/[0.08] group-hover:bg-white/20",
        ].join(" ")}
      />
    </div>
  );
}

export function ProjectsPage() {
  const setPage = useNavigationStore((state) => state.setPage);
  const snapshot = useSshStore((state) => state.snapshot);
  const profileScope = useMemo(
    () => profileScopeFromConnection(snapshot.user, snapshot.host, snapshot.port),
    [snapshot.user, snapshot.host, snapshot.port],
  );

  const {
    store,
    activeProject,
    ready: workspaceReady,
    updateActiveCanvas,
    setActiveProjectId,
    createProject,
    renameProject,
    deleteProject,
  } = useWorkspaceStore(profileScope);

  const {
    workspace: dbWorkspace,
    loading: dbLoading,
    error: dbError,
    refresh: refreshDb,
  } = useDatabaseProjects(
    activeProject?.id ?? null,
    activeProject?.canvas?.dbProjectIds ?? [],
  );

  const { overview, loading: deployLoading, error: deployError, refresh: refreshDeploy, isConnected } =
    useDeployOverview();
  const pm2Processes = useSshStore((state) => state.snapshot.pm2?.processes ?? null);

  const canvas = activeProject?.canvas;
  const drafts = canvas?.drafts ?? [];
  const deployProjects = canvas?.deployProjects ?? [];
  const positions = canvas?.positions ?? {};
  const selectedId = canvas?.selectedNodeId ?? null;
  const panelTabs = canvas?.panelTabs ?? {};

  const canvasRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const positionsRef = useRef(positions);
  positionsRef.current = positions;
  const panelWidthRef = useRef(PANEL_DEFAULT);
  const resizingPanelRef = useRef(false);
  const draggingRef = useRef(false);
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT);
  const [layoutWidth, setLayoutWidth] = useState(0);
  const pushCardsRafRef = useRef(0);
  const [panelDragPositions, setPanelDragPositions] = useState<Record<
    string,
    { x: number; y: number }
  > | null>(null);
  const [cardDragPos, setCardDragPos] = useState<{ id: string; x: number; y: number } | null>(
    null,
  );
  const cardDragPosRef = useRef<{ x: number; y: number } | null>(null);
  const [resizingPanel, setResizingPanel] = useState(false);
  const [dragging, setDragging] = useState<{ id: string; offsetX: number; offsetY: number } | null>(
    null,
  );
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [externalModal, setExternalModal] = useState<{ x: number; y: number } | null>(null);
  const [externalPath, setExternalPath] = useState("");
  const [serverPicker, setServerPicker] = useState<{ x: number; y: number } | null>(null);
  const [remoteHome, setRemoteHome] = useState("/home");
  const [deployActive, setDeployActive] = useState(false);
  const [createEngine, setCreateEngine] = useState<CreateEngine | null>(null);
  const [createPosition, setCreatePosition] = useState({ x: 120, y: 120 });
  const [createName, setCreateName] = useState("");
  const [createSudo, setCreateSudo] = useState("");
  const [creatingDb, setCreatingDb] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [renamingProjectId, setRenamingProjectId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [bindingsRefreshKey, setBindingsRefreshKey] = useState(0);
  const [importOpen, setImportOpen] = useState(false);
  const [promoteNotice, setPromoteNotice] = useState<string | null>(null);

  const { lines: deployLogLines, clear: clearDeployLog } = useDeployLog(deployActive);
  const { progress: uploadProgress, clear: clearUploadProgress } = useDeployUploadProgress(deployActive);

  const loading = deployLoading || dbLoading;
  const error = deployError ?? dbError;

  const visibleDbProjects = useMemo(() => {
    const ids = new Set(canvas?.dbProjectIds ?? []);
    return (dbWorkspace?.projects ?? []).filter((project) => ids.has(project.id));
  }, [canvas?.dbProjectIds, dbWorkspace?.projects]);

  const projectIds = useMemo(
    () => deployProjects.map((project) => deployCanvasNodeId(project)),
    [deployProjects],
  );

  const workspaceDbNames = useMemo(
    () => visibleDbProjects.map((project) => project.name),
    [visibleDbProjects],
  );

  const pm2StatusByServerApp = useMemo(() => {
    const map: Record<string, string | null | undefined> = {};
    if (!activeProject?.id) return map;
    for (const project of deployProjects) {
      const serverApp = deployServerAppName(activeProject.id, project.appName);
      const entry = resolveDeploymentEntry(project, overview, pm2Processes);
      map[serverApp] = entry.pm2Status;
    }
    return map;
  }, [activeProject?.id, deployProjects, overview, pm2Processes]);

  const { edges: canvasEdges } = useCanvasEnvBindings({
    workspaceProjectId: activeProject?.id ?? null,
    deployProjects,
    drafts,
    dbProjects: visibleDbProjects,
    pm2StatusByServerApp,
    refreshKey: bindingsRefreshKey,
  });

  const edgePositions = useMemo(() => {
    const resolve = (id: string, fallback: { x: number; y: number }) => {
      if (cardDragPos?.id === id) return { x: cardDragPos.x, y: cardDragPos.y };
      if (panelDragPositions?.[id]) return panelDragPositions[id];
      return positions[id] ?? fallback;
    };
    const map: Record<string, { x: number; y: number }> = {};
    for (const draft of drafts) {
      map[draft.id] = resolve(draft.id, { x: draft.canvasX, y: draft.canvasY });
    }
    deployProjects.forEach((project, index) => {
      const nodeId = deployCanvasNodeId(project);
      map[nodeId] = resolve(nodeId, {
        x: 40 + (index % 4) * 230,
        y: 40 + Math.floor(index / 4) * 120,
      });
    });
    for (const project of visibleDbProjects) {
      const nodeId = dbNodeId(project.id);
      map[nodeId] = resolve(nodeId, { x: project.canvasX, y: project.canvasY });
    }
    return map;
  }, [
    drafts,
    deployProjects,
    visibleDbProjects,
    positions,
    cardDragPos,
    panelDragPositions,
  ]);

  const resolveServerAppName = useCallback(
    (displayName: string) => {
      if (!activeProject?.id) return displayName.trim().toLowerCase();
      return deployServerAppName(activeProject.id, displayName);
    },
    [activeProject?.id],
  );

  const validateDisplayAppName = useCallback(
    (displayName: string, context?: { draftId?: string; deployNodeId?: string }) => {
      if (!canvas) return null;
      const trimmed = displayName.trim();
      if (!trimmed) return "App name is required.";
      if (trimmed.length > 48) return "App name must be 48 characters or fewer.";
      if (!/^[a-zA-Z0-9-]+$/.test(trimmed)) {
        return "Use letters, numbers, and hyphens only.";
      }
      if (isServiceNameTaken(trimmed, canvas, workspaceDbNames, context)) {
        return "This name is already used in this project.";
      }
      return null;
    },
    [canvas, workspaceDbNames],
  );

  const allNodeIds = useMemo(
    () => [
      ...drafts.map((draft) => draft.id),
      ...projectIds,
      ...visibleDbProjects.map((project) => dbNodeId(project.id)),
    ],
    [drafts, projectIds, visibleDbProjects],
  );

  const allNodeIdsRef = useRef(allNodeIds);
  allNodeIdsRef.current = allNodeIds;
  const projectIdsRef = useRef(projectIds);
  projectIdsRef.current = projectIds;
  const visibleDbProjectsRef = useRef(visibleDbProjects);
  visibleDbProjectsRef.current = visibleDbProjects;

  const refreshDbRef = useRef(refreshDb);
  refreshDbRef.current = refreshDb;

  useEffect(() => {
    if (!workspaceReady || !activeProject?.id || !canvas?.dbProjectIds.length) return;
    let cancelled = false;
    const ids = canvas.dbProjectIds;
    void (async () => {
      try {
        await claimDbProjectsForWorkspaceRequest({
          workspaceProjectId: activeProject.id,
          ids,
        });
      } catch {
        // Legacy claim is best-effort; load still returns canvas-linked rows.
      }
      if (!cancelled) {
        await refreshDbRef.current();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceReady, activeProject?.id, canvas?.dbProjectIds.join("\0")]);

  const canvasDeploySlugs = useMemo(() => {
    const set = new Set<string>();
    for (const project of deployProjects) {
      set.add(project.serverAppName ?? project.appName);
    }
    return set;
  }, [deployProjects]);

  /** All deploy slugs already known in this Mesh app (any workspace project canvas). */
  const knownDeploySlugs = useMemo(() => {
    const set = new Set<string>();
    for (const project of store?.projects ?? []) {
      for (const deploy of project.canvas.deployProjects) {
        set.add(deploy.serverAppName ?? deploy.appName);
      }
    }
    return set;
  }, [store?.projects]);

  const patchCanvas = useCallback(
    (updater: (current: WorkspaceCanvasState) => WorkspaceCanvasState) => {
      updateActiveCanvas(updater);
    },
    [updateActiveCanvas],
  );

  // Promote drafts to live canvas nodes when their mesh PM2 process is online
  // (e.g. started from the project Terminal after a local upload).
  useEffect(() => {
    if (!workspaceReady || !activeProject?.id || !overview || drafts.length === 0) return;

    const promotions: Array<{ draftId: string; project: DeployCanvasProject }> = [];
    for (const draft of drafts) {
      const slugs = draftCandidateSlugs(draft, activeProject.id);
      if (slugs.length === 0) continue;
      const entry = overview.deployments.find((item) => slugs.includes(item.appName));
      if (!entry) continue;
      const live =
        isPm2Live(entry.pm2Status) ||
        isPm2Live(pm2Processes?.find((process) => process.name === entry.pm2Name)?.status);
      if (!live) continue;
      if (canvasDeploySlugs.has(entry.appName)) continue;
      promotions.push({
        draftId: draft.id,
        project: canvasProjectFromDraft(draft, entry.appName),
      });
    }

    if (promotions.length === 0) return;

    patchCanvas((current) => {
      let next = { ...current };
      for (const { draftId, project } of promotions) {
        const nodeId = deployCanvasNodeId(project);
        const pos = next.positions[draftId];
        const nextPositions = { ...next.positions };
        if (pos) {
          nextPositions[nodeId] = pos;
          delete nextPositions[draftId];
        }
        const savedTab = (next.panelTabs ?? {})[draftId];
        const nextTabs = { ...(next.panelTabs ?? {}) };
        if (savedTab) {
          nextTabs[nodeId] = savedTab;
          delete nextTabs[draftId];
        }
        next = {
          ...next,
          positions: nextPositions,
          panelTabs: nextTabs,
          drafts: next.drafts.filter((item) => item.id !== draftId),
          deployProjects: [
            ...next.deployProjects.filter((item) => deployCanvasNodeId(item) !== nodeId),
            project,
          ],
          selectedNodeId: nodeId,
        };
      }
      return next;
    });

    const names = promotions.map((item) => item.project.appName).join(", ");
    setPromoteNotice(`Live on server — promoted ${names} to the canvas.`);
    window.setTimeout(() => setPromoteNotice(null), 4000);
    void refreshDeploy();
  }, [
    workspaceReady,
    activeProject?.id,
    overview,
    drafts,
    pm2Processes,
    canvasDeploySlugs,
    patchCanvas,
    refreshDeploy,
  ]);

  const handleImportDeployments = useCallback(
    (entries: DeploymentEntry[]) => {
      if (entries.length === 0) return;
      patchCanvas((current) => {
        const nextPositions = { ...current.positions };
        const nextProjects = [...current.deployProjects];
        entries.forEach((entry, index) => {
          const project = canvasProjectFromEntry(entry);
          const nodeId = deployCanvasNodeId(project);
          if (nextProjects.some((item) => deployCanvasNodeId(item) === nodeId)) return;
          nextProjects.push(project);
          if (!nextPositions[nodeId]) {
            nextPositions[nodeId] = {
              x: 40 + ((nextProjects.length + index) % 4) * 230,
              y: 40 + Math.floor((nextProjects.length + index) / 4) * 120,
            };
          }
        });
        return {
          ...current,
          positions: nextPositions,
          deployProjects: nextProjects,
        };
      });
      void refreshDeploy();
    },
    [patchCanvas, refreshDeploy],
  );

  const handleImportDbIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      patchCanvas((current) => {
        const nextIds = [...current.dbProjectIds];
        const nextPositions = { ...current.positions };
        ids.forEach((id, index) => {
          if (!nextIds.includes(id)) nextIds.push(id);
          const nodeId = dbNodeId(id);
          if (!nextPositions[nodeId]) {
            nextPositions[nodeId] = {
              x: 80 + (index % 3) * 240,
              y: 220 + Math.floor(index / 3) * 130,
            };
          }
        });
        return {
          ...current,
          dbProjectIds: nextIds,
          positions: nextPositions,
        };
      });
      void refreshDb();
    },
    [patchCanvas, refreshDb],
  );

  useEffect(() => {
    draggingRef.current = dragging !== null;
  }, [dragging]);

  const displayPanelWidth = useMemo(() => {
    if (layoutWidth <= 0) return panelWidth;
    return clampPanelWidth(panelWidth, layoutWidth);
  }, [panelWidth, layoutWidth]);

  useEffect(() => {
    const saved = activeProject?.canvas?.panelWidth ?? PANEL_DEFAULT;
    const layoutW = layoutRef.current?.clientWidth ?? 0;
    const clamped = layoutW > 0 ? clampPanelWidth(saved, layoutW) : saved;
    setPanelWidth(clamped);
    panelWidthRef.current = clamped;
    setPanelDragPositions(null);
    setCardDragPos(null);
    cardDragPosRef.current = null;
    setDragging(null);
    setResizingPanel(false);
  }, [activeProject?.id]);

  useEffect(() => {
    panelWidthRef.current = panelWidth;
  }, [panelWidth]);

  useEffect(() => {
    resizingPanelRef.current = resizingPanel;
  }, [resizingPanel]);

  useEffect(() => {
    if (layoutWidth <= 0 || resizingPanel) return;
    const clamped = clampPanelWidth(panelWidthRef.current, layoutWidth);
    if (Math.abs(clamped - panelWidthRef.current) <= 0.5) return;
    panelWidthRef.current = clamped;
    setPanelWidth(clamped);
  }, [layoutWidth, resizingPanel]);

  useEffect(() => {
    if (resizingPanel || !workspaceReady) return;
    const timer = window.setTimeout(() => {
      patchCanvas((current) => {
        const nextWidth = panelWidthRef.current;
        if (current.panelWidth === nextWidth) return current;
        return { ...current, panelWidth: nextWidth };
      });
    }, 400);
    return () => window.clearTimeout(timer);
  }, [panelWidth, resizingPanel, workspaceReady, patchCanvas]);

  const pushCardsIntoCanvas = useCallback(() => {
    if (!selectedId || !canvasRef.current || !workspaceReady) return;
    if (resizingPanelRef.current || draggingRef.current) return;
    const canvasWidth = canvasRef.current.clientWidth;
    const nodeIds = allNodeIdsRef.current;
    const ids = projectIdsRef.current;
    const dbProjects = visibleDbProjectsRef.current;
    patchCanvas((current) => {
      const nextPositions = pushCards(
        nodeIds,
        current.positions,
        (id) => {
          const draft = current.drafts.find((item) => item.id === id);
          if (draft) return { x: draft.canvasX, y: draft.canvasY };
          const dbId = parseDbNodeId(id);
          if (dbId) {
            const dbProject = dbProjects.find((item) => item.id === dbId);
            if (dbProject) return { x: dbProject.canvasX, y: dbProject.canvasY };
          }
          const saved = current.positions[id];
          if (saved) return saved;
          const index = ids.indexOf(id);
          return { x: 40 + (index % 4) * 230, y: 40 + Math.floor(index / 4) * 120 };
        },
        canvasWidth,
      );
      if (nextPositions === current.positions) return current;
      return { ...current, positions: nextPositions };
    });
  }, [selectedId, workspaceReady, patchCanvas]);

  const setSelectedId = useCallback(
    (nodeId: string | null) => {
      if (nodeId && layoutWidth > 0) {
        const clamped = clampPanelWidth(panelWidthRef.current, layoutWidth);
        if (Math.abs(clamped - panelWidthRef.current) > 0.5) {
          panelWidthRef.current = clamped;
          setPanelWidth(clamped);
        }
      }
      patchCanvas((current) => {
        if (current.selectedNodeId === nodeId) return current;
        return { ...current, selectedNodeId: nodeId };
      });
    },
    [patchCanvas, layoutWidth],
  );

  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout || !workspaceReady) return;

    const syncLayoutWidth = () => {
      const width = layout.clientWidth;
      setLayoutWidth((current) => (current === width ? current : width));
    };

    const schedulePushCards = () => {
      if (resizingPanelRef.current || draggingRef.current) return;
      if (pushCardsRafRef.current) return;
      pushCardsRafRef.current = window.requestAnimationFrame(() => {
        pushCardsRafRef.current = 0;
        pushCardsIntoCanvas();
      });
    };

    const observer = new ResizeObserver(() => {
      if (resizingPanelRef.current) return;
      syncLayoutWidth();
      schedulePushCards();
    });

    observer.observe(layout);
    const canvasEl = canvasRef.current;
    if (canvasEl) observer.observe(canvasEl);
    syncLayoutWidth();

    return () => {
      observer.disconnect();
      if (pushCardsRafRef.current) {
        window.cancelAnimationFrame(pushCardsRafRef.current);
        pushCardsRafRef.current = 0;
      }
    };
  }, [isConnected, workspaceReady, pushCardsIntoCanvas]);

  useEffect(() => {
    if (resizingPanel || !workspaceReady) return;
    pushCardsIntoCanvas();
  }, [allNodeIds.length, displayPanelWidth, selectedId, workspaceReady, resizingPanel, pushCardsIntoCanvas]);

  useEffect(() => {
    if (!dragging) return;
    const dragId = dragging.id;
    const onMove = (event: MouseEvent) => {
      const canvasEl = canvasRef.current;
      if (!canvasEl) return;
      const rect = canvasEl.getBoundingClientRect();
      const maxX = maxCardX(rect.width);
      const x = Math.max(
        CANVAS_PADDING,
        Math.min(event.clientX - rect.left - dragging.offsetX, maxX),
      );
      const y = Math.max(
        CANVAS_PADDING,
        Math.min(event.clientY - rect.top - dragging.offsetY, rect.height - 88),
      );
      cardDragPosRef.current = { x, y };
      setCardDragPos({ id: dragId, x, y });
    };
    const onUp = () => {
      const pos = cardDragPosRef.current;
      setDragging(null);
      setCardDragPos(null);
      cardDragPosRef.current = null;
      if (!pos) return;
      patchCanvas((current) => ({
        ...current,
        positions: { ...current.positions, [dragId]: pos },
      }));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging, patchCanvas]);

  useEffect(() => {
    if (!resizingPanel) return;
    let pendingWidth = panelWidthRef.current;
    let pendingPositions: Record<string, { x: number; y: number }> | null = null;
    let rafId = 0;
    let latestClientX = 0;

    const applyResize = () => {
      rafId = 0;
      const layout = layoutRef.current;
      const canvasEl = canvasRef.current;
      if (!layout || !canvasEl) return;
      const layoutRect = layout.getBoundingClientRect();
      pendingWidth = clampPanelWidth(layoutRect.right - latestClientX, layoutRect.width);
      pendingPositions = pushCards(
        allNodeIdsRef.current,
        positionsRef.current,
        (id) => positionsRef.current[id] ?? { x: CANVAS_PADDING, y: CANVAS_PADDING },
        canvasEl.clientWidth,
      );
      panelWidthRef.current = pendingWidth;
      setPanelWidth(pendingWidth);
      setPanelDragPositions(pendingPositions);
    };

    const onMove = (event: MouseEvent) => {
      latestClientX = event.clientX;
      if (!rafId) {
        rafId = window.requestAnimationFrame(applyResize);
      }
    };

    const onUp = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
        applyResize();
      }
      setResizingPanel(false);
      setPanelDragPositions(null);
      patchCanvas((current) => ({
        ...current,
        panelWidth: pendingWidth,
        positions: pendingPositions ?? current.positions,
      }));
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (rafId) window.cancelAnimationFrame(rafId);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [resizingPanel, patchCanvas]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-workspace-context-menu]")) return;
      setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu]);

  const deploySelection: DeploySelection | null = useMemo(() => {
    if (!selectedId || selectedId.startsWith("db:")) return null;
    const draft = drafts.find((item) => item.id === selectedId);
    if (draft) return { kind: "draft", draft };
    const project = deployProjects.find((item) => deployCanvasNodeId(item) === selectedId);
    if (project) {
      return {
        kind: "deployment",
        project,
        entry: resolveDeploymentEntry(project, overview, pm2Processes),
      };
    }
    return null;
  }, [selectedId, drafts, deployProjects, overview, pm2Processes]);

  const selectedDbProject = useMemo(() => {
    if (!selectedId) return null;
    const backendId = parseDbNodeId(selectedId);
    if (!backendId) return null;
    return visibleDbProjects.find((project) => project.id === backendId) ?? null;
  }, [selectedId, visibleDbProjects]);

  const activePanelTab: DeployPanelTab = selectedId
    ? (panelTabs[selectedId] ?? "config")
    : "config";

  const handleDraftChange = useCallback(
    (draft: DeployDraft) => {
      patchCanvas((current) => ({
        ...current,
        drafts: current.drafts.map((item) => (item.id === draft.id ? draft : item)),
      }));
    },
    [patchCanvas],
  );

  const setActivePanelTab = useCallback(
    (tab: DeployPanelTab) => {
      patchCanvas((current) => {
        if (!selectedId) return current;
        return { ...current, panelTabs: { ...current.panelTabs, [selectedId]: tab } };
      });
    },
    [patchCanvas, selectedId],
  );

  function getPosition(id: string, fallback: { x: number; y: number }) {
    if (cardDragPos?.id === id) return { x: cardDragPos.x, y: cardDragPos.y };
    if (panelDragPositions?.[id]) return panelDragPositions[id];
    return positions[id] ?? fallback;
  }

  function beginDrag(event: React.MouseEvent, id: string, position: { x: number; y: number }) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    setDragging({
      id,
      offsetX: event.clientX - rect.left - position.x,
      offsetY: event.clientY - rect.top - position.y,
    });
    setSelectedId(id);
  }

  function addDraft(draft: DeployDraft) {
    patchCanvas((current) => ({
      ...current,
      drafts: [...current.drafts, draft],
      positions: { ...current.positions, [draft.id]: { x: draft.canvasX, y: draft.canvasY } },
      selectedNodeId: draft.id,
    }));
  }

  function handleCanvasContextMenu(event: React.MouseEvent) {
    if ((event.target as HTMLElement).closest("[data-canvas-node]")) return;
    event.preventDefault();
    const canvasEl = canvasRef.current;
    if (!canvasEl) return;
    const rect = canvasEl.getBoundingClientRect();
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      canvasX: event.clientX - rect.left,
      canvasY: event.clientY - rect.top,
    });
  }

  async function pickLocalFolder(sourceType: "local" | "external", canvasX: number, canvasY: number) {
    const selected = await open({
      directory: true,
      multiple: false,
      title: sourceType === "local" ? "Choose local project folder" : "Choose external codebase folder",
    });
    if (!selected || typeof selected !== "string") return;
    const name = selected.split(/[/\\]/).pop() ?? "app";
    addDraft(createDraft(sourceType, canvasX, canvasY, { appName: name, localPath: selected }));
  }

  function openDeployCreate(sourceType: DeploySourceType) {
    if (!contextMenu) return;
    const { canvasX, canvasY } = contextMenu;
    setContextMenu(null);
    if (sourceType === "github") {
      addDraft(createDraft("github", canvasX, canvasY));
      return;
    }
    if (sourceType === "local") {
      void pickLocalFolder("local", canvasX, canvasY);
      return;
    }
    if (sourceType === "external") {
      setExternalModal({ x: canvasX, y: canvasY });
      setExternalPath("");
      return;
    }
    if (sourceType === "server") {
      void (async () => {
        try {
          const home = await invoke<string>("get_remote_home");
          setRemoteHome(home || "/home");
        } catch {
          setRemoteHome("/home");
        }
        setServerPicker({ x: canvasX, y: canvasY });
      })();
    }
  }

  function openDbCreate(engine: CreateEngine) {
    if (contextMenu) {
      setCreatePosition({ x: contextMenu.canvasX, y: contextMenu.canvasY });
    }
    const existing = canvas
      ? [...collectWorkspaceServiceNames(canvas, workspaceDbNames)]
      : workspaceDbNames;
    setCreateEngine(engine);
    setCreateName(generateDbName(engine, [...existing]));
    setCreateSudo("");
    setCreateError(null);
    setContextMenu(null);
  }

  function confirmDeleteWorkspaceProject(projectId: string, projectName: string) {
    const isActive = projectId === activeProject?.id;
    const dbCount = isActive
      ? (dbWorkspace?.projects.length ?? canvas?.dbProjectIds.length ?? 0)
      : 0;
    const deployCount = isActive ? deployProjects.length : 0;
    const details = [
      dbCount > 0 ? `${dbCount} database(s) on the server` : null,
      deployCount > 0 ? `${deployCount} deploy node(s) on the canvas` : null,
    ]
      .filter(Boolean)
      .join("; ");

    const warning = details
      ? ` Server resources are not deleted automatically (${details}). Delete databases and deployments separately first if needed.`
      : " This removes the workspace canvas only.";

    if (
      !window.confirm(`Remove workspace project "${projectName}"?${warning} Continue?`)
    ) {
      return;
    }
    deleteProject(projectId);
  }

  async function handleCreateDb() {
    if (!createEngine || !activeProject?.id || !canvas) return;
    const name = createName.trim();
    if (name.length < 2) {
      setCreateError("Name must be at least 2 characters.");
      return;
    }
    if (isServiceNameTaken(name, canvas, workspaceDbNames)) {
      setCreateError("This name is already used in this project.");
      return;
    }
    setCreatingDb(true);
    setCreateError(null);
    try {
      const detail = await createDbProjectRequest({
        workspaceProjectId: activeProject.id,
        name,
        engine: createEngine,
        canvasX: createPosition.x,
        canvasY: createPosition.y,
        sudoPassword: createSudo || undefined,
      });
      const nodeId = dbNodeId(detail.project.id);
      patchCanvas((current) => ({
        ...current,
        dbProjectIds: current.dbProjectIds.includes(detail.project.id)
          ? current.dbProjectIds
          : [...current.dbProjectIds, detail.project.id],
        positions: {
          ...current.positions,
          [nodeId]: { x: createPosition.x, y: createPosition.y },
        },
        selectedNodeId: nodeId,
      }));
      setCreateEngine(null);
      await refreshDb();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreatingDb(false);
    }
  }

  const handleDeployComplete = useCallback(
    async (
      result: DeployResult,
      context?: { draftId: string; project: (typeof deployProjects)[number] },
    ) => {
      clearUploadProgress();
      if (context?.draftId && result.success) {
        const { draftId, project } = context;
        const nodeId = deployCanvasNodeId(project);
        patchCanvas((current) => {
          const pos = current.positions[draftId];
          const nextPositions = { ...current.positions };
          if (pos) {
            nextPositions[nodeId] = pos;
            delete nextPositions[draftId];
          }
          const savedTab = (current.panelTabs ?? {})[draftId];
          const nextTabs = { ...(current.panelTabs ?? {}) };
          if (savedTab) {
            nextTabs[nodeId] = savedTab;
            delete nextTabs[draftId];
          }
          return {
            ...current,
            positions: nextPositions,
            panelTabs: nextTabs,
            drafts: current.drafts.filter((item) => item.id !== draftId),
            deployProjects: [
              ...current.deployProjects.filter((item) => deployCanvasNodeId(item) !== nodeId),
              project,
            ],
            selectedNodeId: nodeId,
          };
        });
      } else if (result.success && result.appName) {
        setSelectedId(result.appName);
      }
      if (result.success) {
        setBindingsRefreshKey((key) => key + 1);
      }
      await refreshDeploy();
    },
    [clearUploadProgress, patchCanvas, refreshDeploy, setSelectedId],
  );

  const serviceCount =
    drafts.length + deployProjects.length + visibleDbProjects.length;

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-6">
      {!workspaceReady ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex items-center gap-2 text-[12px] text-neutral-400">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading workspace…
          </div>
        </div>
      ) : !isConnected ? (
        <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.02] px-6 py-12 text-center">
          <div>
            <Layers className="mx-auto h-8 w-8 text-neutral-600" />
            <p className="mt-3 text-[13px] font-medium text-neutral-300">
              Connect to a server in Settings
            </p>
            <p className="mt-1 text-[12px] text-neutral-500">
              Organize deployments and databases in Railway-style projects.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <header className="flex shrink-0 flex-col gap-3 border-b border-white/[0.06] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              {(store?.projects ?? []).map((project) => {
                const active = project.id === activeProject?.id;
                return (
                  <div key={project.id} className="group flex items-center">
                    {renamingProjectId === project.id ? (
                      <input
                        autoFocus
                        value={renameValue}
                        onChange={(event) => setRenameValue(event.target.value)}
                        onBlur={() => {
                          renameProject(project.id, renameValue);
                          setRenamingProjectId(null);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            renameProject(project.id, renameValue);
                            setRenamingProjectId(null);
                          }
                          if (event.key === "Escape") setRenamingProjectId(null);
                        }}
                        className="h-8 w-36 rounded-lg border border-violet-400/40 bg-[#141416] px-2.5 text-[12px] text-white outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActiveProjectId(project.id)}
                        onDoubleClick={() => {
                          setRenamingProjectId(project.id);
                          setRenameValue(project.name);
                        }}
                        className={[
                          "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium transition-colors",
                          active
                            ? "bg-violet-500/15 text-violet-200 ring-1 ring-violet-400/30"
                            : "text-neutral-400 hover:bg-white/[0.04] hover:text-neutral-200",
                        ].join(" ")}
                      >
                        <Layers className="h-3.5 w-3.5" />
                        {project.name}
                      </button>
                    )}
                    {(store?.projects.length ?? 0) > 1 && active ? (
                      <button
                        type="button"
                        title="Remove project"
                        onClick={() => confirmDeleteWorkspaceProject(project.id, project.name)}
                        className="ml-0.5 rounded-md p-1 text-neutral-600 opacity-0 transition-opacity hover:bg-white/[0.06] hover:text-neutral-300 group-hover:opacity-100"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    ) : null}
                  </div>
                );
              })}
              <button
                type="button"
                onClick={createProject}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-dashed border-white/[0.12] text-neutral-400 hover:border-violet-400/40 hover:bg-violet-500/10 hover:text-violet-200"
                title="New project"
              >
                <Plus className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-6">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
                    Services
                  </p>
                  <div className="mt-1.5 flex items-center gap-4">
                    <span className="flex items-center gap-2 text-[11px] text-neutral-400">
                      PostgreSQL
                      <span
                        className={[
                          "h-1.5 w-1.5 rounded-full",
                          dbWorkspace?.postgresqlRunning ? "bg-emerald-400" : "bg-neutral-600",
                        ].join(" ")}
                      />
                    </span>
                    <span className="flex items-center gap-2 text-[11px] text-neutral-400">
                      Redis
                      <span
                        className={[
                          "h-1.5 w-1.5 rounded-full",
                          dbWorkspace?.redisRunning ? "bg-emerald-400" : "bg-neutral-600",
                        ].join(" ")}
                      />
                    </span>
                    {dbWorkspace &&
                    (!dbWorkspace.postgresqlRunning || !dbWorkspace.redisRunning) ? (
                      <button
                        type="button"
                        onClick={() => setPage("apps")}
                        className="text-[11px] font-medium text-violet-300 hover:text-violet-200"
                      >
                        Install on Apps →
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="h-10 w-px bg-white/[0.06]" />
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
                    Canvas
                  </p>
                  <div className="mt-0.5 flex items-baseline gap-2">
                    <p className="text-[22px] font-semibold tabular-nums leading-none text-white">
                      {serviceCount}
                    </p>
                    <p className="text-[11px] text-neutral-500">services in {activeProject?.name}</p>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/25 bg-violet-500/10 px-3 py-1.5 text-[12px] font-medium text-violet-200 hover:bg-violet-500/15"
              >
                <Server className="h-3.5 w-3.5" />
                Import from server
              </button>
              <button
                type="button"
                onClick={() => {
                  void refreshDeploy();
                  void refreshDb();
                }}
                disabled={loading}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-[12px] font-medium text-neutral-300 hover:bg-white/[0.04] disabled:opacity-50"
              >
                <RefreshCw className={["h-3.5 w-3.5", loading ? "animate-spin" : ""].join(" ")} />
                Refresh
              </button>
            </div>
          </header>

          {error ? (
            <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-[12px] text-red-300">
              {error}
            </p>
          ) : null}

          <div
            key={activeProject?.id}
            className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#0d0d0f]"
          >
            <div ref={layoutRef} className="flex min-h-0 flex-1">
              <div
                ref={canvasRef}
                className="relative min-h-[360px] min-w-0 flex-1 overflow-hidden"
                onContextMenu={handleCanvasContextMenu}
                onClick={() => setSelectedId(null)}
              >
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 opacity-40"
                  style={{
                    backgroundImage:
                      "radial-gradient(circle at 1px 1px, rgba(255,255,255,0.07) 1px, transparent 0)",
                    backgroundSize: "20px 20px",
                  }}
                />

                {loading && !overview && !dbWorkspace ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="flex items-center gap-2 text-[12px] text-neutral-400">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading workspace…
                    </div>
                  </div>
                ) : null}

                <CanvasConnectionLayer edges={canvasEdges} positions={edgePositions} />

                {drafts.map((draft) => {
                  const position = getPosition(draft.id, { x: draft.canvasX, y: draft.canvasY });
                  return (
                    <div key={draft.id} data-canvas-node>
                      <DeployNode
                        title={draft.appName || "New deployment"}
                        subtitle={
                          draft.sourceType === "github"
                            ? "GitHub"
                            : draft.sourceType === "server"
                              ? "Server folder"
                              : draft.sourceType === "external"
                                ? "External upload"
                                : "Local upload"
                        }
                        sourceType={draft.sourceType}
                        selected={selectedId === draft.id}
                        draft
                        position={position}
                        onSelect={() => setSelectedId(draft.id)}
                        onMouseDown={(event) => beginDrag(event, draft.id, position)}
                      />
                    </div>
                  );
                })}

                {deployProjects.map((project, index) => {
                  const nodeId = deployCanvasNodeId(project);
                  const entry = resolveDeploymentEntry(project, overview, pm2Processes);
                  const position = getPosition(nodeId, {
                    x: 40 + (index % 4) * 230,
                    y: 40 + Math.floor(index / 4) * 120,
                  });
                  return (
                    <div key={nodeId} data-canvas-node>
                      <DeployNode
                        title={project.appName}
                        subtitle={entry.repoUrl ?? entry.sourcePath ?? project.sourceLabel}
                        sourceType={project.sourceType}
                        selected={selectedId === nodeId}
                        runtimeStatus={deployRuntimeStatus(entry.pm2Status)}
                        position={position}
                        onSelect={() => setSelectedId(nodeId)}
                        onMouseDown={(event) => beginDrag(event, nodeId, position)}
                      />
                    </div>
                  );
                })}

                {visibleDbProjects.map((project) => {
                  const nodeId = dbNodeId(project.id);
                  const position = getPosition(nodeId, { x: project.canvasX, y: project.canvasY });
                  return (
                    <div key={project.id} data-canvas-node>
                      <DatabaseNode
                        project={project}
                        selected={selectedId === nodeId}
                        position={position}
                        onSelect={() => setSelectedId(nodeId)}
                        onMouseDown={(event) => beginDrag(event, nodeId, position)}
                      />
                    </div>
                  );
                })}

                {!loading && serviceCount === 0 ? (
                  <div className="absolute inset-0 flex items-center justify-center">
                    <div className="pointer-events-auto text-center">
                      <p className="text-[13px] font-medium text-neutral-400">Empty project</p>
                      <p className="mt-1 text-[11px] text-neutral-600">
                        Right-click to add deployments, PostgreSQL, or Redis — or import what is
                        already running on this server.
                      </p>
                      <button
                        type="button"
                        onClick={() => setImportOpen(true)}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.04] px-3 py-1.5 text-[12px] font-medium text-neutral-200 hover:bg-white/[0.07]"
                      >
                        <Server className="h-3.5 w-3.5" />
                        Import from server
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {selectedId ? (
                <>
                  <PanelResizeHandle
                    active={resizingPanel}
                    onStart={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setResizingPanel(true);
                    }}
                  />
                  <div
                    style={{ width: displayPanelWidth, maxWidth: `${PANEL_MAX_RATIO * 100}%` }}
                    className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-white/[0.04] bg-[#0d0d0f]/50 transition-none"
                  >
                    {deploySelection ? (
                      <DeployProjectPanel
                        selection={deploySelection}
                        selectionId={selectedId!}
                        serverHost={overview?.serverHost ?? null}
                        workspaceProjectId={activeProject?.id ?? null}
                        tab={activePanelTab}
                        onTabChange={setActivePanelTab}
                        logLines={deployLogLines}
                        deployActive={deployActive}
                        uploadProgress={uploadProgress}
                        resolveServerAppName={resolveServerAppName}
                        validateDisplayAppName={validateDisplayAppName}
                        onClose={() => setSelectedId(null)}
                        onDraftChange={handleDraftChange}
                        onDraftRemove={(id) => {
                          patchCanvas((current) => {
                            const nextPositions = { ...current.positions };
                            delete nextPositions[id];
                            const nextTabs = { ...current.panelTabs };
                            delete nextTabs[id];
                            return {
                              ...current,
                              drafts: current.drafts.filter((item) => item.id !== id),
                              positions: nextPositions,
                              panelTabs: nextTabs,
                              selectedNodeId:
                                current.selectedNodeId === id ? null : current.selectedNodeId,
                            };
                          });
                        }}
                        onDeployed={(result) => {
                          void handleDeployComplete(result);
                        }}
                        onDeployComplete={(result, context) => {
                          void handleDeployComplete(result, context);
                        }}
                        onDeployStart={() => {
                          setDeployActive(true);
                          clearDeployLog();
                          clearUploadProgress();
                        }}
                        onDeployFinish={() => setDeployActive(false)}
                        onDeleted={(nodeId) => {
                          patchCanvas((current) => {
                            const nextPositions = { ...current.positions };
                            delete nextPositions[nodeId];
                            const nextTabs = { ...current.panelTabs };
                            delete nextTabs[nodeId];
                            return {
                              ...current,
                              deployProjects: current.deployProjects.filter(
                                (project) => deployCanvasNodeId(project) !== nodeId,
                              ),
                              positions: nextPositions,
                              panelTabs: nextTabs,
                              selectedNodeId:
                                current.selectedNodeId === nodeId ? null : current.selectedNodeId,
                            };
                          });
                          void refreshDeploy();
                        }}
                      />
                    ) : selectedDbProject ? (
                      <DatabaseProjectPanel
                        project={selectedDbProject}
                        onClose={() => setSelectedId(null)}
                        onDeleted={() => {
                          const nodeId = dbNodeId(selectedDbProject.id);
                          patchCanvas((current) => ({
                            ...current,
                            dbProjectIds: current.dbProjectIds.filter(
                              (id) => id !== selectedDbProject.id,
                            ),
                            positions: Object.fromEntries(
                              Object.entries(current.positions).filter(([key]) => key !== nodeId),
                            ),
                            selectedNodeId: null,
                          }));
                          void refreshDb();
                        }}
                      />
                    ) : (
                      <div className="flex flex-1 items-center justify-center">
                        <Loader2 className="h-4 w-4 animate-spin text-neutral-500" />
                      </div>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {contextMenu ? (
        <div
          data-workspace-context-menu
          className="fixed z-50 min-w-[240px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#1a1a1c] py-1 shadow-[0_16px_48px_rgba(0,0,0,0.5)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
            Deployment
          </p>
          <button
            type="button"
            onClick={() => openDeployCreate("github")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <GitBranch className="h-3.5 w-3.5" />
            GitHub repository
          </button>
          <button
            type="button"
            onClick={() => openDeployCreate("local")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <HardDrive className="h-3.5 w-3.5 text-sky-300" />
            Local folder
          </button>
          <button
            type="button"
            onClick={() => openDeployCreate("external")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <Upload className="h-3.5 w-3.5 text-violet-300" />
            External upload
          </button>
          <button
            type="button"
            onClick={() => openDeployCreate("server")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <FolderInput className="h-3.5 w-3.5 text-amber-300" />
            Server folder
          </button>

          <div className="my-1 border-t border-white/[0.06]" />

          <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
            Database
          </p>
          <button
            type="button"
            onClick={() => openDbCreate("postgresql")}
            disabled={!dbWorkspace?.postgresqlRunning}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40"
          >
            <Database className="h-3.5 w-3.5 text-[#6cb2eb]" />
            PostgreSQL
          </button>
          <button
            type="button"
            onClick={() => openDbCreate("redis")}
            disabled={!dbWorkspace?.redisRunning}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40"
          >
            <Database className="h-3.5 w-3.5 text-[#f87171]" />
            Redis
          </button>
        </div>
      ) : null}

      <Modal
        open={createEngine !== null}
        title={createEngine === "postgresql" ? "New PostgreSQL" : "New Redis"}
        description="Creates an isolated database for this project on your server."
        onClose={() => setCreateEngine(null)}
      >
        <div className="space-y-4 pb-1">
          <div>
            <label className="text-[11px] font-medium text-neutral-400">Name</label>
            <input
              autoFocus
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3.5 py-2.5 text-[12px] text-white outline-none focus:border-white/[0.18]"
            />
          </div>
          <div>
            <label className="text-[11px] font-medium text-neutral-400">Sudo password (if required)</label>
            <input
              type="password"
              value={createSudo}
              onChange={(event) => setCreateSudo(event.target.value)}
              placeholder="Optional"
              className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3.5 py-2.5 text-[12px] text-white outline-none focus:border-white/[0.18]"
            />
          </div>
          {createError ? (
            <p className="text-[12px] text-red-300">{createError}</p>
          ) : null}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreateEngine(null)}
              className="rounded-xl border border-white/[0.08] px-4 py-2 text-[12px] font-semibold text-neutral-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={creatingDb}
              onClick={() => void handleCreateDb()}
              className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-[12px] font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
            >
              {creatingDb ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              Create
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        open={externalModal !== null}
        title="External codebase path"
        description="Paste or type the full folder path on this device."
        onClose={() => setExternalModal(null)}
      >
        <div className="space-y-4 pb-1">
          <input
            autoFocus
            value={externalPath}
            onChange={(event) => setExternalPath(event.target.value)}
            placeholder="D:\Projects\my-bot"
            className="w-full rounded-xl border border-white/[0.08] bg-[#0c0c0d] px-3.5 py-2.5 font-mono text-[12px] text-white outline-none focus:border-white/[0.18]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setExternalModal(null)}
              className="rounded-xl border border-white/[0.08] px-4 py-2 text-[12px] font-semibold text-neutral-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (!externalModal || !externalPath.trim()) return;
                const name = externalPath.trim().split(/[/\\]/).pop() ?? "app";
                addDraft(
                  createDraft("external", externalModal.x, externalModal.y, {
                    appName: name,
                    localPath: externalPath.trim(),
                  }),
                );
                setExternalModal(null);
              }}
              className="rounded-xl bg-violet-600 px-4 py-2 text-[12px] font-semibold text-white hover:bg-violet-500"
            >
              Continue
            </button>
          </div>
        </div>
      </Modal>

      <FolderPickerDialog
        open={serverPicker !== null}
        initialPath={remoteHome}
        onClose={() => setServerPicker(null)}
        onSelect={(path) => {
          if (!serverPicker) return;
          const name = path.split("/").filter(Boolean).pop() ?? "app";
          addDraft(
            createDraft("server", serverPicker.x, serverPicker.y, {
              appName: name,
              serverPath: path,
            }),
          );
        }}
      />

      {activeProject ? (
        <ImportFromServerModal
          open={importOpen}
          onClose={() => setImportOpen(false)}
          workspaceProjectId={activeProject.id}
          deployments={overview?.deployments ?? []}
          knownDeploySlugs={knownDeploySlugs}
          onImportDeployments={handleImportDeployments}
          onImportDbIds={handleImportDbIds}
        />
      ) : null}

      {promoteNotice ? (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-[80] -translate-x-1/2 rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2 text-[12px] text-emerald-100 shadow-lg backdrop-blur-md">
          {promoteNotice}
        </div>
      ) : null}
    </div>
  );
}
