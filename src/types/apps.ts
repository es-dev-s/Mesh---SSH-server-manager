import type { DeployStep } from "./deploy";

export type ServerAppStatus = {
  id: string;
  name: string;
  description: string;
  category: string;
  installed: boolean;
  running: boolean;
  detail: string | null;
  installable: boolean;
};

export type ServerAppsOverview = {
  serverHost: string;
  fetchedAt: string;
  apps: ServerAppStatus[];
};

export type InstallServerAppResult = {
  success: boolean;
  steps: DeployStep[];
  message: string;
  needsSudoPassword: boolean;
};

export type InstallableAppId =
  | "postgresql"
  | "redis"
  | "docker"
  | "nginx"
  | "node"
  | "pm2"
  | "git";

export const INSTALLABLE_APP_IDS: InstallableAppId[] = [
  "postgresql",
  "redis",
  "docker",
  "nginx",
  "node",
  "pm2",
  "git",
];

export function isInstallableAppId(id: string): id is InstallableAppId {
  return (INSTALLABLE_APP_IDS as string[]).includes(id);
}
