import { Database, Loader2, Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Modal } from "../../components/ui/Modal";
import { useNavigationStore } from "../../stores/useNavigationStore";
import type { DbProjectSummary } from "../../types/database";
import { DatabaseProjectPanel } from "./DatabaseProjectPanel";
import {
  createDbProjectRequest,
  updateDbProjectLayoutRequest,
  useDatabaseProjects,
} from "./useDatabaseProjects";

type CreateEngine = "postgresql" | "redis";

type ContextMenuState = {
  x: number;
  y: number;
  canvasX: number;
  canvasY: number;
};

function DatabaseWorkspaceHeader({
  postgresqlRunning,
  redisRunning,
  bothReady,
  projectCount,
  loading,
  onRefresh,
  onInstall,
}: {
  postgresqlRunning: boolean;
  redisRunning: boolean;
  bothReady: boolean;
  projectCount: number;
  loading: boolean;
  onRefresh: () => void;
  onInstall: () => void;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
      <div className="flex flex-wrap items-center gap-6">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
            Services
          </p>
          {bothReady ? (
            <div className="mt-1.5 flex items-center gap-2.5">
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.55)]" />
                <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.55)]" />
              </div>
              <p className="text-[13px] font-semibold text-emerald-300">Ready</p>
            </div>
          ) : (
            <div className="mt-1.5 flex items-center gap-4">
              <StatusLine label="PostgreSQL" running={postgresqlRunning} />
              <StatusLine label="Redis" running={redisRunning} />
            </div>
          )}
        </div>

        <div className="h-10 w-px bg-white/[0.06]" />

        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.1em] text-neutral-500">
            Projects
          </p>
          <div className="mt-0.5 flex items-baseline gap-2">
            <p className="text-[22px] font-semibold tabular-nums leading-none text-white">
              {projectCount}
            </p>
            <p className="text-[11px] text-neutral-500">Isolated databases</p>
          </div>
        </div>

        {!postgresqlRunning || !redisRunning ? (
          <>
            <div className="hidden h-10 w-px bg-white/[0.06] sm:block" />
            <button
              type="button"
              onClick={onInstall}
              className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1.5 text-[11px] font-medium text-neutral-300 hover:bg-white/[0.06]"
            >
              Install services on Server →
            </button>
          </>
        ) : null}
      </div>

      <button
        type="button"
        onClick={onRefresh}
        disabled={loading}
        className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] px-3 py-1.5 text-[12px] font-medium text-neutral-300 hover:bg-white/[0.04] disabled:opacity-50"
      >
        <RefreshCw className={["h-3.5 w-3.5", loading ? "animate-spin" : ""].join(" ")} />
        Refresh
      </button>
    </header>
  );
}

function StatusLine({ label, running }: { label: string; running: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-[11px] text-neutral-400">{label}</span>
      <span
        className={[
          "h-1.5 w-1.5 rounded-full",
          running ? "bg-emerald-400" : "bg-neutral-600",
        ].join(" ")}
      />
    </div>
  );
}

function ProjectNode({
  project,
  selected,
  onSelect,
  onMouseDown,
}: {
  project: DbProjectSummary;
  selected: boolean;
  onSelect: () => void;
  onMouseDown: (event: React.MouseEvent) => void;
}) {
  const isPg = project.engine === "postgresql";

  return (
    <button
      type="button"
      style={{ left: project.canvasX, top: project.canvasY }}
      onMouseDown={onMouseDown}
      onClick={(event) => {
        event.stopPropagation();
        onSelect();
      }}
      className={[
        "absolute w-[200px] cursor-grab rounded-2xl border px-3.5 py-3 text-left transition-shadow active:cursor-grabbing",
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

const LEGACY_DATABASE_WORKSPACE_ID = "legacy-database-page";

export function DatabasePage() {
  const setPage = useNavigationStore((state) => state.setPage);
  const { workspace, loading, error, refresh, isConnected } = useDatabaseProjects(
    LEGACY_DATABASE_WORKSPACE_ID,
  );

  const canvasRef = useRef<HTMLDivElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [createEngine, setCreateEngine] = useState<CreateEngine | null>(null);
  const [createPosition, setCreatePosition] = useState({ x: 120, y: 120 });
  const [createName, setCreateName] = useState("");
  const [createSudo, setCreateSudo] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const [dragging, setDragging] = useState<{
    id: string;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  const [dragPositions, setDragPositions] = useState<Record<string, { x: number; y: number }>>(
    {},
  );
  const dragPositionsRef = useRef(dragPositions);
  dragPositionsRef.current = dragPositions;

  const selectedProject =
    workspace?.projects.find((project) => project.id === selectedId) ?? null;

  const getProjectPosition = useCallback(
    (project: DbProjectSummary) => {
      const override = dragPositions[project.id];
      return override ?? { x: project.canvasX, y: project.canvasY };
    },
    [dragPositions],
  );

  useEffect(() => {
    if (!dragging) return;

    const onMove = (event: MouseEvent) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(
        16,
        Math.min(event.clientX - rect.left - dragging.offsetX, rect.width - 216),
      );
      const y = Math.max(
        16,
        Math.min(event.clientY - rect.top - dragging.offsetY, rect.height - 80),
      );
      setDragPositions((current) => ({
        ...current,
        [dragging.id]: { x, y },
      }));
    };

    const onUp = () => {
      const position = dragPositionsRef.current[dragging.id];
      setDragging(null);
      if (!position) return;
      void updateDbProjectLayoutRequest({
        id: dragging.id,
        canvasX: position.x,
        canvasY: position.y,
      }).catch(() => undefined);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [dragging]);

  useEffect(() => {
    if (!contextMenu) return;
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (target.closest("[data-db-context-menu]")) return;
      setContextMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu]);

  function handleCanvasContextMenu(event: React.MouseEvent) {
    if ((event.target as HTMLElement).closest("[data-project-node]")) return;
    event.preventDefault();
    event.stopPropagation();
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

  function openCreate(engine: CreateEngine) {
    if (contextMenu) {
      setCreatePosition({ x: contextMenu.canvasX, y: contextMenu.canvasY });
    }
    setCreateEngine(engine);
    setCreateName("");
    setCreateSudo("");
    setCreateError(null);
    setContextMenu(null);
  }

  async function handleCreate() {
    if (!createEngine) return;

    const name = createName.trim();
    if (name.length < 2) {
      setCreateError("Name must be at least 2 characters.");
      return;
    }

    setCreating(true);
    setCreateError(null);
    try {
      const detail = await createDbProjectRequest({
        workspaceProjectId: LEGACY_DATABASE_WORKSPACE_ID,
        name,
        engine: createEngine,
        canvasX: createPosition.x,
        canvasY: createPosition.y,
        sudoPassword: createSudo || undefined,
      });
      setCreateEngine(null);
      setSelectedId(detail.project.id);
      await refresh();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="flex h-full flex-col overflow-hidden px-6 py-6">
      {!isConnected ? (
        <div className="flex flex-1 items-center justify-center rounded-2xl border border-dashed border-white/[0.08] bg-white/[0.02] px-6 py-12 text-center">
          <div>
            <Database className="mx-auto h-8 w-8 text-neutral-600" />
            <p className="mt-3 text-[13px] font-medium text-neutral-300">
              Connect to a server in Settings
            </p>
            <p className="mt-1 text-[12px] text-neutral-500">
              Spin up isolated PostgreSQL and Redis projects for your apps.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-4">
          <div className="flex min-h-[420px] flex-1 flex-col overflow-hidden rounded-2xl border border-white/[0.06] bg-[#0d0d0f]">
            <DatabaseWorkspaceHeader
              postgresqlRunning={workspace?.postgresqlRunning ?? false}
              redisRunning={workspace?.redisRunning ?? false}
              bothReady={workspace?.bothServicesReady ?? false}
              projectCount={workspace?.projects.length ?? 0}
              loading={loading}
              onRefresh={() => void refresh()}
              onInstall={() => setPage("server")}
            />

            <div className="flex min-h-0 flex-1">
              <div
                ref={canvasRef}
                className="relative min-h-[320px] min-w-0 flex-1"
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

                {error ? (
                  <p className="absolute left-4 right-4 top-4 z-10 rounded-xl border border-[#ff453a]/20 bg-[#ff453a]/10 px-4 py-3 text-[12px] text-[#ff6961]">
                    {error}
                  </p>
                ) : null}

                {loading && !workspace ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="flex items-center gap-2 text-[12px] text-neutral-400">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading workspace…
                    </div>
                  </div>
                ) : null}

                {workspace?.projects.map((project) => {
                  const position = getProjectPosition(project);
                  return (
                    <div key={project.id} data-project-node>
                      <ProjectNode
                        project={{ ...project, canvasX: position.x, canvasY: position.y }}
                        selected={selectedId === project.id}
                        onSelect={() => setSelectedId(project.id)}
                        onMouseDown={(event) => {
                          if (event.button !== 0) return;
                          event.stopPropagation();
                          event.preventDefault();
                          const canvas = canvasRef.current;
                          if (!canvas) return;
                          const rect = canvas.getBoundingClientRect();
                          setDragPositions((current) => ({
                            ...current,
                            [project.id]: position,
                          }));
                          setDragging({
                            id: project.id,
                            offsetX: event.clientX - rect.left - position.x,
                            offsetY: event.clientY - rect.top - position.y,
                          });
                          setSelectedId(project.id);
                        }}
                      />
                    </div>
                  );
                })}

                {workspace && workspace.projects.length === 0 && !loading ? (
                  <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="text-center">
                      <p className="text-[13px] font-medium text-neutral-400">Empty workspace</p>
                      <p className="mt-1 text-[11px] text-neutral-600">
                        Right-click anywhere to create your first database project
                      </p>
                    </div>
                  </div>
                ) : null}
              </div>

              {selectedProject ? (
                <div className="w-full shrink-0 border-l border-white/[0.06] lg:w-[420px]">
                  <DatabaseProjectPanel
                    project={selectedProject}
                    onClose={() => setSelectedId(null)}
                    onDeleted={() => {
                      setSelectedId(null);
                      void refresh();
                    }}
                  />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}

      {contextMenu ? (
        <div
          data-db-context-menu
          className="fixed z-50 min-w-[200px] overflow-hidden rounded-xl border border-white/[0.1] bg-[#1a1a1c] py-1 shadow-[0_16px_48px_rgba(0,0,0,0.5)]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onContextMenu={(event) => event.preventDefault()}
        >
          <p className="px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
            New project
          </p>
          <button
            type="button"
            disabled={!workspace?.postgresqlRunning}
            onClick={() => openCreate("postgresql")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5 text-[#6cb2eb]" />
            PostgreSQL
          </button>
          <button
            type="button"
            disabled={!workspace?.redisRunning}
            onClick={() => openCreate("redis")}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] text-neutral-200 hover:bg-white/[0.06] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5 text-[#f87171]" />
            Redis
          </button>
        </div>
      ) : null}

      <Modal
        open={createEngine !== null}
        title={createEngine === "postgresql" ? "New PostgreSQL project" : "New Redis project"}
        description="Creates an isolated database with its own credentials. Safe to use in production — other databases on your server are never modified."
        onClose={() => setCreateEngine(null)}
      >
        <div className="space-y-4 px-5 pb-5">
          {createError ? (
            <p className="rounded-xl border border-[#ff453a]/20 bg-[#ff453a]/10 px-3 py-2 text-[11px] text-[#ff6961]">
              {createError}
            </p>
          ) : null}
          <label className="block">
            <span className="text-[11px] font-medium text-neutral-400">Project name</span>
            <input
              autoFocus
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0d0d0f] px-3 py-2 text-[13px] text-white outline-none focus:border-white/20"
              placeholder="my-app-production"
            />
          </label>
          <label className="block">
            <span className="text-[11px] font-medium text-neutral-400">
              Sudo password (if required)
            </span>
            <input
              type="password"
              value={createSudo}
              onChange={(event) => setCreateSudo(event.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/[0.08] bg-[#0d0d0f] px-3 py-2 text-[13px] text-white outline-none focus:border-white/20"
              placeholder="Optional"
            />
          </label>
          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreate()}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-[13px] font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
          >
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Create isolated project
          </button>
        </div>
      </Modal>
    </div>
  );
}
