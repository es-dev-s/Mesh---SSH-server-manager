use serde::Serialize;
use thiserror::Error;

use super::connection::{SshConnection, SshError};

#[derive(Debug, Error)]
pub enum DatabaseScanError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("failed to parse database scan: {0}")]
    Parse(String),
    #[error("{0}")]
    Operation(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseServiceStatus {
    pub id: String,
    pub name: String,
    pub running: bool,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseOverview {
    pub server_host: String,
    pub fetched_at: String,
    pub postgresql: DatabaseServiceStatus,
    pub redis: DatabaseServiceStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresProject {
    pub name: String,
    pub size_bytes: u64,
    pub table_count: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresColumn {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_primary_key: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresTable {
    pub name: String,
    pub row_estimate: u64,
    pub columns: Vec<PostgresColumn>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresProjectDetail {
    pub name: String,
    pub size_bytes: u64,
    pub tables: Vec<PostgresTable>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostgresTablePreview {
    pub database: String,
    pub table: String,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RedisProject {
    pub db_index: u32,
    pub key_count: u64,
    pub expires: u64,
    pub sample_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInventory {
    pub server_host: String,
    pub fetched_at: String,
    pub postgresql: DatabaseServiceStatus,
    pub redis: DatabaseServiceStatus,
    pub postgres_projects: Vec<PostgresProject>,
    pub redis_projects: Vec<RedisProject>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceLogs {
    pub service_id: String,
    pub lines: Vec<String>,
}

const SCAN_SCRIPT: &str = r#"sh -lc '
port_listening() {
  PORT="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tln 2>/dev/null | grep -qE ":${PORT}( |$)"
    return $?
  fi
  if command -v netstat >/dev/null 2>&1; then
    netstat -tln 2>/dev/null | grep -qE ":${PORT}( |$)"
    return $?
  fi
  return 1
}

service_active() {
  NAME="$1"
  if ! command -v systemctl >/dev/null 2>&1; then
    return 1
  fi
  systemctl is-active --quiet "$NAME" 2>/dev/null
}

detect_postgresql() {
  if port_listening 5432 || port_listening 5433; then
    echo "MESH_DB|postgresql|1|listening"
    return
  fi
  if pgrep -x postgres >/dev/null 2>&1 || pgrep -f "[p]ostgres:" >/dev/null 2>&1; then
    echo "MESH_DB|postgresql|1|process"
    return
  fi
  if service_active postgresql || service_active postgresql@14-main || service_active postgresql@15-main; then
    echo "MESH_DB|postgresql|1|systemd"
    return
  fi
  echo "MESH_DB|postgresql|0|"
}

detect_redis() {
  if port_listening 6379; then
    echo "MESH_DB|redis|1|listening"
    return
  fi
  if pgrep -x redis-server >/dev/null 2>&1; then
    echo "MESH_DB|redis|1|process"
    return
  fi
  if service_active redis || service_active redis-server; then
    echo "MESH_DB|redis|1|systemd"
    return
  fi
  echo "MESH_DB|redis|0|"
}

detect_postgresql
detect_redis
'"#;

pub async fn scan_databases(
    connection: &SshConnection,
    server_host: &str,
) -> Result<DatabaseOverview, DatabaseScanError> {
    let payload = connection.exec(SCAN_SCRIPT).await?;
    parse_scan(server_host, &payload)
}

fn parse_scan(server_host: &str, payload: &str) -> Result<DatabaseOverview, DatabaseScanError> {
    let mut postgresql = default_status("postgresql", "PostgreSQL");
    let mut redis = default_status("redis", "Redis");

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_DB|") {
            let parts: Vec<&str> = rest.splitn(3, '|').collect();
            if parts.len() < 2 {
                continue;
            }
            let running = parts[1] == "1";
            let detail = parts
                .get(2)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_string());
            match parts[0] {
                "postgresql" => {
                    postgresql.running = running;
                    postgresql.detail = detail;
                }
                "redis" => {
                    redis.running = running;
                    redis.detail = detail;
                }
                _ => {}
            }
        }
    }

    Ok(DatabaseOverview {
        server_host: server_host.to_string(),
        fetched_at: unix_timestamp(),
        postgresql,
        redis,
    })
}

pub async fn fetch_inventory(
    connection: &SshConnection,
    server_host: &str,
) -> Result<DatabaseInventory, DatabaseScanError> {
    let overview = scan_databases(connection, server_host).await?;
    let script = r#"sh -lc '
pg_cmd() {
  if sudo -n true >/dev/null 2>&1; then sudo -u postgres psql -tAc "$1" 2>/dev/null; return; fi
  psql -U postgres -tAc "$1" 2>/dev/null
}
if command -v psql >/dev/null 2>&1 || sudo -n true >/dev/null 2>&1; then
  pg_cmd "SELECT datname || \"|\" || pg_database_size(datname) || \"|\" || (SELECT count(*) FROM information_schema.tables t WHERE t.table_catalog = datname AND t.table_schema = '\''public'\'') FROM pg_database WHERE datistemplate = false AND datname NOT IN ('\''postgres'\'', '\''template0'\'', '\''template1'\'')" | while IFS= read -r line; do
    [ -z "$line" ] && continue
    echo "MESH_PG|$line"
  done
fi
if command -v redis-cli >/dev/null 2>&1; then
  redis-cli INFO keyspace 2>/dev/null | grep "^db" | while IFS= read -r line; do
    echo "MESH_REDIS|$line"
  done
fi
'"#;
    let payload = connection.exec(script).await.unwrap_or_default();
    parse_inventory(server_host, overview, &payload)
}

pub async fn fetch_postgres_project(
    connection: &SshConnection,
    database: &str,
    mesh_user: Option<&str>,
    mesh_password: Option<&str>,
) -> Result<PostgresProjectDetail, DatabaseScanError> {
    validate_identifier(database)?;
    let db = shell_quote(database);
    let pg_auth = match (mesh_user, mesh_password) {
        (Some(user), Some(pass)) => format!(
            "PGPASSWORD={pass} psql -h 127.0.0.1 -U {user} -d {db} -tAc",
            pass = shell_quote(pass),
            user = shell_quote(user),
            db = db,
        ),
        _ => String::new(),
    };
    let pg_cmd_body = if pg_auth.is_empty() {
        format!(
            r#"pg_cmd() {{
  if sudo -n true >/dev/null 2>&1; then sudo -u postgres psql -d {db} -tAc "$1" 2>/dev/null; return; fi
  psql -U postgres -d {db} -tAc "$1" 2>/dev/null
}}"#,
            db = db,
        )
    } else {
        format!(
            r#"pg_cmd() {{
  {pg_auth} "$1" 2>/dev/null
}}"#
        )
    };
    let script = format!(
        r#"sh -lc '
{pg_cmd_body}
SIZE=$(pg_cmd "SELECT pg_database_size(current_database())")
echo "MESH_PG_META|$SIZE"
pg_cmd "SELECT tablename FROM pg_tables WHERE schemaname='\''public'\'' ORDER BY 1" | while IFS= read -r table; do
  [ -z "$table" ] && continue
  ROWS=$(pg_cmd "SELECT COUNT(*) FROM \"$table\"" 2>/dev/null || echo 0)
  echo "MESH_PG_TABLE|$table|$ROWS"
  pg_cmd "SELECT column_name || \"|\" || data_type || \"|\" || is_nullable || \"|\" || CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name WHERE tc.table_schema='\''public'\'' AND tc.table_name='\''$table'\'' AND tc.constraint_type='\''PRIMARY KEY'\'' AND kcu.column_name = columns.column_name) THEN 1 ELSE 0 END FROM information_schema.columns WHERE table_schema='\''public'\'' AND table_name='\''$table'\'' ORDER BY ordinal_position" | while IFS= read -r col; do
    [ -z "$col" ] && continue
    echo "MESH_PG_COL|$table|$col"
  done
done
'"#,
        pg_cmd_body = pg_cmd_body,
    );
    let payload = connection.exec(&script).await?;
    parse_postgres_project(database, &payload)
}

pub async fn fetch_postgres_table_preview(
    connection: &SshConnection,
    database: &str,
    table: &str,
    limit: u32,
    mesh_user: Option<&str>,
    mesh_password: Option<&str>,
) -> Result<PostgresTablePreview, DatabaseScanError> {
    validate_identifier(database)?;
    validate_identifier(table)?;
    let db = shell_quote(database);
    let tbl_sql = sql_ident(table);
    let limit = limit.clamp(1, 50);
    let pg_auth = match (mesh_user, mesh_password) {
        (Some(user), Some(pass)) => format!(
            "PGPASSWORD={pass} psql -h 127.0.0.1 -U {user} -d {db} -tAc",
            pass = shell_quote(pass),
            user = shell_quote(user),
            db = db,
        ),
        _ => String::new(),
    };
    let pg_cmd_body = if pg_auth.is_empty() {
        format!(
            r#"pg_cmd() {{
  if sudo -n true >/dev/null 2>&1; then sudo -u postgres psql -d {db} -tAc "$1" 2>/dev/null; return; fi
  psql -U postgres -d {db} -tAc "$1" 2>/dev/null
}}"#
        )
    } else {
        format!(
            r#"pg_cmd() {{
  {pg_auth} "$1" 2>/dev/null
}}"#
        )
    };
    let script = format!(
        r#"sh -lc '
{pg_cmd_body}
pg_cmd "SELECT column_name FROM information_schema.columns WHERE table_schema='\''public'\'' AND table_name='\''{table_name}'\'' ORDER BY ordinal_position" | while IFS= read -r col; do
  [ -z "$col" ] && continue
  echo "MESH_PREVIEW_COL|$col"
done
pg_cmd "SELECT row_to_json(t)::text FROM (SELECT * FROM {tbl_sql} LIMIT {limit}) t" 2>/dev/null | while IFS= read -r row; do
  [ -z "$row" ] && continue
  echo "MESH_PREVIEW_ROW|$row"
done
'"#,
        pg_cmd_body = pg_cmd_body,
        table_name = table,
        tbl_sql = tbl_sql,
        limit = limit,
    );
    let payload = connection.exec(&script).await?;
    parse_table_preview(database, table, &payload)
}

pub async fn fetch_redis_project(
    connection: &SshConnection,
    db_index: u32,
) -> Result<RedisProject, DatabaseScanError> {
    if db_index > 15 {
        return Err(DatabaseScanError::Operation("Invalid Redis DB index".into()));
    }
    let script = format!(
        r#"sh -lc '
if ! command -v redis-cli >/dev/null 2>&1; then exit 0; fi
INFO=$(redis-cli INFO keyspace 2>/dev/null | grep "^db{db_index}:" || true)
echo "MESH_REDIS|$INFO"
redis-cli -n {db_index} --scan 2>/dev/null | head -40 | while IFS= read -r key; do
  [ -z "$key" ] && continue
  echo "MESH_REDIS_KEY|$key"
done
'"#
    );
    let payload = connection.exec(&script).await?;
    parse_redis_project(db_index, &payload)
}

pub async fn fetch_service_logs(
    connection: &SshConnection,
    service_id: &str,
    lines: u32,
) -> Result<ServiceLogs, DatabaseScanError> {
    let unit = match service_id {
        "postgresql" => "postgresql",
        "redis" => "redis-server",
        "docker" => "docker",
        "nginx" => "nginx",
        _ => return Err(DatabaseScanError::Operation("Unknown service".into())),
    };
    let lines = lines.clamp(10, 200);
    let script = format!(
        r#"sh -lc '
UNIT={unit}
if command -v journalctl >/dev/null 2>&1; then
  if sudo -n true >/dev/null 2>&1; then
    sudo journalctl -u "$UNIT" -n {lines} --no-pager 2>/dev/null
  else
    journalctl -u "$UNIT" -n {lines} --no-pager 2>/dev/null
  fi
else
  echo "journalctl not available"
fi
'"#
    );
    let payload = connection.exec(&script).await.unwrap_or_default();
    Ok(ServiceLogs {
        service_id: service_id.to_string(),
        lines: payload
            .lines()
            .map(str::to_string)
            .filter(|line| !line.is_empty())
            .collect(),
    })
}

fn parse_inventory(
    server_host: &str,
    overview: DatabaseOverview,
    payload: &str,
) -> Result<DatabaseInventory, DatabaseScanError> {
    let mut postgres_projects = Vec::new();
    let mut redis_projects = Vec::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_PG|") {
            let parts: Vec<&str> = rest.splitn(3, '|').collect();
            if parts.len() < 2 {
                continue;
            }
            postgres_projects.push(PostgresProject {
                name: parts[0].to_string(),
                size_bytes: parts[1].parse().unwrap_or(0),
                table_count: parts.get(2).and_then(|v| v.parse().ok()).unwrap_or(0),
            });
        } else if let Some(rest) = line.strip_prefix("MESH_REDIS|") {
            if let Some(project) = parse_redis_keyspace_line(rest) {
                redis_projects.push(project);
            }
        }
    }

    Ok(DatabaseInventory {
        server_host: server_host.to_string(),
        fetched_at: unix_timestamp(),
        postgresql: overview.postgresql,
        redis: overview.redis,
        postgres_projects,
        redis_projects,
    })
}

fn parse_redis_keyspace_line(line: &str) -> Option<RedisProject> {
    // db0:keys=12,expires=3,avg_ttl=123
    let (index_part, stats) = line.split_once(':')?;
    let db_index: u32 = index_part.strip_prefix("db")?.parse().ok()?;
    let mut key_count = 0u64;
    let mut expires = 0u64;
    for part in stats.split(',') {
        if let Some(value) = part.strip_prefix("keys=") {
            key_count = value.parse().unwrap_or(0);
        } else if let Some(value) = part.strip_prefix("expires=") {
            expires = value.parse().unwrap_or(0);
        }
    }
    Some(RedisProject {
        db_index,
        key_count,
        expires,
        sample_keys: Vec::new(),
    })
}

fn parse_postgres_project(database: &str, payload: &str) -> Result<PostgresProjectDetail, DatabaseScanError> {
    let mut size_bytes = 0u64;
    let mut table_map: std::collections::HashMap<String, PostgresTable> = std::collections::HashMap::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_PG_META|") {
            size_bytes = rest.parse().unwrap_or(0);
        } else if let Some(rest) = line.strip_prefix("MESH_PG_TABLE|") {
            let parts: Vec<&str> = rest.splitn(2, '|').collect();
            if parts.len() < 2 {
                continue;
            }
            table_map.insert(
                parts[0].to_string(),
                PostgresTable {
                    name: parts[0].to_string(),
                    row_estimate: parts[1].parse().unwrap_or(0),
                    columns: Vec::new(),
                },
            );
        } else if let Some(rest) = line.strip_prefix("MESH_PG_COL|") {
            let parts: Vec<&str> = rest.splitn(3, '|').collect();
            if parts.len() < 3 {
                continue;
            }
            let table_name = parts[0].to_string();
            let col_parts: Vec<&str> = parts[2].splitn(4, '|').collect();
            if col_parts.len() < 4 {
                continue;
            }
            let column = PostgresColumn {
                name: col_parts[0].to_string(),
                data_type: col_parts[1].to_string(),
                nullable: col_parts[2] == "YES",
                is_primary_key: col_parts[3] == "1",
            };
            table_map
                .entry(table_name)
                .or_insert_with(|| PostgresTable {
                    name: parts[0].to_string(),
                    row_estimate: 0,
                    columns: Vec::new(),
                })
                .columns
                .push(column);
        }
    }

    let mut tables: Vec<PostgresTable> = table_map.into_values().collect();
    tables.sort_by(|a, b| a.name.cmp(&b.name));

    Ok(PostgresProjectDetail {
        name: database.to_string(),
        size_bytes,
        tables,
    })
}

fn parse_table_preview(
    database: &str,
    table: &str,
    payload: &str,
) -> Result<PostgresTablePreview, DatabaseScanError> {
    let mut columns = Vec::new();
    let mut raw_rows = Vec::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(col) = line.strip_prefix("MESH_PREVIEW_COL|") {
            columns.push(col.to_string());
        } else if let Some(row) = line.strip_prefix("MESH_PREVIEW_ROW|") {
            raw_rows.push(row.to_string());
        }
    }

    let mut rows = Vec::new();
    for row in raw_rows {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&row) {
            if let Some(obj) = value.as_object() {
                let mut row_values = Vec::new();
                if columns.is_empty() {
                    columns = obj.keys().map(|key| key.to_string()).collect();
                }
                for col in &columns {
                    let cell = obj
                        .get(col)
                        .map(value_to_cell)
                        .unwrap_or_else(|| "NULL".into());
                    row_values.push(cell);
                }
                rows.push(row_values);
            }
        }
    }

    Ok(PostgresTablePreview {
        database: database.to_string(),
        table: table.to_string(),
        columns,
        rows,
    })
}

fn parse_redis_project(db_index: u32, payload: &str) -> Result<RedisProject, DatabaseScanError> {
    let mut project = RedisProject {
        db_index,
        key_count: 0,
        expires: 0,
        sample_keys: Vec::new(),
    };

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_REDIS|") {
            if let Some(parsed) = parse_redis_keyspace_line(rest) {
                project.key_count = parsed.key_count;
                project.expires = parsed.expires;
            }
        } else if let Some(key) = line.strip_prefix("MESH_REDIS_KEY|") {
            project.sample_keys.push(key.to_string());
        }
    }

    Ok(project)
}

fn validate_identifier(value: &str) -> Result<(), DatabaseScanError> {
    if value.is_empty()
        || !value
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')
    {
        return Err(DatabaseScanError::Operation(format!(
            "Invalid identifier: {value}"
        )));
    }
    Ok(())
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn sql_ident(value: &str) -> String {
    format!("\"{}\"", value.replace('"', ""))
}

fn value_to_cell(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::Null => "NULL".into(),
        serde_json::Value::String(text) => text.clone(),
        other => other.to_string(),
    }
}

fn default_status(id: &str, name: &str) -> DatabaseServiceStatus {
    DatabaseServiceStatus {
        id: id.to_string(),
        name: name.to_string(),
        running: false,
        detail: None,
    }
}

fn unix_timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_scan_payload() {
        let payload = r#"
MESH_DB|postgresql|1|listening
MESH_DB|redis|0|
"#;
        let overview = parse_scan("10.0.0.1", payload).expect("parse");
        assert!(overview.postgresql.running);
        assert_eq!(overview.postgresql.detail.as_deref(), Some("listening"));
        assert!(!overview.redis.running);
    }
}
