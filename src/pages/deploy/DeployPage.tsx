import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Folder,
  FolderInput,
  GitBranch,
  HardDrive,
  Loader2,
  RefreshCw,
  Rocket,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FolderPickerDialog } from "../../components/ui/FolderPickerDialog";
import { Modal } from "../../components/ui/Modal";
import { useSshStore } from "../../hooks/useSshMonitor";
import { loadStoreValue, saveStoreValue, STORE_KEYS } from "../../lib/persistence";
import type {
  DeployCanvasLayout,
  DeployCanvasProject,
  DeployDraft,
  DeployPanelTab,
  DeployResult,
  DeployRuntimeStatus,
  DeploySelection,
  DeploySourceType,
} from "../../types/deploy";
import {
  deployRuntimeStatus,
  deployRuntimeStatusDotClass,
  deployRuntimeStatusLabel,
  normalizeDeployDrafts,
  resolveDeploymentEntry,
} from "../../types/deploy";
import { DeployProjectPanel } from "./DeployProjectPanel";
import { useDeployLog } from "./useDeployLog";
import { useDeployOverview } from "./useDeployOverview";
import { useDeployUploadProgress } from "./useDeployUploadProgress";

type ContextMenuState = {
  x: number;
  y: number;
  canvasX: number;
  canvasY: number;
};

const CARD_WIDTH = 210;
const PANEL_MIN = 360;
const PANEL_DEFAULT = 440;
const PANEL_MAX_RATIO = 0.82;
const CANVAS_PADDING = 16;

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function migrateProjectsFromLayout(saved: DeployCanvasLayout): DeployCanvasProject[] {
  if (saved.projects?.length) return saved.projects;

  const draftIds = new Set((saved.drafts ?? []).map((draft) => draft.id));
  return Object.keys(saved.positions ?? {})
    .filter((id) => !draftIds.has(id) && !isUuid(id))
    .map((appName) => ({
      appName,
      sourceType: "github" as DeploySourceType,
      sourceLabel: appName,
    }));
}

function clampPanelWidth(width: number, layoutWidth: number) {
  const max = layoutWidth * PANEL_MAX_RATIO;
  return Math.max(PANEL_MIN, Math.min(max, width));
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
      aria-label="Resize deploy panel"
      onMouseDown={onStart}
      className="group relative z-20 flex w-0 shrink-0 cursor-col-resize items-stretch justify-center"
    >
      <span className="absolute inset-y-0 -left-[5px] w-[10px]" aria-hidden />
      <span
        className={[
          "w-px transition-colors duration-150",
          active
            ? "bg-sky-400/70 shadow-[0_0_12px_rgba(56,189,248,0.35)]"
            : "bg-white/[0.08] group-hover:bg-white/20",
        ].join(" ")}
      />
    </div>
  );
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
    envRows: partial?.envRows ?? [
      { id: crypto.randomUUID(), key: "PORT", value: "8080" },
    ],
  };
}

export function DeployPage() {
  const { overview, loading, error, refresh, isConnected } = useDeployOverview();
  const pm2Processes = useSshStore((state) => state.snapshot.pm2?.processes ?? null);

  const canvasRef = useRef<HTMLDivElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const hydrated = useRef(false);

  const [drafts, setDrafts] = useState<DeployDraft[]>([]);
  const [projects, setProjects] = useState<DeployCanvasProject[]>([]);
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT);
  const [panelTabs, setPanelTabs] = useState<Record<string, DeployPanelTab>>({});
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

  const { lines: deployLogLines, clear: clearDeployLog } = useDeployLog(deployActive);
  const { progress: uploadProgress, clear: clearUploadProgress } = useDeployUploadProgress(deployActive);

  useEffect(() => {
    let cancelled = false;
    void loadStoreValue<DeployCanvasLayout>(STORE_KEYS.deployCanvas).then((saved) => {
      if (cancelled) {
        hydrated.current = true;
        return;
      }
      if (saved?.drafts) setDrafts(normalizeDeployDrafts(saved.drafts));
      if (saved?.positions) setPositions(saved.positions);
      if (saved) setProjects(migrateProjectsFromLayout(saved));
      if (saved?.panelWidth && saved.panelWidth >= PANEL_MIN) setPanelWidth(saved.panelWidth);
      if (saved?.selectedId) setSelectedId(saved.selectedId);
      if (saved?.panelTabs) setPanelTabs(saved.panelTabs);
      hydrated.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    const timer = window.setTimeout(() => {
      void saveStoreValue(STORE_KEYS.deployCanvas, {
        drafts,
        projects,
        positions,
        panelWidth,
        selectedId,
        panelTabs,
      } satisfies DeployCanvasLayout);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [drafts, projects, positions, panelWidth, selectedId, panelTabs]);

  useEffect(() => {
    const layout = layoutRef.current;
    if (!layout) return;
    const observer = new ResizeObserver(() => {
      setPanelWidth((current) => clampPanelWidth(current, layout.clientWidth));
    });
    observer.observe(layout);
    return () => observer.disconnect();
  }, [isConnected]);

  const projectIds = useMemo(() => projects.map((project) => project.appName), [projects]);

  useEffect(() => {
    if (!selectedId || !canvasRef.current) return;
    const canvasWidth = canvasRef.current.clientWidth;
    setPositions((current) =>
      pushCards(
        [selectedId, ...projectIds, ...drafts.map((draft) => draft.id)],
        current,
        (id) => {
          const draft = drafts.find((item) => item.id === id);
          if (draft) return { x: draft.canvasX, y: draft.canvasY };
          const saved = current[id];
          if (saved) return saved;
          const index = projectIds.indexOf(id);
          return { x: 40 + (index % 4) * 230, y: 40 + Math.floor(index / 4) * 120 };
        },
        canvasWidth,
      ),
    );
  }, [panelWidth, selectedId, projectIds, drafts]);

  useEffect(() => {
    if (!dragging) return;

    const onMove = (event: MouseEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const maxX = maxCardX(rect.width);
      const x = Math.max(
        CANVAS_PADDING,
        Math.min(event.clientX - rect.left - dragging.offsetX, maxX),
      );
      const y = Math.max(
        CANVAS_PADDING,
        Math.min(event.clientY - rect.top - dragging.offsetY, rect.height - 88),
      );
      setPositions((current) => ({ ...current, [dragging.id]: { x, y } }));
    };

    const onUp = () => setDragging(null);

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  useEffect(() => {
    if (!resizingPanel) return;

    const onMove = (event: MouseEvent) => {
      const layout = layoutRef.current;
      const canvas = canvasRef.current;
      if (!layout || !canvas) return;
      const layoutRect = layout.getBoundingClientRect();
      const nextWidth = clampPanelWidth(layoutRect.right - event.clientX, layoutRect.width);
      setPanelWidth(nextWidth);
      const ids = [...projectIds, ...drafts.map((draft) => draft.id)];
      setPositions((current) =>
        pushCards(
          ids,
          current,
          (id) => current[id] ?? { x: CANVAS_PADDING, y: CANVAS_PADDING },
          canvas.clientWidth,
        ),
      );
    };

    const onUp = () => setResizingPanel(false);

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [resizingPanel, projectIds, drafts]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-deploy-context-menu]")) return;
      setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu]);

  const selection: DeploySelection | null = useMemo(() => {
    if (!selectedId) return null;
    const draft = drafts.find((item) => item.id === selectedId);
    if (draft) return { kind: "draft", draft };
    const project = projects.find((item) => item.appName === selectedId);
    if (project) {
      return {
        kind: "deployment",
        project,
        entry: resolveDeploymentEntry(project, overview, pm2Processes),
      };
    }
    return null;
  }, [selectedId, drafts, projects, overview, pm2Processes]);

  const activePanelTab: DeployPanelTab = selectedId
    ? (panelTabs[selectedId] ?? "config")
    : "config";

  const handleDraftChange = useCallback((draft: DeployDraft) => {
    setDrafts((current) => current.map((item) => (item.id === draft.id ? draft : item)));
  }, []);

  const setActivePanelTab = useCallback(
    (tab: DeployPanelTab) => {
      setPanelTabs((current) => {
        if (!selectedId) return current;
        return { ...current, [selectedId]: tab };
      });
    },
    [selectedId],
  );

  function getPosition(id: string, fallback: { x: number; y: number }) {
    return positions[id] ?? fallback;
  }

  function beginDrag(event: React.MouseEvent, id: string, position: { x: number; y: number }) {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    setDragging({
      id,
      offsetX: event.clientX - rect.left - position.x,
      offsetY: event.clientY - rect.top - position.y,
    });
    setSelectedId(id);
  }

  function addDraft(draft: DeployDraft) {
    setDrafts((current) => [...current, draft]);
    setPositions((current) => ({
      ...current,
      [draft.id]: { x: draft.canvasX, y: draft.canvasY },
    }));
    setSelectedId(draft.id);
  }

  function handleCanvasContextMenu(event: React.MouseEvent) {
    if ((event.target as HTMLElement).closest("[data-deploy-node]")) return;
    event.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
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
    addDraft(
      createDraft(sourceType, canvasX, canvasY, {
        appName: name,
        localPath: selected,
      }),
    );
  }

  function openCreate(sourceType: DeploySourceType) {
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

  const handleDeployComplete = useCallback(
    async (
      result: DeployResult,
      context?: { draftId: string; project: DeployCanvasProject },
    ) => {
      clearUploadProgress();

      if (context?.draftId && result.success) {
        const { draftId, project } = context;
        setPositions((current) => {
          const pos = current[draftId];
          if (!pos) return current;
          const next = { ...current, [project.appName]: pos };
          delete next[draftId];
          return next;
        });
        setPanelTabs((current) => {
          const savedTab = current[draftId];
          if (!savedTab) return current;
          const next = { ...current, [project.appName]: savedTab };
          delete next[draftId];
          return next;
        });
        setDrafts((current) => current.filter((item) => item.id !== draftId));
        setProjects((current) => {
          const filtered = current.filter((item) => item.appName !== project.appName);
          return [...filtered, project];
        });
        setSelectedId(project.appName);
      } else if (result.success && result.appName) {
        setSelectedId(result.appName);
      }

      await refresh();
    },
    [refresh, clearUploadProgress],
  );

  function handleDeployStart() {
    setDeployActive(true);
    clearDeployLog();
    clearUploadProgress();
  }

  function handleDeployFinish() {
    setDeployActive(false);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-6">
      {!isConnected ? (
        <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.02] px-6 py-12 text-center">
          <div>
            <Rocket className="mx-auto h-8 w-8 text-neutral-600" />
            <p className="mt-3 text-[13px] font-medium text-neutral-300">
              Connect to a server in Settings
            </p>
            <p className="mt-1 text-[12px] text-neutral-500">
              Clone, upload, or run apps with PM2 on your server.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] pb-4">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
                Deploy workspace
              </p>
              <div className="mt-1 flex items-baseline gap-2">
                <p className="text-[22px] font-semibold tabular-nums leading-none text-white">
                  {projects.length + drafts.length}
                </p>
                <p className="text-[11px] text-neutral-500">projects on canvas</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refresh()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-[12px] font-medium text-neutral-300 hover:bg-white/[0.04] disabled:opacity-50"
            >
              <RefreshCw className={["h-3.5 w-3.5", loading ? "animate-spin" : ""].join(" ")} />
              Refresh
            </button>
          </div>

          {error ? (
            <p className="rounded-xl border border-red-500/20 bg-red-500/10 px-4 py-3 text-[12px] text-red-300">
              {error}
            </p>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#0d0d0f]">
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

                {loading && !overview ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="flex items-center gap-2 text-[12px] text-neutral-400">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading deployments…
                    </div>
                  </div>
                ) : null}

                {drafts.map((draft) => {
                  const position = getPosition(draft.id, { x: draft.canvasX, y: draft.canvasY });
                  return (
                    <div key={draft.id} data-deploy-node>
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

                {projects.map((project, index) => {
                  const entry = resolveDeploymentEntry(project, overview, pm2Processes);
                  const position = getPosition(project.appName, {
                    x: 40 + (index % 4) * 230,
                    y: 40 + Math.floor(index / 4) * 120,
                  });
                  return (
                    <div key={project.appName} data-deploy-node>
                      <DeployNode
                        title={project.appName}
                        subtitle={entry.repoUrl ?? entry.sourcePath ?? project.sourceLabel}
                        sourceType={project.sourceType}
                        selected={selectedId === project.appName}
                        runtimeStatus={deployRuntimeStatus(entry.pm2Status)}
                        position={position}
                        onSelect={() => setSelectedId(project.appName)}
                        onMouseDown={(event) => beginDrag(event, project.appName, position)}
                      />
                    </div>
                  );
                })}

                {!loading && drafts.length === 0 && projects.length === 0 ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="text-center">
                      <p className="text-[13px] font-medium text-neutral-400">Empty workspace</p>
                      <p className="mt-1 text-[11px] text-neutral-600">
                        Right-click to add GitHub, local, external, or server deployments
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>

              {selection ? (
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
                    style={{ width: panelWidth }}
                    className="flex min-h-0 shrink-0 flex-col overflow-hidden border-l border-white/[0.04] bg-[#0d0d0f]/50"
                  >
                    <DeployProjectPanel
                      selection={selection}
                      selectionId={selectedId!}
                      serverHost={overview?.serverHost ?? null}
                      workspaceProjectId={null}
                      tab={activePanelTab}
                      onTabChange={setActivePanelTab}
                      logLines={deployLogLines}
                      deployActive={deployActive}
                      uploadProgress={uploadProgress}
                      onClose={() => setSelectedId(null)}
                      onDraftChange={handleDraftChange}
                      onDraftRemove={(id) => {
                        setDrafts((current) => current.filter((item) => item.id !== id));
                        setPositions((current) => {
                          if (!(id in current)) return current;
                          const next = { ...current };
                          delete next[id];
                          return next;
                        });
                        setPanelTabs((current) => {
                          if (!(id in current)) return current;
                          const next = { ...current };
                          delete next[id];
                          return next;
                        });
                        if (selectedId === id) setSelectedId(null);
                      }}
                      onDeployed={(result) => {
                        void handleDeployComplete(result);
                      }}
                      onDeployComplete={(result, context) => {
                        void handleDeployComplete(result, context);
                      }}
                      onDeployStart={handleDeployStart}
                      onDeployFinish={handleDeployFinish}
                      onDeleted={(appName) => {
                        setProjects((current) =>
                          current.filter((project) => project.appName !== appName),
                        );
                        setPositions((current) => {
                          if (!(appName in current)) return current;
                          const next = { ...current };
                          delete next[appName];
                          return next;
                        });
                        setPanelTabs((current) => {
                          if (!(appName in current)) return current;
                          const next = { ...current };
                          delete next[appName];
                          return next;
                        });
                        if (selectedId === appName) setSelectedId(null);
                        void refresh();
                      }}
                    />
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {contextMenu ? (
        <div
          data-deploy-context-menu
          className="fixed z-50 min-w-[220px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#1a1a1c] py-1 shadow-[0_16px_48px_rgba(0,0,0,0.5)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
            New deployment
          </p>
          <button
            type="button"
            onClick={() => openCreate("github")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <GitBranch className="h-3.5 w-3.5" />
            GitHub repository
          </button>
          <button
            type="button"
            onClick={() => openCreate("local")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <HardDrive className="h-3.5 w-3.5 text-sky-300" />
            Local folder (this device)
          </button>
          <button
            type="button"
            onClick={() => openCreate("external")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <Upload className="h-3.5 w-3.5 text-violet-300" />
            External codebase upload
          </button>
          <button
            type="button"
            onClick={() => openCreate("server")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06]"
          >
            <FolderInput className="h-3.5 w-3.5 text-amber-300" />
            Server folder (internal)
          </button>
        </div>
      ) : null}

      <Modal
        open={externalModal !== null}
        title="External codebase path"
        description="Paste or type the full folder path on this device. Mesh uploads the entire codebase to your server with progress tracking."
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
              onClick={async () => {
                if (!externalModal || !externalPath.trim()) return;
                try {
                  await open({ defaultPath: externalPath.trim() });
                } catch {
                  // ignore browse failure
                }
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
        onSelect={async (path) => {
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
    </div>
  );
}
