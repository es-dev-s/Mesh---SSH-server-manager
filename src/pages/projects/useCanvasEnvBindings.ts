import { useCallback, useEffect, useMemo, useState } from "react";
import { detectDbEnvBindings } from "../../lib/envPlaceholders";
import { parseEnvContent } from "../deploy/EnvVarEditor";
import { readDeployEnvRequest } from "../deploy/useDeployOverview";
import type { DeployCanvasProject, DeployDraft } from "../../types/deploy";
import { deployRuntimeStatus } from "../../types/deploy";
import type { DbProjectSummary } from "../../types/database";
import { dbNodeId, deployCanvasNodeId, deployServerAppName } from "../../types/workspace";

export type CanvasConnectionEdge = {
  id: string;
  deployNodeId: string;
  dbNodeId: string;
  envKey: string;
  engine: "postgresql" | "redis";
  status: "live" | "pending" | "draft";
};

function firstDbForEngine(
  projects: DbProjectSummary[],
  engine: "postgresql" | "redis",
): DbProjectSummary | null {
  return projects.find((project) => project.engine === engine) ?? null;
}

function edgesFromEnvRows(
  deployNodeId: string,
  envContent: string,
  dbProjects: DbProjectSummary[],
  status: CanvasConnectionEdge["status"],
): CanvasConnectionEdge[] {
  const bindings = detectDbEnvBindings(parseEnvContent(envContent));
  const edges: CanvasConnectionEdge[] = [];

  for (const binding of bindings) {
    const db = firstDbForEngine(dbProjects, binding.engine);
    if (!db) continue;
    edges.push({
      id: `${deployNodeId}:${dbNodeId(db.id)}:${binding.envKey}`,
      deployNodeId,
      dbNodeId: dbNodeId(db.id),
      envKey: binding.envKey,
      engine: binding.engine,
      status,
    });
  }

  return edges;
}

export function useCanvasEnvBindings(input: {
  workspaceProjectId: string | null;
  deployProjects: DeployCanvasProject[];
  drafts: DeployDraft[];
  dbProjects: DbProjectSummary[];
  pm2StatusByServerApp: Record<string, string | null | undefined>;
  refreshKey: number;
}) {
  const {
    workspaceProjectId,
    deployProjects,
    drafts,
    dbProjects,
    pm2StatusByServerApp,
    refreshKey,
  } = input;
  const [serverEnvByApp, setServerEnvByApp] = useState<Record<string, string>>({});

  const loadServerEnv = useCallback(async () => {
    if (!workspaceProjectId || deployProjects.length === 0) {
      setServerEnvByApp({});
      return;
    }

    const entries = await Promise.all(
      deployProjects.map(async (project) => {
        const serverApp = deployServerAppName(workspaceProjectId, project.appName);
        try {
          const content = await readDeployEnvRequest(serverApp);
          return [serverApp, content] as const;
        } catch {
          return [serverApp, ""] as const;
        }
      }),
    );

    setServerEnvByApp(Object.fromEntries(entries));
  }, [workspaceProjectId, deployProjects]);

  useEffect(() => {
    void loadServerEnv();
  }, [loadServerEnv, refreshKey]);

  const edges = useMemo(() => {
    const next: CanvasConnectionEdge[] = [];

    for (const draft of drafts) {
      const envContent = draft.envRows.map((row) => `${row.key}=${row.value}`).join("\n");
      next.push(...edgesFromEnvRows(draft.id, envContent, dbProjects, "draft"));
    }

    if (!workspaceProjectId) return next;

    for (const project of deployProjects) {
      const nodeId = deployCanvasNodeId(project);
      const serverApp = deployServerAppName(workspaceProjectId, project.appName);
      const envContent = serverEnvByApp[serverApp] ?? "";
      const runtime = deployRuntimeStatus(pm2StatusByServerApp[serverApp] ?? null);
      const status: CanvasConnectionEdge["status"] =
        runtime === "running" ? "live" : "pending";
      next.push(...edgesFromEnvRows(nodeId, envContent, dbProjects, status));
    }

    return next;
  }, [
    drafts,
    deployProjects,
    dbProjects,
    serverEnvByApp,
    workspaceProjectId,
    pm2StatusByServerApp,
  ]);

  return { edges, refreshBindings: loadServerEnv };
}
