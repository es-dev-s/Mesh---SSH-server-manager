import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type {
  ConfigureRemoteAccessResult,
  DbProjectDetail,
  DbProjectsWorkspace,
  DeleteDbProjectResult,
  DiscoverMeshDbResourcesResult,
  WorkspaceDbDirectUrls,
} from "../../types/database";
import type { BackupOperationResult, MigratePostgresFromUrlInput } from "../../types/backup";

const WORKSPACE_REFRESH_MS = 30_000;

export function useDatabaseProjects(
  workspaceProjectId: string | null,
  canvasDbProjectIds: readonly string[] = [],
) {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());
  const workspaceIdRef = useRef(workspaceProjectId);
  workspaceIdRef.current = workspaceProjectId;
  const canvasIdsRef = useRef(canvasDbProjectIds);
  canvasIdsRef.current = canvasDbProjectIds;
  const canvasIdsKey = canvasDbProjectIds.join("\0");

  const [workspace, setWorkspace] = useState<DbProjectsWorkspace | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const workspaceId = workspaceIdRef.current;
    if (!isConnected || !workspaceId) {
      setWorkspace(null);
      if (!isConnected) {
        setError("Connect to the server before managing databases.");
      } else {
        setError(null);
      }
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<DbProjectsWorkspace>("load_db_projects_workspace", {
        workspaceProjectId: workspaceId,
        canvasDbProjectIds: canvasIdsRef.current.filter((id) => id.length > 0),
      });
      if (!requestSequencer.current.isLatest(requestId)) return;
      setWorkspace(next);
    } catch (err) {
      if (!requestSequencer.current.isLatest(requestId)) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (requestSequencer.current.isLatest(requestId)) {
        setLoading(false);
      }
    }
  }, [isConnected]);

  useEffect(() => {
    void refresh();
  }, [refresh, snapshot.sessionId, workspaceProjectId, canvasIdsKey]);

  useEffect(() => {
    if (!isConnected || !workspaceProjectId) return;
    const timer = window.setInterval(() => void refresh(), WORKSPACE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh, workspaceProjectId, canvasIdsKey]);

  return { workspace, loading, error, refresh, isConnected };
}

export async function getDbProjectRequest(id: string): Promise<DbProjectDetail> {
  return invoke<DbProjectDetail>("get_db_project", { id });
}

export async function getWorkspaceDbDirectUrlsRequest(
  workspaceProjectId: string,
): Promise<WorkspaceDbDirectUrls> {
  return invoke<WorkspaceDbDirectUrls>("get_workspace_db_direct_urls", {
    workspaceProjectId,
  });
}

export async function createDbProjectRequest(input: {
  workspaceProjectId: string;
  name: string;
  engine: string;
  canvasX: number;
  canvasY: number;
  sudoPassword?: string;
}): Promise<DbProjectDetail> {
  return invoke<DbProjectDetail>("create_db_project", {
    input: {
      workspaceProjectId: input.workspaceProjectId,
      name: input.name,
      engine: input.engine,
      canvasX: input.canvasX,
      canvasY: input.canvasY,
      sudoPassword: input.sudoPassword ?? null,
    },
  });
}

export async function discoverMeshDbResourcesRequest(): Promise<DiscoverMeshDbResourcesResult> {
  return invoke<DiscoverMeshDbResourcesResult>("discover_mesh_db_resources");
}

export async function importDbProjectRequest(input: {
  workspaceProjectId: string;
  engine: string;
  resourceName: string;
  displayName?: string;
  canvasX: number;
  canvasY: number;
  redisDbIndex?: number;
  sudoPassword?: string;
}): Promise<DbProjectDetail> {
  return invoke<DbProjectDetail>("import_db_project", {
    input: {
      workspaceProjectId: input.workspaceProjectId,
      engine: input.engine,
      resourceName: input.resourceName,
      displayName: input.displayName ?? null,
      canvasX: input.canvasX,
      canvasY: input.canvasY,
      redisDbIndex: input.redisDbIndex ?? null,
      sudoPassword: input.sudoPassword ?? null,
    },
  });
}

export async function claimDbProjectsForWorkspaceRequest(input: {
  workspaceProjectId: string;
  ids: string[];
}): Promise<number> {
  return invoke<number>("claim_db_projects_for_workspace", {
    input: {
      workspaceProjectId: input.workspaceProjectId,
      ids: input.ids,
    },
  });
}

export async function deleteDbProjectRequest(input: {
  id: string;
  confirmName: string;
  sudoPassword?: string;
}): Promise<DeleteDbProjectResult> {
  return invoke<DeleteDbProjectResult>("delete_db_project", {
    input: {
      id: input.id,
      confirmName: input.confirmName,
      sudoPassword: input.sudoPassword ?? null,
    },
  });
}

export async function updateDbProjectLayoutRequest(input: {
  id: string;
  canvasX: number;
  canvasY: number;
}): Promise<void> {
  return invoke("update_db_project_layout", {
    input: {
      id: input.id,
      canvasX: input.canvasX,
      canvasY: input.canvasY,
    },
  });
}

export async function configureDbRemoteAccessRequest(
  sudoPassword?: string,
): Promise<ConfigureRemoteAccessResult> {
  return invoke<ConfigureRemoteAccessResult>("configure_db_remote_access", {
    sudoPassword: sudoPassword ?? null,
  });
}

export async function migratePostgresqlFromUrlRequest(
  input: MigratePostgresFromUrlInput,
): Promise<BackupOperationResult> {
  return invoke<BackupOperationResult>("migrate_postgresql_from_url", { input });
}
