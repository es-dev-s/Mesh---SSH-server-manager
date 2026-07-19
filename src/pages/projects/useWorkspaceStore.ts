import { useCallback, useEffect, useRef, useState } from "react";
import {
  loadStoreValue,
  saveStoreValue,
  STORE_KEYS,
  workspaceStoreKey,
} from "../../lib/persistence";
import type { DeployCanvasLayout } from "../../types/deploy";
import type { WorkspaceCanvasState, WorkspaceStore } from "../../types/workspace";
import {
  createWorkspaceProject,
  generateWorkspaceProjectName,
  migrateDeployCanvasToWorkspace,
  normalizeWorkspaceStore,
} from "../../types/workspace";

async function loadWorkspaceForProfile(profileScope: string): Promise<WorkspaceStore> {
  const scopedKey = workspaceStoreKey(profileScope);
  const scoped = await loadStoreValue<WorkspaceStore>(scopedKey);
  if (scoped?.projects?.length) return scoped;

  const legacyGlobal = await loadStoreValue<WorkspaceStore>(STORE_KEYS.workspace);
  if (legacyGlobal?.projects?.length) return legacyGlobal;

  if (profileScope !== "offline") {
    const offlineScoped = await loadStoreValue<WorkspaceStore>(workspaceStoreKey("offline"));
    if (offlineScoped?.projects?.length) return offlineScoped;
  }

  const legacyCanvas = await loadStoreValue<DeployCanvasLayout>(STORE_KEYS.deployCanvas);
  return migrateDeployCanvasToWorkspace(legacyCanvas);
}

export function useWorkspaceStore(profileScope: string) {
  const [store, setStore] = useState<WorkspaceStore | null>(null);
  const [ready, setReady] = useState(false);
  const scopeRef = useRef(profileScope);
  const saveScopeRef = useRef(profileScope);

  useEffect(() => {
    let cancelled = false;
    scopeRef.current = profileScope;

    void (async () => {
      const loaded = await loadWorkspaceForProfile(profileScope);
      const next = normalizeWorkspaceStore(loaded);
      if (cancelled || scopeRef.current !== profileScope) return;
      setStore(next);
      setReady(true);
    })();

    return () => {
      cancelled = true;
    };
  }, [profileScope]);

  saveScopeRef.current = profileScope;

  useEffect(() => {
    if (!ready || !store) return;
    const timer = window.setTimeout(() => {
      void saveStoreValue(workspaceStoreKey(saveScopeRef.current), store);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [store, ready]);

  const activeProject =
    store?.projects.find((project) => project.id === store.activeProjectId) ??
    store?.projects[0] ??
    null;

  const updateActiveCanvas = useCallback(
    (updater: (canvas: WorkspaceCanvasState) => WorkspaceCanvasState) => {
      setStore((current) => {
        if (!current?.activeProjectId) return current;
        return {
          ...current,
          projects: current.projects.map((project) =>
            project.id === current.activeProjectId
              ? { ...project, canvas: updater(project.canvas) }
              : project,
          ),
        };
      });
    },
    [],
  );

  const setActiveProjectId = useCallback((projectId: string) => {
    setStore((current) => {
      if (!current || current.activeProjectId === projectId) return current;
      return { ...current, activeProjectId: projectId };
    });
  }, []);

  const createProject = useCallback(() => {
    setStore((current) => {
      if (!current) {
        const project = createWorkspaceProject(generateWorkspaceProjectName([]));
        return { projects: [project], activeProjectId: project.id };
      }
      const name = generateWorkspaceProjectName(current.projects.map((p) => p.name));
      const project = createWorkspaceProject(name);
      return {
        projects: [...current.projects, project],
        activeProjectId: project.id,
      };
    });
  }, []);

  const renameProject = useCallback((projectId: string, name: string) => {
    const trimmed = name.trim();
    if (trimmed.length < 2) return;
    setStore((current) => {
      if (!current) return current;
      const taken = current.projects.some(
        (project) =>
          project.id !== projectId && project.name.trim().toLowerCase() === trimmed.toLowerCase(),
      );
      if (taken) return current;
      return {
        ...current,
        projects: current.projects.map((project) =>
          project.id === projectId ? { ...project, name: trimmed } : project,
        ),
      };
    });
  }, []);

  const deleteProject = useCallback((projectId: string) => {
    setStore((current) => {
      if (!current || current.projects.length <= 1) return current;
      const projects = current.projects.filter((project) => project.id !== projectId);
      const activeProjectId =
        current.activeProjectId === projectId ? projects[0]?.id ?? null : current.activeProjectId;
      return { projects, activeProjectId };
    });
  }, []);

  return {
    store,
    activeProject,
    ready,
    updateActiveCanvas,
    setActiveProjectId,
    createProject,
    renameProject,
    deleteProject,
  };
}
