import type {
  DeployCanvasLayout,
  DeployCanvasProject,
  DeployDraft,
  DeployPanelTab,
} from "./deploy";
import { normalizeDeployDrafts } from "./deploy";

export type WorkspaceCanvasState = {
  positions: Record<string, { x: number; y: number }>;
  drafts: DeployDraft[];
  deployProjects: DeployCanvasProject[];
  dbProjectIds: string[];
  panelWidth?: number;
  selectedNodeId?: string | null;
  panelTabs?: Record<string, DeployPanelTab>;
};

export type WorkspaceProject = {
  id: string;
  name: string;
  createdAt: string;
  canvas: WorkspaceCanvasState;
};

export type WorkspaceStore = {
  projects: WorkspaceProject[];
  activeProjectId: string | null;
};

const ADJECTIVES = [
  "amber",
  "quiet",
  "swift",
  "calm",
  "bright",
  "clever",
  "gentle",
  "lucky",
  "neat",
  "proud",
  "rapid",
  "witty",
];

const NOUNS = [
  "field",
  "harbor",
  "studio",
  "garden",
  "bridge",
  "orbit",
  "spark",
  "cloud",
  "forge",
  "delta",
  "pixel",
  "wave",
];

export function generateWorkspaceProjectName(existing: string[]): string {
  const taken = new Set(existing.map((name) => name.toLowerCase()));
  for (let attempt = 0; attempt < 48; attempt += 1) {
    const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
    const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
    const base = `${adj}-${noun}`;
    if (!taken.has(base)) return base;
    const suffix = Math.floor(Math.random() * 90) + 10;
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `project-${crypto.randomUUID().slice(0, 6)}`;
}

export function dbNodeId(backendId: string): string {
  return `db:${backendId}`;
}

export function parseDbNodeId(nodeId: string): string | null {
  return nodeId.startsWith("db:") ? nodeId.slice(3) : null;
}

export function emptyCanvasState(): WorkspaceCanvasState {
  return {
    positions: {},
    drafts: [],
    deployProjects: [],
    dbProjectIds: [],
    panelTabs: {},
  };
}

export function createWorkspaceProject(name: string, canvas?: Partial<WorkspaceCanvasState>): WorkspaceProject {
  return {
    id: crypto.randomUUID(),
    name,
    createdAt: new Date().toISOString(),
    canvas: {
      ...emptyCanvasState(),
      ...canvas,
    },
  };
}

function isUuid(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function migrateDeployProjects(saved: DeployCanvasLayout): DeployCanvasProject[] {
  if (saved.projects?.length) return saved.projects;
  const draftIds = new Set((saved.drafts ?? []).map((draft) => draft.id));
  return Object.keys(saved.positions ?? {})
    .filter((id) => !draftIds.has(id) && !isUuid(id) && !id.startsWith("db:"))
    .map((appName) => ({
      appName,
      sourceType: "github" as const,
      sourceLabel: appName,
    }));
}

export function migrateDeployCanvasToWorkspace(saved: DeployCanvasLayout | null): WorkspaceStore {
  const canvas: WorkspaceCanvasState = {
    positions: saved?.positions ?? {},
    drafts: normalizeDeployDrafts(saved?.drafts),
    deployProjects: saved ? migrateDeployProjects(saved) : [],
    dbProjectIds: [],
    panelWidth: saved?.panelWidth,
    selectedNodeId: saved?.selectedId,
    panelTabs: saved?.panelTabs ?? {},
  };

  const project = createWorkspaceProject(generateWorkspaceProjectName([]), canvas);
  return normalizeWorkspaceStore({ projects: [project], activeProjectId: project.id });
}

export function normalizeWorkspaceStore(store: WorkspaceStore): WorkspaceStore {
  return {
    ...store,
    projects: store.projects.map((project) => ({
      ...project,
      canvas: {
        ...project.canvas,
        drafts: normalizeDeployDrafts(project.canvas.drafts),
      },
    })),
  };
}

export function deployCanvasNodeId(project: DeployCanvasProject): string {
  return project.serverAppName ?? project.appName;
}

/** Server deploy slug namespaced by workspace project so identical display names do not collide. */
export function deployServerAppName(workspaceProjectId: string, displayName: string): string {
  const prefix = workspaceProjectId.replace(/-/g, "").slice(0, 8).toLowerCase();
  let slug = displayName.trim().toLowerCase();
  slug = slug.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!slug) slug = "app";
  const combined = `${prefix}-${slug}`;
  return combined.length <= 48 ? combined : combined.slice(0, 48);
}

export function normalizeServiceName(name: string): string {
  return name.trim().toLowerCase();
}

export function collectWorkspaceServiceNames(
  canvas: WorkspaceCanvasState,
  dbNames: string[] = [],
): Set<string> {
  const names = new Set<string>();
  for (const draft of canvas.drafts) {
    const value = draft.appName.trim();
    if (value) names.add(normalizeServiceName(value));
  }
  for (const project of canvas.deployProjects) {
    names.add(normalizeServiceName(project.appName));
  }
  for (const name of dbNames) {
    const value = name.trim();
    if (value) names.add(normalizeServiceName(value));
  }
  return names;
}

export function isServiceNameTaken(
  name: string,
  canvas: WorkspaceCanvasState,
  dbNames: string[] = [],
  exclude?: { draftId?: string; deployNodeId?: string; dbName?: string },
): boolean {
  const normalized = normalizeServiceName(name);
  if (!normalized) return false;
  if (exclude?.dbName && normalizeServiceName(exclude.dbName) === normalized) return false;

  for (const draft of canvas.drafts) {
    if (exclude?.draftId && draft.id === exclude.draftId) continue;
    if (normalizeServiceName(draft.appName) === normalized) return true;
  }
  for (const project of canvas.deployProjects) {
    const nodeId = deployCanvasNodeId(project);
    if (exclude?.deployNodeId && nodeId === exclude.deployNodeId) continue;
    if (normalizeServiceName(project.appName) === normalized) return true;
  }
  for (const dbName of dbNames) {
    if (exclude?.dbName && normalizeServiceName(exclude.dbName) === normalized) continue;
    if (normalizeServiceName(dbName) === normalized) return true;
  }
  return false;
}

export function profileScopeFromConnection(user: string, host: string, port: number): string {
  if (!host) return "offline";
  return `${user}@${host}:${port}`;
}
