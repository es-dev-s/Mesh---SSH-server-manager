import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRequestSequencer } from "../../lib/sync";
import { useSshStore } from "../../hooks/useSshMonitor";
import type { DeployOverview, DeployResult, DeployStackDetection, RemoveDeployResult } from "../../types/deploy";

const DEPLOY_REFRESH_MS = 30_000;

export function useDeployOverview() {
  const snapshot = useSshStore((state) => state.snapshot);
  const isConnected = snapshot.state === "connected";
  const requestSequencer = useRef(createRequestSequencer());

  const [overview, setOverview] = useState<DeployOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!isConnected) {
      setError("Connect to the server before deploying.");
      return;
    }

    const requestId = requestSequencer.current.next();
    setLoading(true);
    setError(null);

    try {
      const next = await invoke<DeployOverview>("list_deployments");
      if (!requestSequencer.current.isLatest(requestId)) return;
      setOverview(next);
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
  }, [refresh, snapshot.sessionId]);

  useEffect(() => {
    if (!isConnected) return;
    const timer = window.setInterval(() => void refresh(), DEPLOY_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [isConnected, refresh]);

  return { overview, loading, error, refresh, isConnected };
}

export async function runDeployRequest(input: {
  repoUrl: string;
  installCommand?: string;
  buildCommand?: string;
  startCommand: string;
  appName?: string;
  projectRoot?: string;
  workspaceProjectId?: string;
  envContent?: string;
}): Promise<DeployResult> {
  return invoke<DeployResult>("run_deploy", {
    repoUrl: input.repoUrl,
    installCommand: input.installCommand?.trim() || null,
    buildCommand: input.buildCommand?.trim() || null,
          startCommand: input.startCommand?.trim() || "",
    appName: input.appName?.trim() || null,
    projectRoot: normalizeProjectRoot(input.projectRoot),
    workspaceProjectId: input.workspaceProjectId?.trim() || null,
    envContent: input.envContent?.trim() || null,
  });
}

export async function runDeployFromLocalRequest(input: {
  localPath: string;
  sourceType: "local" | "external";
  installCommand?: string;
  buildCommand?: string;
  startCommand: string;
  appName?: string;
  projectRoot?: string;
  workspaceProjectId?: string;
  envContent?: string;
}): Promise<DeployResult> {
  return invoke<DeployResult>("run_deploy_from_local", {
    localPath: input.localPath,
    sourceType: input.sourceType,
    installCommand: input.installCommand?.trim() || null,
    buildCommand: input.buildCommand?.trim() || null,
          startCommand: input.startCommand?.trim() || "",
    appName: input.appName?.trim() || null,
    projectRoot: normalizeProjectRoot(input.projectRoot),
    workspaceProjectId: input.workspaceProjectId?.trim() || null,
    envContent: input.envContent?.trim() || null,
  });
}

export async function runDeployFromServerPathRequest(input: {
  serverPath: string;
  installCommand?: string;
  buildCommand?: string;
  startCommand: string;
  appName?: string;
  projectRoot?: string;
  workspaceProjectId?: string;
  envContent?: string;
}): Promise<DeployResult> {
  return invoke<DeployResult>("run_deploy_from_server_path", {
    serverPath: input.serverPath,
    installCommand: input.installCommand?.trim() || null,
    buildCommand: input.buildCommand?.trim() || null,
          startCommand: input.startCommand?.trim() || "",
    appName: input.appName?.trim() || null,
    projectRoot: normalizeProjectRoot(input.projectRoot),
    workspaceProjectId: input.workspaceProjectId?.trim() || null,
    envContent: input.envContent?.trim() || null,
  });
}

export async function detectDeployStackRequest(path: string): Promise<DeployStackDetection> {
  return invoke<DeployStackDetection>("detect_deploy_stack", { path: path.trim() });
}

function normalizeProjectRoot(projectRoot?: string): string | null {
  const trimmed = projectRoot?.trim();
  if (!trimmed || trimmed === ".") return null;
  return trimmed.replace(/^\.\//, "");
}

export async function readDeployEnvRequest(appName: string): Promise<string> {
  return invoke<string>("read_deploy_env", { appName });
}

export async function readDeployCommandsRequest(
  appName: string,
): Promise<[string, string, string]> {
  return invoke<[string, string, string]>("read_deploy_commands", { appName });
}

export async function saveDeployCommandsRequest(input: {
  appName: string;
  installCommand?: string;
  buildCommand?: string;
  startCommand: string;
}): Promise<void> {
  await invoke("save_deploy_commands", {
    appName: input.appName,
    installCommand: input.installCommand?.trim() || null,
    buildCommand: input.buildCommand?.trim() || null,
          startCommand: input.startCommand?.trim() || "",
  });
}

export async function pullDeployRequest(
  appName: string,
  workspaceProjectId?: string,
): Promise<DeployResult> {
  return invoke<DeployResult>("pull_deploy", {
    appName,
    workspaceProjectId: workspaceProjectId?.trim() || null,
  });
}

export async function removeDeploymentRequest(appName: string): Promise<RemoveDeployResult> {
  return invoke<RemoveDeployResult>("remove_deployment", { appName });
}

export async function restartDeploymentRequest(pm2Name: string): Promise<string> {
  return invoke<string>("restart_pm2_process", { name: pm2Name });
}
