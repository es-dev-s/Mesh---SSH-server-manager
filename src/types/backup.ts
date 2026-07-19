export type BackupStep = {
  id: string;
  label: string;
  status: string;
  detail?: string | null;
};

export type BackupEntry = {
  id: string;
  engine: string;
  resourceName: string;
  fileName: string;
  remotePath: string;
  sizeBytes: number;
  createdAt: string;
  sha256: string;
  tableCount?: number | null;
  rowCount?: number | null;
  redisDbIndex?: number | null;
};

export type BackupListResult = {
  serverHost: string;
  backups: BackupEntry[];
};

export type TableStat = {
  table: string;
  rowCount: number;
};

export type PostgresStatsSnapshot = {
  database: string;
  tableCount: number;
  totalRows: number;
  tables: TableStat[];
};

export type MigrationVerification = {
  source: PostgresStatsSnapshot;
  targetBefore: PostgresStatsSnapshot;
  targetAfter: PostgresStatsSnapshot;
  dumpSha256: string;
  dumpBytes: number;
  matched: boolean;
  message: string;
};

export type BackupOperationResult = {
  success: boolean;
  message: string;
  steps: BackupStep[];
  backup?: BackupEntry | null;
  verification?: MigrationVerification | null;
};

export type CreateDbBackupInput = {
  engine: "postgresql" | "redis";
  resourceName: string;
  redisDbIndex?: number;
  sudoPassword?: string;
};

export type RestoreDbBackupInput = {
  remotePath: string;
  targetResourceName: string;
  confirmName: string;
  sudoPassword?: string;
};

export type MigratePostgresFromUrlInput = {
  dbProjectId: string;
  sourceUrl: string;
  confirmProjectName: string;
  allowTargetOverwrite: boolean;
  sudoPassword?: string;
};

export type MigratePostgresInput = {
  sourceDatabase: string;
  targetDatabase: string;
  confirmTargetName: string;
  allowTargetOverwrite: boolean;
  sudoPassword?: string;
};

export function formatBackupSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function formatBackupDate(unixSeconds: string): string {
  const value = Number(unixSeconds);
  if (!Number.isFinite(value) || value <= 0) return "Unknown";
  return new Date(value * 1000).toLocaleString();
}
