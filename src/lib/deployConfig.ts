import { serializeEnvRows, type EnvVarRow } from "../pages/deploy/EnvVarEditor";

export type DeployConfigSnapshot = {
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  env: string;
};

export function buildDeployConfigSnapshot(input: {
  installCommand: string;
  buildCommand: string;
  startCommand: string;
  envRows: EnvVarRow[];
}): string {
  const payload: DeployConfigSnapshot = {
    installCommand: (input.installCommand ?? "").trim(),
    buildCommand: (input.buildCommand ?? "").trim(),
    startCommand: (input.startCommand ?? "").trim(),
    env: serializeEnvRows(input.envRows),
  };
  return JSON.stringify(payload);
}

export function describeDeployConfigChanges(
  baseline: DeployConfigSnapshot,
  current: DeployConfigSnapshot,
): string[] {
  const changes: string[] = [];
  if (baseline.env !== current.env) changes.push("environment variables");
  if (baseline.installCommand !== current.installCommand) changes.push("install command");
  if (baseline.buildCommand !== current.buildCommand) changes.push("build command");
  if (baseline.startCommand !== current.startCommand) changes.push("start command");
  return changes;
}

export function parseDeployConfigSnapshot(serialized: string): DeployConfigSnapshot | null {
  try {
    return JSON.parse(serialized) as DeployConfigSnapshot;
  } catch {
    return null;
  }
}
