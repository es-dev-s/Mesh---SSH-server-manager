use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use thiserror::Error;
use url::Url;
use uuid::Uuid;

use super::connection::{SshConnection, SshError};
use super::db_projects;
use super::profiles;
use super::script::wrap_bash;
use crate::store::AppStore;

const BACKUP_ROOT: &str = "$HOME/mesh-backups";

#[derive(Debug, Error)]
pub enum BackupError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("{0}")]
    Operation(String),
}

impl From<String> for BackupError {
    fn from(value: String) -> Self {
        BackupError::Operation(value)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupStep {
    pub id: String,
    pub label: String,
    pub status: String,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupEntry {
    pub id: String,
    pub engine: String,
    pub resource_name: String,
    pub file_name: String,
    pub remote_path: String,
    pub size_bytes: u64,
    pub created_at: String,
    pub sha256: String,
    pub table_count: Option<u32>,
    pub row_count: Option<u64>,
    pub redis_db_index: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupListResult {
    pub server_host: String,
    pub backups: Vec<BackupEntry>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TableStat {
    pub table: String,
    pub row_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresStatsSnapshot {
    pub database: String,
    pub table_count: u32,
    pub total_rows: u64,
    pub tables: Vec<TableStat>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationVerification {
    pub source: PostgresStatsSnapshot,
    pub target_before: PostgresStatsSnapshot,
    pub target_after: PostgresStatsSnapshot,
    pub dump_sha256: String,
    pub dump_bytes: u64,
    pub matched: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupOperationResult {
    pub success: bool,
    pub message: String,
    pub steps: Vec<BackupStep>,
    pub backup: Option<BackupEntry>,
    pub verification: Option<MigrationVerification>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDbBackupInput {
    pub engine: String,
    pub resource_name: String,
    pub redis_db_index: Option<u32>,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreDbBackupInput {
    pub remote_path: String,
    pub target_resource_name: String,
    pub confirm_name: String,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigratePostgresFromUrlInput {
    pub db_project_id: String,
    pub source_url: String,
    pub confirm_project_name: String,
    pub allow_target_overwrite: bool,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone)]
struct ParsedPostgresUrl {
    host: String,
    port: u16,
    user: String,
    password: String,
    database: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigratePostgresInput {
    pub source_database: String,
    pub target_database: String,
    pub confirm_target_name: String,
    pub allow_target_overwrite: bool,
    pub sudo_password: Option<String>,
}

pub async fn list_backups(
    connection: &SshConnection,
    server_host: &str,
) -> Result<BackupListResult, BackupError> {
    let body = format!(
        r#"set -euo pipefail
ROOT={BACKUP_ROOT}
mkdir -p "$ROOT/postgresql" "$ROOT/redis"
find "$ROOT" -type f \( -name '*.dump' -o -name '*.meshredis' -o -name '*.meta' \) 2>/dev/null | sort -r | while read -r file; do
  base=$(basename "$file")
  dir=$(dirname "$file")
  rel=${{dir#"$ROOT/"}}
  engine="postgresql"
  case "$file" in
    *.meshredis) engine="redis" ;;
    *.dump) engine="postgresql" ;;
    *.meta) continue ;;
  esac
  size=$(stat -c%s "$file" 2>/dev/null || stat -f%z "$file" 2>/dev/null || echo 0)
  sha=$(sha256sum "$file" 2>/dev/null | awk '{{print $1}}' || shasum -a 256 "$file" 2>/dev/null | awk '{{print $1}}' || echo "")
  ts=$(stat -c%Y "$file" 2>/dev/null || stat -f%m "$file" 2>/dev/null || echo 0)
  resource=$(echo "$rel" | cut -d/ -f2- | cut -d/ -f1)
  table_count=""
  row_count=""
  redis_db=""
  meta="${{file%.dump}}.meta"
  meta="${{meta%.meshredis}}.meta"
  if [ -f "$meta" ]; then
    table_count=$(grep '^table_count=' "$meta" | cut -d= -f2-)
    row_count=$(grep '^row_count=' "$meta" | cut -d= -f2-)
    redis_db=$(grep '^redis_db_index=' "$meta" | cut -d= -f2-)
  fi
  echo "MESH_BACKUP|$engine|$resource|$base|$file|$size|$ts|$sha|$table_count|$row_count|$redis_db"
done"#
    );
    let payload = connection.exec(&wrap_bash(&body)).await?;
    let mut backups = Vec::new();
    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let Some(rest) = line.strip_prefix("MESH_BACKUP|") else {
            continue;
        };
        let parts: Vec<&str> = rest.splitn(11, '|').collect();
        if parts.len() < 8 {
            continue;
        }
        let engine = parts[0].to_string();
        let resource_name = parts[1].to_string();
        let file_name = parts[2].to_string();
        let remote_path = parts[3].to_string();
        let size_bytes = parts[4].parse().unwrap_or(0);
        let created_at = parts[5].parse::<i64>().unwrap_or(0).to_string();
        let sha256 = parts[6].to_string();
        let table_count = parts.get(7).and_then(|v| v.parse().ok());
        let row_count = parts.get(8).and_then(|v| v.parse().ok());
        let redis_db_index = parts.get(9).and_then(|v| v.parse().ok());
        backups.push(BackupEntry {
            id: format!("{resource_name}:{file_name}"),
            engine,
            resource_name,
            file_name,
            remote_path,
            size_bytes,
            created_at,
            sha256,
            table_count,
            row_count,
            redis_db_index,
        });
    }
    Ok(BackupListResult {
        server_host: server_host.to_string(),
        backups,
    })
}

pub async fn create_backup(
    connection: &SshConnection,
    input: CreateDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    let engine = input.engine.trim().to_lowercase();
    match engine.as_str() {
        "postgresql" | "postgres" => create_postgres_backup(connection, &input).await,
        "redis" => create_redis_backup(connection, &input).await,
        _ => Err(BackupError::Operation(format!(
            "Unsupported engine \"{}\". Use postgresql or redis.",
            input.engine
        ))),
    }
}

pub async fn restore_backup(
    connection: &SshConnection,
    input: RestoreDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    if input.confirm_name.trim() != input.target_resource_name.trim() {
        return Err(BackupError::Operation(
            "Confirmation name must exactly match the target database/resource name.".into(),
        ));
    }
    if input.remote_path.contains("..") {
        return Err(BackupError::Operation("Invalid backup path.".into()));
    }
    if input.remote_path.ends_with(".dump") {
        restore_postgres_backup(connection, &input).await
    } else if input.remote_path.ends_with(".meshredis") {
        restore_redis_backup(connection, &input).await
    } else {
        Err(BackupError::Operation(
            "Unknown backup format. Expected .dump (PostgreSQL) or .meshredis (Redis).".into(),
        ))
    }
}

pub async fn migrate_postgresql_from_url(
    store: &AppStore,
    connection: &SshConnection,
    input: MigratePostgresFromUrlInput,
) -> Result<BackupOperationResult, BackupError> {
    let _profile_id = profiles::active_profile_id(store)
        .map_err(BackupError::Operation)?
        .ok_or_else(|| BackupError::Operation("Select an SSH profile first".into()))?;
    let detail = db_projects::get_detail(store, &input.db_project_id)
        .map_err(BackupError::Operation)?;
    if detail.project.engine != "postgresql" {
        return Err(BackupError::Operation(
            "Migrations are only available for PostgreSQL projects.".into(),
        ));
    }
    if input.confirm_project_name.trim() != detail.project.name {
        return Err(BackupError::Operation(format!(
            "Type \"{}\" exactly to confirm migration.",
            detail.project.name
        )));
    }

    let parsed = parse_postgres_url(&input.source_url)?;
    let target = sanitize_pg_name(&detail.project.resource_name)?;
    let staging_id = Uuid::new_v4().simple().to_string();
    let dump_path = format!("{BACKUP_ROOT}/migrations/staging/{staging_id}.dump");

    let src_host = bash_double(&parsed.host);
    let src_port = parsed.port;
    let src_user = bash_double(&parsed.user);
    let src_pass_b64 = STANDARD.encode(parsed.password.as_bytes());
    let src_db = bash_double(&parsed.database);
    let target_q = bash_double(&target);
    let dump_q = bash_double(&dump_path);
    let allow_overwrite = if input.allow_target_overwrite {
        "yes"
    } else {
        "no"
    };

    let body = format!(
        r#"set -euo pipefail
{sudo}
SRC_HOST={src_host}
SRC_PORT={src_port}
SRC_USER={src_user}
SRC_PASS="$(printf '%s' '{src_pass_b64}' | base64 -d 2>/dev/null || true)"
SRC_DB={src_db}
TGT={target_q}
DUMP={dump_q}
ROOT={BACKUP_ROOT}
mkdir -p "$ROOT/migrations/staging"

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

remote_pg_stats() {{
  export PGPASSWORD="$SRC_PASS"
  psql -h "$SRC_HOST" -p "$SRC_PORT" -U "$SRC_USER" -d "$SRC_DB" -v ON_ERROR_STOP=1 -tAc "
    SELECT c.relname || '|' || COALESCE(s.n_live_tup, 0)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind = 'r'
    ORDER BY c.relname;
  " 2>/dev/null | while IFS='|' read -r tbl rows; do
    [ -z "$tbl" ] && continue
    echo "MESH_PG_STAT|source|$tbl|$rows"
  done
}}

mesh_pg_stats() {{
  local DB="$1"
  run_sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -tAc "
    SELECT c.relname || '|' || COALESCE(s.n_live_tup, 0)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND c.relkind = 'r'
    ORDER BY c.relname;
  " 2>/dev/null | while IFS='|' read -r tbl rows; do
    [ -z "$tbl" ] && continue
    echo "MESH_PG_STAT|$DB|$tbl|$rows"
  done
}}

mesh_step "verify-source" "running" "Connecting to source URL (read-only)"
export PGPASSWORD="$SRC_PASS"
if ! psql -h "$SRC_HOST" -p "$SRC_PORT" -U "$SRC_USER" -d "$SRC_DB" -c "SELECT 1" >/dev/null 2>&1; then
  mesh_step "verify-source" "failed" "Cannot connect to source PostgreSQL URL"
  exit 1
fi
remote_pg_stats

mesh_step "verify-target" "running" "Reading this project's database (read-only)"
if ! run_sudo -u postgres psql -d "$TGT" -c "SELECT 1" >/dev/null 2>&1; then
  mesh_step "verify-target" "failed" "Cannot connect to target database"
  exit 1
fi
TARGET_ROWS=$(run_sudo -u postgres psql -d "$TGT" -tAc "SELECT COALESCE(SUM(n_live_tup),0) FROM pg_stat_user_tables;" 2>/dev/null | tr -d '[:space:]')
TARGET_ROWS=${{TARGET_ROWS:-0}}
mesh_pg_stats "$TGT"
if [ "$TARGET_ROWS" != "0" ] && [ "{allow_overwrite}" != "yes" ]; then
  mesh_step "verify-target" "failed" "Project database is not empty ($TARGET_ROWS rows). Enable replace to proceed."
  exit 1
fi

mesh_step "dump-source" "running" "Creating read-only dump from source URL"
export PGPASSWORD="$SRC_PASS"
pg_dump -h "$SRC_HOST" -p "$SRC_PORT" -U "$SRC_USER" -d "$SRC_DB" \
  -Fc --no-owner --no-acl --quote-all-identifiers --serializable-deferrable -f "$DUMP"
DUMP_BYTES=$(stat -c%s "$DUMP" 2>/dev/null || stat -f%z "$DUMP")
DUMP_SHA=$(sha256sum "$DUMP" 2>/dev/null | awk '{{print $1}}' || shasum -a 256 "$DUMP" | awk '{{print $1}}')
echo "MESH_DUMP|$DUMP_SHA|$DUMP_BYTES"
mesh_step "dump-source" "done" "Dump $DUMP_BYTES bytes, sha256 $DUMP_SHA"

mesh_step "restore-target" "running" "Cloning into project database (source untouched)"
if [ "{allow_overwrite}" = "yes" ] && [ "$TARGET_ROWS" != "0" ]; then
  run_sudo -u postgres pg_restore --no-owner --no-acl --exit-on-error --clean --if-exists -d "$TGT" "$DUMP"
else
  run_sudo -u postgres pg_restore --no-owner --no-acl --exit-on-error -d "$TGT" "$DUMP"
fi
mesh_step "restore-target" "done" "Clone completed"

mesh_step "verify-result" "running" "Verifying project database matches source"
mesh_pg_stats "$TGT"
mesh_step "verify-result" "done" "Verification complete"
echo "MESH_BACKUP|ok|migration"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
    );

    parse_operation_result(connection, &body, true).await
}

pub async fn migrate_postgresql(
    connection: &SshConnection,
    input: MigratePostgresInput,
) -> Result<BackupOperationResult, BackupError> {
    let source = sanitize_pg_name(&input.source_database)?;
    let target = sanitize_pg_name(&input.target_database)?;
    if source == target {
        return Err(BackupError::Operation(
            "Source and target databases must be different.".into(),
        ));
    }
    if input.confirm_target_name.trim() != target {
        return Err(BackupError::Operation(format!(
            "Type \"{target}\" exactly to confirm migration into the target database."
        )));
    }

    let staging_id = Uuid::new_v4().simple().to_string();
    let dump_path = format!("{BACKUP_ROOT}/migrations/staging/{staging_id}.dump");
    let body = format!(
        r#"set -euo pipefail
{sudo}
SRC={source_q}
TGT={target_q}
DUMP={dump_q}
ROOT={BACKUP_ROOT}
mkdir -p "$ROOT/migrations/staging"

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

mesh_pg_stats() {{
  DB="$1"
  run_sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 -tAc "
    SELECT c.relname || '|' || COALESCE(s.n_live_tup, 0)
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
    WHERE n.nspname = 'public' AND c.relkind = 'r'
    ORDER BY c.relname;
  " 2>/dev/null | while IFS='|' read -r tbl rows; do
    [ -z "$tbl" ] && continue
    echo "MESH_PG_STAT|$DB|$tbl|$rows"
  done
}}

mesh_step "verify-source" "running" "Reading source statistics (read-only)"
if ! run_sudo -u postgres psql -d "$SRC" -c "SELECT 1" >/dev/null 2>&1; then
  mesh_step "verify-source" "failed" "Cannot connect to source database"
  exit 1
fi
mesh_pg_stats "$SRC"

mesh_step "verify-target" "running" "Reading target statistics (read-only)"
if ! run_sudo -u postgres psql -d "$TGT" -c "SELECT 1" >/dev/null 2>&1; then
  mesh_step "verify-target" "failed" "Cannot connect to target database"
  exit 1
fi
TARGET_ROWS=$(run_sudo -u postgres psql -d "$TGT" -tAc "SELECT COALESCE(SUM(n_live_tup),0) FROM pg_stat_user_tables;" 2>/dev/null | tr -d '[:space:]')
TARGET_ROWS=${{TARGET_ROWS:-0}}
mesh_pg_stats "$TGT"
if [ "$TARGET_ROWS" != "0" ] && [ "{allow_overwrite}" != "yes" ]; then
  mesh_step "verify-target" "failed" "Target database is not empty ($TARGET_ROWS rows). Enable overwrite to proceed."
  exit 1
fi

mesh_step "dump-source" "running" "Creating read-only dump from source"
run_sudo -u postgres pg_dump -Fc --no-owner --no-acl --quote-all-identifiers -d "$SRC" -f "$DUMP"
DUMP_BYTES=$(stat -c%s "$DUMP" 2>/dev/null || stat -f%z "$DUMP")
DUMP_SHA=$(sha256sum "$DUMP" 2>/dev/null | awk '{{print $1}}' || shasum -a 256 "$DUMP" | awk '{{print $1}}')
echo "MESH_DUMP|$DUMP_SHA|$DUMP_BYTES"
mesh_step "dump-source" "done" "Dump $DUMP_BYTES bytes, sha256 $DUMP_SHA"

mesh_step "restore-target" "running" "Restoring dump into target (source untouched)"
if [ "{allow_overwrite}" = "yes" ] && [ "$TARGET_ROWS" != "0" ]; then
  run_sudo -u postgres pg_restore --no-owner --no-acl --exit-on-error --clean --if-exists -d "$TGT" "$DUMP"
else
  run_sudo -u postgres pg_restore --no-owner --no-acl --exit-on-error -d "$TGT" "$DUMP"
fi
mesh_step "restore-target" "done" "Restore completed"

mesh_step "verify-result" "running" "Verifying target matches source"
mesh_pg_stats "$TGT"
mesh_step "verify-result" "done" "Verification pass complete"
echo "MESH_BACKUP|ok|migration"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
        source_q = bash_double(&source),
        target_q = bash_double(&target),
        dump_q = bash_double(&dump_path),
        allow_overwrite = if input.allow_target_overwrite {
            "yes"
        } else {
            "no"
        },
    );

    parse_operation_result(connection, &body, true).await
}

async fn create_postgres_backup(
    connection: &SshConnection,
    input: &CreateDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    let db = sanitize_pg_name(&input.resource_name)?;
    let ts = chrono_like_ts();
    let dump_path = format!("{BACKUP_ROOT}/postgresql/{db}/{ts}.dump");
    let meta_path = format!("{BACKUP_ROOT}/postgresql/{db}/{ts}.meta");
    let body = format!(
        r#"set -euo pipefail
{sudo}
DB={db_q}
DUMP={dump_q}
META={meta_q}
ROOT={BACKUP_ROOT}
mkdir -p "$(dirname "$DUMP")"

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

mesh_step "stats" "running" "Collecting read-only statistics"
TABLES=$(run_sudo -u postgres psql -d "$DB" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_catalog='$DB' AND table_schema='public';" | tr -d '[:space:]')
ROWS=$(run_sudo -u postgres psql -d "$DB" -tAc "SELECT COALESCE(SUM(n_live_tup),0) FROM pg_stat_user_tables;" | tr -d '[:space:]')
mesh_step "stats" "done" "$TABLES tables, $ROWS rows"

mesh_step "dump" "running" "Running pg_dump (read-only)"
run_sudo -u postgres pg_dump -Fc --no-owner --no-acl --quote-all-identifiers -d "$DB" -f "$DUMP"
BYTES=$(stat -c%s "$DUMP" 2>/dev/null || stat -f%z "$DUMP")
SHA=$(sha256sum "$DUMP" 2>/dev/null | awk '{{print $1}}' || shasum -a 256 "$DUMP" | awk '{{print $1}}')
{{
  echo "engine=postgresql"
  echo "resource_name=$DB"
  echo "table_count=$TABLES"
  echo "row_count=$ROWS"
  echo "sha256=$SHA"
  echo "bytes=$BYTES"
}} > "$META"
echo "MESH_BACKUP_FILE|postgresql|$DB|$(basename "$DUMP")|$DUMP|$BYTES|$SHA|$TABLES|$ROWS|"
mesh_step "dump" "done" "Backup saved ($BYTES bytes)"
echo "MESH_BACKUP|ok|backup"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
        db_q = bash_double(&db),
        dump_q = bash_double(&dump_path),
        meta_q = bash_double(&meta_path),
    );
    parse_operation_result(connection, &body, false).await
}

async fn create_redis_backup(
    connection: &SshConnection,
    input: &CreateDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    let db_index = input.redis_db_index.unwrap_or(0);
    let ts = chrono_like_ts();
    let out_path = format!(
        "{BACKUP_ROOT}/redis/db-{db_index}/{ts}.meshredis"
    );
    let meta_path = format!("{BACKUP_ROOT}/redis/db-{db_index}/{ts}.meta");
    let body = format!(
        r#"set -euo pipefail
{sudo}
DB={db_index}
OUT={out_q}
META={meta_q}
mkdir -p "$(dirname "$OUT")"

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

mesh_step "scan" "running" "Scanning Redis DB $DB (read-only)"
: > "$OUT"
KEYS=0
while IFS= read -r key; do
  [ -z "$key" ] && continue
  KEYS=$((KEYS+1))
  ttl=$(redis-cli -n "$DB" PTTL "$key" 2>/dev/null | tr -d '[:space:]')
  dump=$(redis-cli -n "$DB" --raw DUMP "$key" 2>/dev/null | base64 -w0 2>/dev/null || redis-cli -n "$DB" --raw DUMP "$key" 2>/dev/null | base64 | tr -d '\n')
  printf '%s|MESH_REDIS_KEY|%s|%s\n' "$key" "$ttl" "$dump" >> "$OUT"
done < <(redis-cli -n "$DB" --scan 2>/dev/null)
BYTES=$(stat -c%s "$OUT" 2>/dev/null || stat -f%z "$OUT")
SHA=$(sha256sum "$OUT" 2>/dev/null | awk '{{print $1}}' || shasum -a 256 "$OUT" | awk '{{print $1}}')
{{
  echo "engine=redis"
  echo "resource_name=db-$DB"
  echo "redis_db_index=$DB"
  echo "row_count=$KEYS"
  echo "sha256=$SHA"
  echo "bytes=$BYTES"
}} > "$META"
echo "MESH_BACKUP_FILE|redis|db-$DB|$(basename "$OUT")|$OUT|$BYTES|$SHA||$KEYS|$DB"
mesh_step "scan" "done" "Backed up $KEYS keys ($BYTES bytes)"
echo "MESH_BACKUP|ok|backup"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
        out_q = bash_double(&out_path),
        meta_q = bash_double(&meta_path),
    );
    parse_operation_result(connection, &body, false).await
}

async fn restore_postgres_backup(
    connection: &SshConnection,
    input: &RestoreDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    let target = sanitize_pg_name(&input.target_resource_name)?;
    let dump = bash_escape_path(&input.remote_path);
    let body = format!(
        r#"set -euo pipefail
{sudo}
TGT={target_q}
DUMP={dump_q}

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

if [ ! -f "$DUMP" ]; then
  mesh_step "restore" "failed" "Backup file not found"
  exit 1
fi

mesh_step "restore" "running" "Restoring PostgreSQL backup into $TGT"
run_sudo -u postgres pg_restore --no-owner --no-acl --exit-on-error -d "$TGT" "$DUMP"
mesh_step "restore" "done" "Restore completed"
echo "MESH_BACKUP|ok|restore"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
        target_q = bash_double(&target),
        dump_q = bash_double(&dump),
    );
    parse_operation_result(connection, &body, false).await
}

async fn restore_redis_backup(
    connection: &SshConnection,
    input: &RestoreDbBackupInput,
) -> Result<BackupOperationResult, BackupError> {
    let db_index = input
        .target_resource_name
        .trim()
        .strip_prefix("db-")
        .and_then(|v| v.parse::<u32>().ok())
        .ok_or_else(|| {
            BackupError::Operation(
                "Target must be a Redis DB index like db-0, db-1, etc.".into(),
            )
        })?;
    let backup = bash_escape_path(&input.remote_path);
    let body = format!(
        r#"set -euo pipefail
{sudo}
DB={db_index}
BACKUP={backup_q}

mesh_step() {{ echo "MESH_BACKUP_STEP|$1|$2|$3"; }}

if [ ! -f "$BACKUP" ]; then
  mesh_step "restore" "failed" "Backup file not found"
  exit 1
fi

mesh_step "restore" "running" "Restoring Redis keys into DB $DB"
while IFS='|' read -r key tag ttl b64; do
  [ -z "$key" ] && continue
  [ "$tag" != "MESH_REDIS_KEY" ] && continue
  payload=$(printf '%s' "$b64" | base64 -d 2>/dev/null || printf '%s' "$b64" | base64 -D)
  if [ "$ttl" = "-1" ] || [ "$ttl" = "-2" ]; then
    redis-cli -n "$DB" RESTORE "$key" 0 "$payload" REPLACE >/dev/null
  else
    redis-cli -n "$DB" RESTORE "$key" "$ttl" "$payload" REPLACE >/dev/null
  fi
done < "$BACKUP"
mesh_step "restore" "done" "Restore completed"
echo "MESH_BACKUP|ok|restore"
"#,
        sudo = sudo_helpers(input.sudo_password.as_deref()),
        backup_q = bash_double(&backup),
    );
    parse_operation_result(connection, &body, false).await
}

async fn parse_operation_result(
    connection: &SshConnection,
    body: &str,
    migration: bool,
) -> Result<BackupOperationResult, BackupError> {
    let payload = connection.exec(&wrap_bash(body)).await?;
    if payload.contains("MESH_BACKUP|fail|") {
        let detail = payload
            .lines()
            .find(|line| line.contains("MESH_BACKUP|fail|"))
            .or_else(|| {
                payload
                    .lines()
                    .rev()
                    .find(|line| line.contains("|failed|"))
            })
            .unwrap_or("Backup operation failed")
            .to_string();
        return Ok(BackupOperationResult {
            success: false,
            message: detail.replace("MESH_BACKUP|fail|", "").trim().to_string(),
            steps: parse_steps(&payload),
            backup: parse_backup_file_line(&payload),
            verification: if migration {
                parse_verification(&payload)
            } else {
                None
            },
        });
    }

    let steps = parse_steps(&payload);
    let failed_step = steps.iter().find(|step| step.status == "failed");
    if payload.contains("MESH_BACKUP|ok|") && failed_step.is_none() {
        let verification = if migration {
            parse_verification(&payload)
        } else {
            None
        };
        let matched = verification.as_ref().map(|v| v.matched).unwrap_or(true);
        return Ok(BackupOperationResult {
            success: matched,
            message: if migration {
                verification
                    .as_ref()
                    .map(|v| v.message.clone())
                    .unwrap_or_else(|| "Migration completed.".into())
            } else {
                "Backup operation completed.".into()
            },
            steps,
            backup: parse_backup_file_line(&payload),
            verification,
        });
    }

    Ok(BackupOperationResult {
        success: false,
        message: payload
            .lines()
            .rev()
            .find(|line| !line.is_empty())
            .unwrap_or("Backup operation failed")
            .to_string(),
        steps,
        backup: parse_backup_file_line(&payload),
        verification: if migration {
            parse_verification(&payload)
        } else {
            None
        },
    })
}

fn parse_steps(payload: &str) -> Vec<BackupStep> {
    payload
        .lines()
        .filter_map(|line| {
            let rest = line.strip_prefix("MESH_BACKUP_STEP|")?;
            let parts: Vec<&str> = rest.splitn(4, '|').collect();
            if parts.len() < 3 {
                return None;
            }
            Some(BackupStep {
                id: parts[0].to_string(),
                label: parts[0].replace('-', " "),
                status: parts[1].to_string(),
                detail: parts.get(2).filter(|v| !v.is_empty()).map(|v| (*v).to_string()),
            })
        })
        .collect()
}

fn parse_backup_file_line(payload: &str) -> Option<BackupEntry> {
    let line = payload.lines().find(|line| line.starts_with("MESH_BACKUP_FILE|"))?;
    let rest = line.strip_prefix("MESH_BACKUP_FILE|")?;
    let parts: Vec<&str> = rest.splitn(9, '|').collect();
    if parts.len() < 7 {
        return None;
    }
    Some(BackupEntry {
        id: format!("{}:{}", parts[1], parts[2]),
        engine: parts[0].to_string(),
        resource_name: parts[1].to_string(),
        file_name: parts[2].to_string(),
        remote_path: parts[3].to_string(),
        size_bytes: parts[4].parse().unwrap_or(0),
        created_at: chrono_like_ts(),
        sha256: parts[5].to_string(),
        table_count: parts.get(6).and_then(|v| v.parse().ok()),
        row_count: parts.get(7).and_then(|v| v.parse().ok()),
        redis_db_index: parts.get(8).and_then(|v| v.parse().ok()),
    })
}

fn parse_verification(payload: &str) -> Option<MigrationVerification> {
    let mut source_tables = Vec::new();
    let mut target_before = Vec::new();
    let mut target_after = Vec::new();
    let mut source_db = String::new();
    let mut target_db = String::new();
    let mut dump_sha256 = String::new();
    let mut dump_bytes = 0u64;
    let mut phase = "source";

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_DUMP|") {
            let parts: Vec<&str> = rest.splitn(2, '|').collect();
            dump_sha256 = parts.first().unwrap_or(&"").to_string();
            dump_bytes = parts.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
            continue;
        }
        if line.contains("MESH_BACKUP_STEP|verify-target|") {
            phase = "target_before";
            continue;
        }
        if line.contains("MESH_BACKUP_STEP|restore-target|") {
            phase = "target_after";
            continue;
        }
        let Some(rest) = line.strip_prefix("MESH_PG_STAT|") else {
            continue;
        };
        let parts: Vec<&str> = rest.splitn(3, '|').collect();
        if parts.len() < 3 {
            continue;
        }
        let db = parts[0].to_string();
        let table = parts[1].to_string();
        let rows: u64 = parts[2].parse().unwrap_or(0);
        let stat = TableStat { table, row_count: rows };
        match phase {
            "source" => {
                source_db = db.clone();
                source_tables.push(stat);
            }
            "target_before" => {
                target_db = db.clone();
                target_before.push(stat);
            }
            _ => {
                target_db = db.clone();
                target_after.push(stat);
            }
        }
    }

    if source_tables.is_empty() {
        return None;
    }

    let source = snapshot_from_tables(&source_db, source_tables);
    let target_before_snap = snapshot_from_tables(&target_db, target_before);
    let target_after_snap = snapshot_from_tables(&target_db, target_after);
    let matched = source.tables == target_after_snap.tables
        && source.total_rows == target_after_snap.total_rows;
    let message = if matched {
        format!(
            "Migration verified: {} tables, {} rows copied exactly.",
            source.table_count, source.total_rows
        )
    } else {
        "Migration completed but verification mismatch detected. Review table statistics.".into()
    };

    Some(MigrationVerification {
        source,
        target_before: target_before_snap,
        target_after: target_after_snap,
        dump_sha256,
        dump_bytes,
        matched,
        message,
    })
}

fn snapshot_from_tables(database: &str, tables: Vec<TableStat>) -> PostgresStatsSnapshot {
    let total_rows = tables.iter().map(|table| table.row_count).sum();
    PostgresStatsSnapshot {
        database: database.to_string(),
        table_count: tables.len() as u32,
        total_rows,
        tables,
    }
}

fn sanitize_pg_name(name: &str) -> Result<String, BackupError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(BackupError::Operation("Database name is required.".into()));
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
    {
        return Err(BackupError::Operation(
            "Database name contains invalid characters.".into(),
        ));
    }
    Ok(trimmed.to_string())
}

fn parse_postgres_url(raw: &str) -> Result<ParsedPostgresUrl, BackupError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(BackupError::Operation("PostgreSQL URL is required.".into()));
    }
    let parsed = Url::parse(trimmed)
        .map_err(|error| BackupError::Operation(format!("Invalid PostgreSQL URL: {error}")))?;
    let scheme = parsed.scheme();
    if scheme != "postgres" && scheme != "postgresql" {
        return Err(BackupError::Operation(
            "URL must use postgres:// or postgresql:// scheme.".into(),
        ));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| BackupError::Operation("URL is missing a host.".into()))?
        .to_string();
    let port = parsed.port().unwrap_or(5432);
    let user = if parsed.username().is_empty() {
        "postgres".to_string()
    } else {
        parsed.username().to_string()
    };
    let password = parsed.password().unwrap_or("").to_string();
    let database = parsed
        .path()
        .trim_start_matches('/')
        .split('?')
        .next()
        .unwrap_or("")
        .to_string();
    if database.is_empty() {
        return Err(BackupError::Operation(
            "URL must include a database name in the path.".into(),
        ));
    }
    sanitize_pg_name(&database)?;
    Ok(ParsedPostgresUrl {
        host,
        port,
        user,
        password,
        database,
    })
}

fn bash_double(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

fn bash_escape_path(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn sudo_helpers(sudo_password: Option<&str>) -> String {
    let pass_b64 = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| STANDARD.encode(value.as_bytes()))
        .unwrap_or_default();
    format!(
        r#"SUDO_PASS="$(printf '%s' '{pass_b64}' | base64 -d 2>/dev/null || true)"
run_sudo() {{
  if sudo -n true >/dev/null 2>&1; then sudo "$@"; return; fi
  if [ -n "$SUDO_PASS" ]; then printf '%s\n' "$SUDO_PASS" | sudo -S "$@"; return; fi
  echo "MESH_BACKUP|fail|sudo required for database operations"
  exit 1
}}"#
    )
}

fn chrono_like_ts() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    format!("{secs}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_pg_name_rejects_empty() {
        assert!(sanitize_pg_name("  ").is_err());
    }

    #[test]
    fn parse_verification_detects_match() {
        let payload = "\
MESH_PG_STAT|source|users|10
MESH_PG_STAT|source|orders|5
MESH_BACKUP_STEP|verify-target|running|x
MESH_PG_STAT|dst|users|0
MESH_BACKUP_STEP|restore-target|running|x
MESH_PG_STAT|dst|users|10
MESH_PG_STAT|dst|orders|5
MESH_DUMP|abc|1234";
        let verification = parse_verification(payload).expect("verification");
        assert!(verification.matched);
        assert_eq!(verification.source.total_rows, 15);
    }

    #[test]
    fn parse_postgres_url_accepts_standard_connection_string() {
        let parsed = parse_postgres_url("postgresql://app:secret@db.example.com:5432/production")
            .expect("url");
        assert_eq!(parsed.host, "db.example.com");
        assert_eq!(parsed.port, 5432);
        assert_eq!(parsed.user, "app");
        assert_eq!(parsed.password, "secret");
        assert_eq!(parsed.database, "production");
    }
}