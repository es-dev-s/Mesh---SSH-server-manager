export type DatabaseServiceStatus = {
  id: string;
  name: string;
  running: boolean;
  detail: string | null;
};

export type DatabaseOverview = {
  serverHost: string;
  fetchedAt: string;
  postgresql: DatabaseServiceStatus;
  redis: DatabaseServiceStatus;
};

export type PostgresProject = {
  name: string;
  sizeBytes: number;
  tableCount: number;
};

export type PostgresColumn = {
  name: string;
  dataType: string;
  nullable: boolean;
  isPrimaryKey: boolean;
};

export type PostgresTable = {
  name: string;
  rowEstimate: number;
  columns: PostgresColumn[];
};

export type PostgresProjectDetail = {
  name: string;
  sizeBytes: number;
  tables: PostgresTable[];
};

export type PostgresTablePreview = {
  database: string;
  table: string;
  columns: string[];
  rows: string[][];
};

export type RedisProject = {
  dbIndex: number;
  keyCount: number;
  expires: number;
  sampleKeys: string[];
};

export type DatabaseInventory = {
  serverHost: string;
  fetchedAt: string;
  postgresql: DatabaseServiceStatus;
  redis: DatabaseServiceStatus;
  postgresProjects: PostgresProject[];
  redisProjects: RedisProject[];
};

export type ServiceLogs = {
  serviceId: string;
  lines: string[];
};

export type DatabaseServiceId = "postgresql" | "redis";

export type DbProjectSummary = {
  id: string;
  name: string;
  engine: string;
  resourceName: string;
  canvasX: number;
  canvasY: number;
  host: string;
  port: number;
  redisDbIndex: number | null;
  redisKeyPrefix: string | null;
  createdAt: string;
};

export type DbProjectVariable = {
  key: string;
  value: string;
  secret: boolean;
  description: string;
};

export type DbProjectDetail = {
  project: DbProjectSummary;
  variables: DbProjectVariable[];
  password: string;
};

export type DbProjectsWorkspace = {
  serverHost: string;
  postgresqlRunning: boolean;
  redisRunning: boolean;
  bothServicesReady: boolean;
  projects: DbProjectSummary[];
};

export type MeshDbResourceCandidate = {
  engine: string;
  resourceName: string;
  displayName: string;
  detail: string | null;
  alreadyLinked: boolean;
  localProjectId: string | null;
};

export type DiscoverMeshDbResourcesResult = {
  serverHost: string;
  postgresql: MeshDbResourceCandidate[];
  redis: MeshDbResourceCandidate[];
  localProjects: DbProjectSummary[];
};

export type DeleteDbProjectResult = {
  id: string;
  deleted: boolean;
  message: string;
};

export type WorkspaceDbDirectUrls = {
  postgresqlUrl: string | null;
  redisUrl: string | null;
  postgresqlName: string | null;
  redisName: string | null;
};

export type ConfigureRemoteAccessResult = {
  postgresqlConfigured: boolean;
  postgresqlMessage: string;
  redisConfigured: boolean;
  redisMessage: string;
  success: boolean;
  message: string;
};

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** index;
  return `${value >= 10 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}
