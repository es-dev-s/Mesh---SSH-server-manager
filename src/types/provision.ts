import type { DeployResult, DeployStep } from "./deploy";
import type { CreateProxyResult } from "./proxy";

export type ManifestDeployment = {
  appName: string;
  repoUrl: string;
  buildCommand: string | null;
  startCommand: string;
  envContent: string | null;
};

export type ManifestProxy = {
  domain: string;
  port: number;
  websocketEnabled: boolean;
  pm2App: string | null;
};

export type ServerManifest = {
  exportedAt: string;
  sourceHost: string;
  deployments: ManifestDeployment[];
  proxies: ManifestProxy[];
};

export type ProvisionResult = {
  success: boolean;
  steps: DeployStep[];
  deployResults: DeployResult[];
  proxyResults: CreateProxyResult[];
  message: string;
  manualCommands: string | null;
  needsSudoPassword: boolean;
};
