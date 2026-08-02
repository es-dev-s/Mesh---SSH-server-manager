export interface LbBackend {
  host: string;
  port: number;
  weight: number;
  backup: boolean;
  maxFails: number;
  failTimeoutSecs: number;
}

export interface LbPool {
  slug: string;
  name: string;
  listenPort: number;
  algorithm: "round_robin" | "least_conn" | "ip_hash";
  backends: LbBackend[];
  keepalive: number;
  websocketEnabled: boolean;
  configFile: string;
  portActive: boolean;
  passwordlessSudo: boolean;
  applyCommand: string | null;
}

export interface LbOverview {
  pools: LbPool[];
  serverHost: string;
  confdAvailable: boolean;
  passwordlessSudo: boolean;
  fetchedAt: string;
}

export interface CreateLbInput {
  name: string;
  listenPort: number;
  algorithm: string;
  backends: LbBackend[];
  keepalive: number;
  websocketEnabled: boolean;
}

export interface UpdateLbInput {
  slug: string;
  listenPort: number;
  algorithm: string;
  backends: LbBackend[];
  keepalive: number;
  websocketEnabled: boolean;
}

export interface LbApplyResult {
  slug: string;
  applied: boolean;
  message: string;
  applyCommand: string | null;
}

export interface LbDeleteResult {
  slug: string;
  deleted: boolean;
  message: string;
  applyCommand: string | null;
}

export interface LbBackendLiveStats {
  host: string;
  port: number;
  backup: boolean;
  activeConnections: number;
  requestsLastMinute: number;
  listening: boolean;
}

export interface LbPoolLiveStats {
  slug: string;
  name: string;
  listenPort: number;
  clientConnections: number;
  backendConnections: number;
  requestsLastMinute: number;
  accessLogEnabled: boolean;
  backends: LbBackendLiveStats[];
}

export interface LbLiveStats {
  pools: LbPoolLiveStats[];
  totalClientConnections: number;
  totalBackendConnections: number;
  totalRequestsLastMinute: number;
  fetchedAt: string;
}

export const ALGORITHM_LABELS: Record<string, string> = {
  round_robin: "Round Robin",
  least_conn: "Least Connections",
  ip_hash: "IP Hash",
};
