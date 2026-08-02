use std::collections::HashSet;

use base64::{engine::general_purpose::STANDARD, engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;

use crate::store::AppStore;

use super::connection::{SshConnection, SshError};
use super::database::{self, DatabaseScanError};
use super::profiles;

const PG_PREFIX: &str = "mesh_p_";
const REDIS_PREFIX: &str = "mesh_r_";

#[derive(Debug, Error)]
pub enum DbProjectError {
    #[error(transparent)]
    Database(#[from] DatabaseScanError),
    #[error("{0}")]
    Operation(String),
}

impl From<String> for DbProjectError {
    fn from(value: String) -> Self {
        DbProjectError::Operation(value)
    }
}

impl From<SshError> for DbProjectError {
    fn from(value: SshError) -> Self {
        DbProjectError::Database(DatabaseScanError::Ssh(value))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbProjectSummary {
    pub id: String,
    pub name: String,
    pub engine: String,
    pub resource_name: String,
    pub canvas_x: f64,
    pub canvas_y: f64,
    pub host: String,
    pub port: u16,
    pub redis_db_index: Option<u32>,
    pub redis_key_prefix: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbProjectVariable {
    pub key: String,
    pub value: String,
    pub secret: bool,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbProjectDetail {
    pub project: DbProjectSummary,
    pub variables: Vec<DbProjectVariable>,
    pub password: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DbProjectsWorkspace {
    pub server_host: String,
    pub postgresql_running: bool,
    pub redis_running: bool,
    pub both_services_ready: bool,
    pub projects: Vec<DbProjectSummary>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDbProjectInput {
    pub workspace_project_id: String,
    pub name: String,
    pub engine: String,
    pub canvas_x: f64,
    pub canvas_y: f64,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDbProjectInput {
    pub workspace_project_id: String,
    pub engine: String,
    pub resource_name: String,
    pub display_name: Option<String>,
    pub canvas_x: f64,
    pub canvas_y: f64,
    pub redis_db_index: Option<u32>,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeshDbResourceCandidate {
    pub engine: String,
    pub resource_name: String,
    pub display_name: String,
    pub detail: Option<String>,
    pub already_linked: bool,
    pub local_project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoverMeshDbResourcesResult {
    pub server_host: String,
    pub postgresql: Vec<MeshDbResourceCandidate>,
    pub redis: Vec<MeshDbResourceCandidate>,
    pub local_projects: Vec<DbProjectSummary>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimDbProjectsInput {
    pub workspace_project_id: String,
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDbProjectLayoutInput {
    pub id: String,
    pub canvas_x: f64,
    pub canvas_y: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDbProjectInput {
    pub id: String,
    pub confirm_name: String,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteDbProjectResult {
    pub id: String,
    pub deleted: bool,
    pub message: String,
}

struct DbProjectRow {
    id: String,
    profile_id: String,
    workspace_project_id: String,
    name: String,
    engine: String,
    resource_name: String,
    username: String,
    password: String,
    canvas_x: f64,
    canvas_y: f64,
    host: String,
    port: u16,
    redis_db_index: Option<u32>,
    redis_key_prefix: Option<String>,
    created_at: i64,
}

pub fn ensure_schema(store: &AppStore) -> Result<(), String> {
    store.with_conn(|conn| {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS db_projects (
                id TEXT PRIMARY KEY NOT NULL,
                profile_id TEXT NOT NULL,
                name TEXT NOT NULL,
                engine TEXT NOT NULL,
                resource_name TEXT NOT NULL,
                username TEXT NOT NULL,
                password TEXT NOT NULL,
                canvas_x REAL NOT NULL DEFAULT 120,
                canvas_y REAL NOT NULL DEFAULT 120,
                host TEXT NOT NULL,
                port INTEGER NOT NULL,
                redis_db_index INTEGER,
                redis_key_prefix TEXT,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );
            CREATE INDEX IF NOT EXISTS idx_db_projects_profile ON db_projects(profile_id);",
        )
        .map_err(|error| error.to_string())?;

        let _ = conn.execute(
            "ALTER TABLE db_projects ADD COLUMN workspace_project_id TEXT NOT NULL DEFAULT ''",
            [],
        );

        conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_db_projects_workspace ON db_projects(profile_id, workspace_project_id);",
        )
        .map_err(|error| error.to_string())?;

        // Legacy rows may have TEXT timestamps from earlier builds; normalize in place.
        conn.execute(
            "UPDATE db_projects
             SET created_at = CAST(created_at AS INTEGER)
             WHERE typeof(created_at) != 'integer'",
            [],
        )
        .map_err(|error| error.to_string())?;

        Ok(())
    })
}

pub async fn load_workspace(
    store: &AppStore,
    connection: &SshConnection,
    server_host: &str,
    workspace_project_id: Option<&str>,
    canvas_db_project_ids: Option<&[String]>,
) -> Result<DbProjectsWorkspace, DbProjectError> {
    ensure_schema(store).map_err(DbProjectError::Operation)?;
    let overview = database::scan_databases(connection, server_host).await?;
    list_workspace(
        store,
        server_host,
        &overview,
        workspace_project_id,
        canvas_db_project_ids,
    )
    .map_err(DbProjectError::Operation)
}

pub fn list_workspace(
    store: &AppStore,
    server_host: &str,
    overview: &database::DatabaseOverview,
    workspace_project_id: Option<&str>,
    canvas_db_project_ids: Option<&[String]>,
) -> Result<DbProjectsWorkspace, String> {
    ensure_schema(store)?;
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    let mut projects = if let Some(workspace_id) = workspace_project_id.filter(|id| !id.is_empty()) {
        list_by_profile_and_workspace(store, &profile_id, Some(workspace_id))?
    } else {
        list_by_profile(store, &profile_id)?
    };

    if workspace_project_id.filter(|id| !id.is_empty()).is_some() {
        if let Some(canvas_ids) = canvas_db_project_ids.filter(|ids| !ids.is_empty()) {
            let legacy = list_legacy_canvas_projects(store, &profile_id, canvas_ids)?;
            for project in legacy {
                if !projects.iter().any(|existing| existing.id == project.id) {
                    projects.push(project);
                }
            }
            projects.sort_by(|left, right| left.created_at.cmp(&right.created_at));
        }
    }

    Ok(DbProjectsWorkspace {
        server_host: server_host.to_string(),
        postgresql_running: overview.postgresql.running,
        redis_running: overview.redis.running,
        both_services_ready: overview.postgresql.running && overview.redis.running,
        projects,
    })
}

pub fn get_detail(store: &AppStore, id: &str) -> Result<DbProjectDetail, String> {
    ensure_schema(store)?;
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    let row = get_row(store, &profile_id, id)?;
    Ok(DbProjectDetail {
        project: row_to_summary(&row),
        variables: build_variables(&row),
        password: row.password,
    })
}

pub fn update_layout(store: &AppStore, input: UpdateDbProjectLayoutInput) -> Result<(), String> {
    ensure_schema(store)?;
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    store.with_conn(|conn| {
        conn.execute(
            "UPDATE db_projects SET canvas_x = ?3, canvas_y = ?4 WHERE profile_id = ?1 AND id = ?2",
            params![profile_id, input.id, input.canvas_x, input.canvas_y],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })
}

pub async fn create_project(
    store: &AppStore,
    connection: &SshConnection,
    server_host: &str,
    input: CreateDbProjectInput,
) -> Result<DbProjectDetail, DbProjectError> {
    ensure_schema(store).map_err(DbProjectError::Operation)?;
    let profile_id = profiles::active_profile_id(store)
        .map_err(DbProjectError::Operation)?
        .ok_or_else(|| DbProjectError::Operation("Select an SSH profile first".into()))?;

    let workspace_project_id = input.workspace_project_id.trim();
    if workspace_project_id.is_empty() {
        return Err(DbProjectError::Operation(
            "Workspace project id is required".into(),
        ));
    }

    let name = input.name.trim();
    if name.len() < 2 || name.len() > 48 {
        return Err(DbProjectError::Operation(
            "Project name must be 2–48 characters".into(),
        ));
    }

    if name_taken_in_workspace(store, &profile_id, workspace_project_id, name)? {
        return Err(DbProjectError::Operation(
            "A database with this name already exists in this project".into(),
        ));
    }

    let engine = input.engine.to_lowercase();
    if engine != "postgresql" && engine != "redis" {
        return Err(DbProjectError::Operation(
            "Engine must be postgresql or redis".into(),
        ));
    }

    let overview = database::scan_databases(connection, server_host).await?;
    if engine == "postgresql" && !overview.postgresql.running {
        return Err(DbProjectError::Operation(
            "PostgreSQL is not running — install it from Apps first".into(),
        ));
    }
    if engine == "redis" && !overview.redis.running {
        return Err(DbProjectError::Operation(
            "Redis is not running — install it from Apps first".into(),
        ));
    }

    let resource_name = unique_resource_name(store, &profile_id, &engine, name)?;
    let password = generate_password();
    let id = Uuid::new_v4().to_string();
    let host = server_host.to_string();
    let username = resource_name.clone();

    let (port, redis_db_index, redis_key_prefix) = if engine == "postgresql" {
        provision_postgres(
            connection,
            &resource_name,
            &password,
            input.sudo_password.as_deref(),
        )
        .await?;
        (5432u16, None, None)
    } else {
        let db_index = next_redis_db_index(store, &profile_id)?;
        let prefix = format!("{resource_name}:");
        provision_redis(
            connection,
            &resource_name,
            &password,
            db_index,
            &prefix,
            input.sudo_password.as_deref(),
        )
        .await?;
        (6379u16, Some(db_index), Some(prefix))
    };

    let row = DbProjectRow {
        id: id.clone(),
        profile_id,
        workspace_project_id: workspace_project_id.to_string(),
        name: name.to_string(),
        engine: engine.clone(),
        resource_name: resource_name.clone(),
        username,
        password,
        canvas_x: input.canvas_x,
        canvas_y: input.canvas_y,
        host,
        port,
        redis_db_index,
        redis_key_prefix: redis_key_prefix.clone(),
        created_at: unix_timestamp_secs(),
    };

    if let Err(error) = insert_row(store, &row).map_err(DbProjectError::Operation) {
        if engine == "postgresql" {
            let _ = deprovision_postgres(
                connection,
                &resource_name,
                input.sudo_password.as_deref(),
            )
            .await;
        } else if let (Some(db_index), Some(prefix)) = (redis_db_index, redis_key_prefix.as_deref())
        {
            let _ = deprovision_redis(
                connection,
                &resource_name,
                db_index,
                prefix,
                input.sudo_password.as_deref(),
            )
            .await;
        }
        return Err(error);
    }

    get_detail(store, &id).map_err(DbProjectError::Operation)
}

/// Scan the server for Mesh-managed Postgres DBs / Redis ACL users and return
/// local profile rows so a new laptop can import them onto a canvas.
pub async fn discover_mesh_resources(
    store: &AppStore,
    connection: &SshConnection,
    server_host: &str,
) -> Result<DiscoverMeshDbResourcesResult, DbProjectError> {
    ensure_schema(store).map_err(DbProjectError::Operation)?;
    let profile_id = profiles::active_profile_id(store)
        .map_err(DbProjectError::Operation)?
        .ok_or_else(|| DbProjectError::Operation("Select an SSH profile first".into()))?;

    let local_projects = list_by_profile(store, &profile_id).map_err(DbProjectError::Operation)?;
    let linked: std::collections::HashMap<String, String> = local_projects
        .iter()
        .map(|project| (project.resource_name.clone(), project.id.clone()))
        .collect();

    let payload = connection
        .exec_with_timeout(DISCOVER_MESH_DB_SCRIPT, std::time::Duration::from_secs(45))
        .await?;

    let mut postgresql = Vec::new();
    let mut redis = Vec::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let Some(rest) = line.strip_prefix("MESH_IMPORT|") else {
            continue;
        };
        let parts: Vec<&str> = rest.splitn(3, '|').collect();
        if parts.len() < 2 {
            continue;
        }
        let engine = parts[0].to_string();
        let resource_name = parts[1].to_string();
        if !is_mesh_resource(&resource_name, &engine) {
            continue;
        }
        let detail = parts
            .get(2)
            .filter(|value| !value.is_empty())
            .map(|value| value.to_string());
        let local_project_id = linked.get(&resource_name).cloned();
        let candidate = MeshDbResourceCandidate {
            engine: engine.clone(),
            resource_name: resource_name.clone(),
            display_name: display_name_from_resource(&resource_name, &engine),
            detail,
            already_linked: local_project_id.is_some(),
            local_project_id,
        };
        if engine == "postgresql" {
            postgresql.push(candidate);
        } else if engine == "redis" {
            redis.push(candidate);
        }
    }

    postgresql.sort_by(|a, b| a.display_name.cmp(&b.display_name));
    redis.sort_by(|a, b| a.display_name.cmp(&b.display_name));

    Ok(DiscoverMeshDbResourcesResult {
        server_host: server_host.to_string(),
        postgresql,
        redis,
        local_projects,
    })
}

/// Link an existing Mesh-managed DB on the server into this laptop's SQLite + workspace.
/// If credentials are not on this device, regenerates the password on the server.
pub async fn import_existing_project(
    store: &AppStore,
    connection: &SshConnection,
    server_host: &str,
    input: ImportDbProjectInput,
) -> Result<DbProjectDetail, DbProjectError> {
    ensure_schema(store).map_err(DbProjectError::Operation)?;
    let profile_id = profiles::active_profile_id(store)
        .map_err(DbProjectError::Operation)?
        .ok_or_else(|| DbProjectError::Operation("Select an SSH profile first".into()))?;

    let workspace_project_id = input.workspace_project_id.trim();
    if workspace_project_id.is_empty() {
        return Err(DbProjectError::Operation(
            "Workspace project id is required".into(),
        ));
    }

    let engine = input.engine.to_lowercase();
    if engine != "postgresql" && engine != "redis" {
        return Err(DbProjectError::Operation(
            "Engine must be postgresql or redis".into(),
        ));
    }

    let resource_name = input.resource_name.trim().to_string();
    if !is_mesh_resource(&resource_name, &engine) {
        return Err(DbProjectError::Operation(
            "Only Mesh-managed resources (mesh_p_* / mesh_r_*) can be imported".into(),
        ));
    }

    if let Some(existing) = find_row_by_resource(store, &profile_id, &resource_name)
        .map_err(DbProjectError::Operation)?
    {
        store
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE db_projects SET workspace_project_id = ?3, canvas_x = ?4, canvas_y = ?5
                     WHERE profile_id = ?1 AND id = ?2",
                    params![
                        profile_id,
                        existing.id,
                        workspace_project_id,
                        input.canvas_x,
                        input.canvas_y
                    ],
                )
                .map_err(|error| error.to_string())?;
                Ok(())
            })
            .map_err(DbProjectError::Operation)?;
        return get_detail(store, &existing.id).map_err(DbProjectError::Operation);
    }

    let overview = database::scan_databases(connection, server_host).await?;
    if engine == "postgresql" && !overview.postgresql.running {
        return Err(DbProjectError::Operation(
            "PostgreSQL is not running — install it from Apps first".into(),
        ));
    }
    if engine == "redis" && !overview.redis.running {
        return Err(DbProjectError::Operation(
            "Redis is not running — install it from Apps first".into(),
        ));
    }

    let password = generate_password();
    let id = Uuid::new_v4().to_string();
    let display = input
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_string())
        .unwrap_or_else(|| display_name_from_resource(&resource_name, &engine));

    if name_taken_in_workspace(store, &profile_id, workspace_project_id, &display)
        .map_err(DbProjectError::Operation)?
    {
        return Err(DbProjectError::Operation(format!(
            "A database named \"{display}\" is already on this project canvas"
        )));
    }

    let (port, redis_db_index, redis_key_prefix) = if engine == "postgresql" {
        provision_postgres(
            connection,
            &resource_name,
            &password,
            input.sudo_password.as_deref(),
        )
        .await?;
        (5432u16, None, None)
    } else {
        let db_index = input
            .redis_db_index
            .filter(|index| *index > 0 && *index < 16)
            .unwrap_or(1);
        let prefix = format!("{resource_name}:");
        provision_redis(
            connection,
            &resource_name,
            &password,
            db_index,
            &prefix,
            input.sudo_password.as_deref(),
        )
        .await?;
        (6379u16, Some(db_index), Some(prefix))
    };

    let row = DbProjectRow {
        id: id.clone(),
        profile_id,
        workspace_project_id: workspace_project_id.to_string(),
        name: display,
        engine: engine.clone(),
        resource_name: resource_name.clone(),
        username: resource_name,
        password,
        canvas_x: input.canvas_x,
        canvas_y: input.canvas_y,
        host: server_host.to_string(),
        port,
        redis_db_index,
        redis_key_prefix,
        created_at: unix_timestamp_secs(),
    };

    insert_row(store, &row).map_err(DbProjectError::Operation)?;
    get_detail(store, &id).map_err(DbProjectError::Operation)
}

fn find_row_by_resource(
    store: &AppStore,
    profile_id: &str,
    resource_name: &str,
) -> Result<Option<DbProjectRow>, String> {
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects WHERE profile_id = ?1 AND resource_name = ?2 LIMIT 1",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(params![profile_id, resource_name])
            .map_err(|error| error.to_string())?;
        let Some(row) = rows.next().map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        Ok(Some(map_row(row).map_err(|error| error.to_string())?))
    })
}

fn display_name_from_resource(resource_name: &str, engine: &str) -> String {
    let stripped = match engine {
        "postgresql" => resource_name
            .strip_prefix(PG_PREFIX)
            .unwrap_or(resource_name),
        "redis" => resource_name
            .strip_prefix(REDIS_PREFIX)
            .unwrap_or(resource_name),
        _ => resource_name,
    };
    let pretty = stripped.replace('_', "-");
    if pretty.is_empty() {
        resource_name.to_string()
    } else {
        pretty
    }
}

const DISCOVER_MESH_DB_SCRIPT: &str = r#"sh -lc '
if command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
  SUDO="sudo -n"
else
  SUDO=""
fi
if command -v psql >/dev/null 2>&1 || [ -n "$SUDO" ]; then
  if [ -n "$SUDO" ]; then
    $SUDO -u postgres psql -t -A -c "SELECT datname FROM pg_database WHERE datname LIKE '\''mesh_p_%'\'' ORDER BY datname;" 2>/dev/null | while IFS= read -r db; do
      [ -n "$db" ] && echo "MESH_IMPORT|postgresql|$db|"
    done
  else
    psql -t -A -c "SELECT datname FROM pg_database WHERE datname LIKE '\''mesh_p_%'\'' ORDER BY datname;" 2>/dev/null | while IFS= read -r db; do
      [ -n "$db" ] && echo "MESH_IMPORT|postgresql|$db|"
    done
  fi
fi
if command -v redis-cli >/dev/null 2>&1; then
  redis-cli ACL LIST 2>/dev/null | while IFS= read -r line; do
    user=$(printf "%s\n" "$line" | cut -d" " -f2)
    case "$user" in
      mesh_r_*) echo "MESH_IMPORT|redis|$user|acl" ;;
    esac
  done
fi
'"#;

pub async fn delete_project(
    store: &AppStore,
    connection: &SshConnection,
    input: DeleteDbProjectInput,
) -> Result<DeleteDbProjectResult, DbProjectError> {
    ensure_schema(store).map_err(DbProjectError::Operation)?;
    let profile_id = profiles::active_profile_id(store)
        .map_err(DbProjectError::Operation)?
        .ok_or_else(|| DbProjectError::Operation("Select an SSH profile first".into()))?;
    let row = get_row(store, &profile_id, &input.id).map_err(DbProjectError::Operation)?;

    if row.name != input.confirm_name.trim() {
        return Err(DbProjectError::Operation(
            "Confirmation name does not match — type the exact project name to delete".into(),
        ));
    }

    if !is_mesh_resource(&row.resource_name, &row.engine) {
        return Err(DbProjectError::Operation(
            "Refusing to delete non-Mesh managed resource".into(),
        ));
    }

    if row.engine == "postgresql" {
        deprovision_postgres(connection, &row.resource_name, input.sudo_password.as_deref())
            .await?;
    } else {
        deprovision_redis(
            connection,
            &row.resource_name,
            row.redis_db_index.unwrap_or(0),
            row.redis_key_prefix.as_deref().unwrap_or(""),
            input.sudo_password.as_deref(),
        )
        .await?;
    }

    store
        .with_conn(|conn| {
            conn.execute(
                "DELETE FROM db_projects WHERE profile_id = ?1 AND id = ?2",
                params![profile_id, input.id],
            )
            .map_err(|error| error.to_string())?;
            Ok(())
        })
        .map_err(DbProjectError::Operation)?;

    Ok(DeleteDbProjectResult {
        id: input.id,
        deleted: true,
        message: format!("Deleted isolated project \"{}\".", row.name),
    })
}

pub fn postgres_database_for_project(store: &AppStore, id: &str) -> Result<String, String> {
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    let row = get_row(store, &profile_id, id)?;
    if row.engine != "postgresql" {
        return Err("Not a PostgreSQL project".into());
    }
    Ok(row.resource_name)
}

pub fn find_by_resource_name(
    store: &AppStore,
    profile_id: &str,
    resource_name: &str,
) -> Result<Option<(String, String)>, String> {
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT username, password
                 FROM db_projects WHERE profile_id = ?1 AND resource_name = ?2 LIMIT 1",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(params![profile_id, resource_name])
            .map_err(|error| error.to_string())?;
        let Some(row) = rows.next().map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        Ok(Some((
            row.get(0).map_err(|error| error.to_string())?,
            row.get(1).map_err(|error| error.to_string())?,
        )))
    })
}

fn list_by_profile(store: &AppStore, profile_id: &str) -> Result<Vec<DbProjectSummary>, String> {
    list_by_profile_and_workspace(store, profile_id, None)
}

fn list_by_profile_and_workspace(
    store: &AppStore,
    profile_id: &str,
    workspace_project_id: Option<&str>,
) -> Result<Vec<DbProjectSummary>, String> {
    store.with_conn(|conn| {
        if let Some(workspace_id) = workspace_project_id.filter(|id| !id.is_empty()) {
            let mut stmt = conn
                .prepare(
                    "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                            canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                     FROM db_projects
                     WHERE profile_id = ?1 AND workspace_project_id = ?2
                     ORDER BY created_at ASC",
                )
                .map_err(|error| error.to_string())?;
            let rows = stmt
                .query_map(params![profile_id, workspace_id], map_row)
                .map_err(|error| error.to_string())?;
            return rows
                .map(|row| row.map(|value| row_to_summary(&value)))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|error| error.to_string());
        }

        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects WHERE profile_id = ?1 ORDER BY created_at ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params![profile_id], map_row)
            .map_err(|error| error.to_string())?;
        rows.map(|row| row.map(|value| row_to_summary(&value)))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    })
}

fn list_legacy_canvas_projects(
    store: &AppStore,
    profile_id: &str,
    ids: &[String],
) -> Result<Vec<DbProjectSummary>, String> {
    let filtered: Vec<&str> = ids
        .iter()
        .map(|id| id.as_str())
        .filter(|id| !id.is_empty())
        .collect();
    if filtered.is_empty() {
        return Ok(Vec::new());
    }

    store.with_conn(|conn| {
        let placeholders = (0..filtered.len())
            .map(|index| format!("?{}", index + 2))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                    canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
             FROM db_projects
             WHERE profile_id = ?1 AND COALESCE(workspace_project_id, '') = '' AND id IN ({placeholders})
             ORDER BY created_at ASC"
        );
        let mut stmt = conn.prepare(&sql).map_err(|error| error.to_string())?;
        let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(1 + filtered.len());
        params.push(&profile_id);
        for id in &filtered {
            params.push(id);
        }
        let rows = stmt
            .query_map(rusqlite::params_from_iter(params.iter()), map_row)
            .map_err(|error| error.to_string())?;
        rows.map(|row| row.map(|value| row_to_summary(&value)))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    })
}

fn name_taken_in_workspace(
    store: &AppStore,
    profile_id: &str,
    workspace_project_id: &str,
    name: &str,
) -> Result<bool, String> {
    let projects = list_by_profile_and_workspace(store, profile_id, Some(workspace_project_id))?;
    Ok(projects
        .iter()
        .any(|project| project.name.trim().eq_ignore_ascii_case(name)))
}

pub fn claim_projects_for_workspace(
    store: &AppStore,
    input: &ClaimDbProjectsInput,
) -> Result<u32, String> {
    ensure_schema(store)?;
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    let workspace_id = input.workspace_project_id.trim();
    if workspace_id.is_empty() {
        return Err("Workspace project id is required".into());
    }
    if input.ids.is_empty() {
        return Ok(0);
    }

    store.with_conn(|conn| {
        let mut changed = 0u32;
        for id in &input.ids {
            let updated = conn
                .execute(
                    "UPDATE db_projects
                     SET workspace_project_id = ?3
                     WHERE profile_id = ?1 AND id = ?2 AND workspace_project_id = ''",
                    params![profile_id, id, workspace_id],
                )
                .map_err(|error| error.to_string())?;
            changed += updated as u32;
        }
        Ok(changed)
    })
}

fn get_row(store: &AppStore, profile_id: &str, id: &str) -> Result<DbProjectRow, String> {
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects WHERE profile_id = ?1 AND id = ?2",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(params![profile_id, id])
            .map_err(|error| error.to_string())?;
        let Some(row) = rows.next().map_err(|error| error.to_string())? else {
            return Err("Project not found".into());
        };
        map_row(&row).map_err(|error| error.to_string())
    })
}

fn insert_row(store: &AppStore, row: &DbProjectRow) -> Result<(), String> {
    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO db_projects (
                id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                row.id,
                row.profile_id,
                row.workspace_project_id,
                row.name,
                row.engine,
                row.resource_name,
                row.username,
                row.password,
                row.canvas_x,
                row.canvas_y,
                row.host,
                row.port,
                row.redis_db_index,
                row.redis_key_prefix,
                row.created_at,
            ],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })
}

fn map_row(row: &rusqlite::Row<'_>) -> Result<DbProjectRow, rusqlite::Error> {
    Ok(DbProjectRow {
        id: row.get(0)?,
        profile_id: row.get(1)?,
        workspace_project_id: row.get(2)?,
        name: row.get(3)?,
        engine: row.get(4)?,
        resource_name: row.get(5)?,
        username: row.get(6)?,
        password: row.get(7)?,
        canvas_x: row.get(8)?,
        canvas_y: row.get(9)?,
        host: row.get(10)?,
        port: row.get(11)?,
        redis_db_index: row.get(12)?,
        redis_key_prefix: row.get(13)?,
        created_at: read_i64_column(row, 14, "created_at")?,
    })
}

fn read_i64_column(
    row: &rusqlite::Row<'_>,
    index: usize,
    name: &str,
) -> Result<i64, rusqlite::Error> {
    use rusqlite::types::{Type, ValueRef};

    match row.get_ref(index)? {
        ValueRef::Integer(value) => Ok(value),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .map_err(|_| rusqlite::Error::InvalidColumnType(index, name.into(), Type::Text))?
            .trim()
            .parse::<i64>()
            .map_err(|_| rusqlite::Error::InvalidColumnType(index, name.into(), Type::Text)),
        ValueRef::Real(value) => Ok(value as i64),
        ValueRef::Null => Ok(0),
        ValueRef::Blob(_) => Err(rusqlite::Error::InvalidColumnType(
            index,
            name.into(),
            Type::Blob,
        )),
    }
}

fn row_to_summary(row: &DbProjectRow) -> DbProjectSummary {
    DbProjectSummary {
        id: row.id.clone(),
        name: row.name.clone(),
        engine: row.engine.clone(),
        resource_name: row.resource_name.clone(),
        canvas_x: row.canvas_x,
        canvas_y: row.canvas_y,
        host: row.host.clone(),
        port: row.port,
        redis_db_index: row.redis_db_index,
        redis_key_prefix: row.redis_key_prefix.clone(),
        created_at: row.created_at.to_string(),
    }
}

fn build_variables(row: &DbProjectRow) -> Vec<DbProjectVariable> {
    // Apps on the same server (deployed via PM2) use 127.0.0.1 to connect to local
    // PostgreSQL/Redis.  row.host contains the SSH host (server's IP) which is used
    // as the EXTERNAL host for connecting from a different machine (Windows PC, etc.).
    let local_host = "127.0.0.1";
    let external_host = &row.host;

    if row.engine == "postgresql" {
        let local_url = format!(
            "postgresql://{}:{}@{}:{}/{}",
            row.username,
            url_encode(&row.password),
            local_host,
            row.port,
            row.resource_name
        );
        let external_url = format!(
            "postgresql://{}:{}@{}:{}/{}",
            row.username,
            url_encode(&row.password),
            external_host,
            row.port,
            row.resource_name
        );
        vec![
            DbProjectVariable {
                key: "DATABASE_URL".into(),
                value: local_url,
                secret: true,
                description: "PostgreSQL connection string for apps running on this server (127.0.0.1)".into(),
            },
            DbProjectVariable {
                key: "DATABASE_URL_EXTERNAL".into(),
                value: external_url,
                secret: true,
                description: format!("Connection string for external clients (your Windows PC) — enable remote access first from the Access tab"),
            },
            DbProjectVariable {
                key: "PGHOST".into(),
                value: local_host.into(),
                secret: false,
                description: format!("Database host for same-server apps (external: {external_host})"),
            },
            DbProjectVariable {
                key: "PGPORT".into(),
                value: row.port.to_string(),
                secret: false,
                description: "Database port".into(),
            },
            DbProjectVariable {
                key: "PGDATABASE".into(),
                value: row.resource_name.clone(),
                secret: false,
                description: "Isolated database name (Mesh-managed)".into(),
            },
            DbProjectVariable {
                key: "PGUSER".into(),
                value: row.username.clone(),
                secret: false,
                description: "Dedicated database user — cannot access other projects".into(),
            },
            DbProjectVariable {
                key: "PGPASSWORD".into(),
                value: row.password.clone(),
                secret: true,
                description: "Dedicated user password".into(),
            },
        ]
    } else {
        let db_index = row.redis_db_index.unwrap_or(0);
        let prefix = row
            .redis_key_prefix
            .clone()
            .unwrap_or_else(|| format!("{}:", row.resource_name));
        let local_url = format!(
            "redis://{}:{}@{}:{}/{}",
            row.username,
            url_encode(&row.password),
            local_host,
            row.port,
            db_index
        );
        let external_url = format!(
            "redis://{}:{}@{}:{}/{}",
            row.username,
            url_encode(&row.password),
            external_host,
            row.port,
            db_index
        );
        vec![
            DbProjectVariable {
                key: "REDIS_URL".into(),
                value: local_url,
                secret: true,
                description: "Redis connection URL for apps running on this server (127.0.0.1)".into(),
            },
            DbProjectVariable {
                key: "REDIS_URL_EXTERNAL".into(),
                value: external_url,
                secret: true,
                description: format!("Redis URL for external clients (your Windows PC) — enable remote access first from the Access tab"),
            },
            DbProjectVariable {
                key: "REDIS_HOST".into(),
                value: local_host.into(),
                secret: false,
                description: format!("Redis host for same-server apps (external: {external_host})"),
            },
            DbProjectVariable {
                key: "REDIS_PORT".into(),
                value: row.port.to_string(),
                secret: false,
                description: "Redis port".into(),
            },
            DbProjectVariable {
                key: "REDIS_DB".into(),
                value: db_index.to_string(),
                secret: false,
                description: "Logical Redis database index for this project".into(),
            },
            DbProjectVariable {
                key: "REDIS_KEY_PREFIX".into(),
                value: prefix,
                secret: false,
                description: "Required key prefix — keeps keys isolated from other apps".into(),
            },
            DbProjectVariable {
                key: "REDIS_PASSWORD".into(),
                value: row.password.clone(),
                secret: true,
                description: "ACL password for this project user".into(),
            },
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDbDirectUrls {
    pub postgresql_url: Option<String>,
    pub redis_url: Option<String>,
    pub postgresql_name: Option<String>,
    pub redis_name: Option<String>,
}

const PG_ENV_PLACEHOLDERS: &[&str] = &[
    "{PostgreSQL.direct}",
    "{Postgresql.direct}",
    "{POSTGRESQL.direct}",
];
const REDIS_ENV_PLACEHOLDERS: &[&str] = &["{Redis.direct}", "{REDIS.direct}"];

/// Connection URL for deployed apps running on the same server (uses localhost).
fn postgresql_connection_url(row: &DbProjectRow) -> String {
    format!(
        "postgresql://{}:{}@127.0.0.1:{}/{}",
        row.username,
        url_encode(&row.password),
        row.port,
        row.resource_name
    )
}

/// Connection URL for deployed apps running on the same server (uses localhost).
/// Includes the ACL username so clients authenticate as the isolated user,
/// not as the Redis "default" user which would bypass per-project isolation.
fn redis_connection_url(row: &DbProjectRow) -> String {
    format!(
        "redis://{}:{}@127.0.0.1:{}/{}",
        row.username,
        url_encode(&row.password),
        row.port,
        row.redis_db_index.unwrap_or(0)
    )
}

fn list_rows_for_workspace(
    store: &AppStore,
    profile_id: &str,
    workspace_project_id: &str,
) -> Result<Vec<DbProjectRow>, String> {
    ensure_schema(store)?;
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects
                 WHERE profile_id = ?1 AND workspace_project_id = ?2
                 ORDER BY created_at ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params![profile_id, workspace_project_id], map_row)
            .map_err(|error| error.to_string())?;
        rows.map(|row| row.map_err(|error| error.to_string()))
            .collect::<Result<Vec<_>, _>>()
    })
}

pub fn workspace_db_direct_urls(
    store: &AppStore,
    workspace_project_id: &str,
) -> Result<WorkspaceDbDirectUrls, String> {
    let workspace_id = workspace_project_id.trim();
    if workspace_id.is_empty() {
        return Ok(WorkspaceDbDirectUrls {
            postgresql_url: None,
            redis_url: None,
            postgresql_name: None,
            redis_name: None,
        });
    }
    let profile_id = profiles::active_profile_id(store)?
        .ok_or_else(|| "Select an SSH profile first".to_string())?;
    let rows = list_rows_for_workspace(store, &profile_id, workspace_id)?;
    let pg_count = rows.iter().filter(|row| row.engine == "postgresql").count();
    let redis_count = rows.iter().filter(|row| row.engine == "redis").count();
    if pg_count > 1 {
        return Err(format!(
            "This project has {pg_count} PostgreSQL databases — use only one Postgres per project for {{PostgreSQL.direct}}, or paste the full DATABASE_URL."
        ));
    }
    if redis_count > 1 {
        return Err(format!(
            "This project has {redis_count} Redis databases — use only one Redis per project for {{Redis.direct}}, or paste the full REDIS_URL."
        ));
    }
    let mut postgresql_url = None;
    let mut redis_url = None;
    let mut postgresql_name = None;
    let mut redis_name = None;
    for row in rows {
        if row.engine == "postgresql" && postgresql_url.is_none() {
            postgresql_url = Some(postgresql_connection_url(&row));
            postgresql_name = Some(row.name.clone());
        } else if row.engine == "redis" && redis_url.is_none() {
            redis_url = Some(redis_connection_url(&row));
            redis_name = Some(row.name.clone());
        }
    }
    Ok(WorkspaceDbDirectUrls {
        postgresql_url,
        redis_url,
        postgresql_name,
        redis_name,
    })
}

pub fn resolve_env_placeholders(content: &str, urls: &WorkspaceDbDirectUrls) -> Result<String, String> {
    let mut output = content.to_string();
    let mut missing = Vec::new();

    if PG_ENV_PLACEHOLDERS
        .iter()
        .any(|placeholder| output.contains(placeholder))
    {
        match &urls.postgresql_url {
            Some(url) => {
                for placeholder in PG_ENV_PLACEHOLDERS {
                    output = output.replace(placeholder, url);
                }
            }
            None => missing.push("PostgreSQL — add a Postgres database to this project"),
        }
    }

    if REDIS_ENV_PLACEHOLDERS
        .iter()
        .any(|placeholder| output.contains(placeholder))
    {
        match &urls.redis_url {
            Some(url) => {
                for placeholder in REDIS_ENV_PLACEHOLDERS {
                    output = output.replace(placeholder, url);
                }
            }
            None => missing.push("Redis — add a Redis database to this project"),
        }
    }

    if !missing.is_empty() {
        return Err(format!(
            "Cannot resolve database placeholders: {}.",
            missing.join("; ")
        ));
    }

    Ok(output)
}

pub fn resolve_deploy_env_content(
    store: &AppStore,
    workspace_project_id: Option<&str>,
    env_content: Option<&str>,
) -> Result<Option<String>, String> {
    let Some(content) = env_content.filter(|value| !value.trim().is_empty()) else {
        return Ok(None);
    };

    let uses_placeholders = PG_ENV_PLACEHOLDERS
        .iter()
        .chain(REDIS_ENV_PLACEHOLDERS)
        .any(|placeholder| content.contains(placeholder));

    if !uses_placeholders {
        return Ok(Some(content.to_string()));
    }

    let workspace_id = workspace_project_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            "Database placeholders require a workspace project — open Deploy from Projects."
                .to_string()
        })?;

    let urls = workspace_db_direct_urls(store, workspace_id)?;
    Ok(Some(resolve_env_placeholders(content, &urls)?))
}

fn url_encode(value: &str) -> String {
    value
        .chars()
        .map(|ch| match ch {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' | '~' => ch.to_string(),
            _ => format!("%{:02X}", ch as u32),
        })
        .collect()
}

fn slugify(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
        } else if ch.is_whitespace() || ch == '-' || ch == '_' {
            if !slug.ends_with('_') && !slug.is_empty() {
                slug.push('_');
            }
        }
    }
    slug.trim_matches('_').chars().take(32).collect()
}

fn unique_resource_name(
    store: &AppStore,
    profile_id: &str,
    engine: &str,
    name: &str,
) -> Result<String, String> {
    let prefix = if engine == "postgresql" {
        PG_PREFIX
    } else {
        REDIS_PREFIX
    };
    let base = slugify(name);
    let base = if base.is_empty() { "project".into() } else { base };
    let existing = list_by_profile(store, profile_id)?;
    let taken: HashSet<String> = existing.into_iter().map(|p| p.resource_name).collect();
    let mut candidate = format!("{prefix}{base}");
    if !taken.contains(&candidate) && is_valid_resource_name(&candidate) {
        return Ok(candidate);
    }
    for _ in 0..20 {
        let suffix = &Uuid::new_v4().simple().to_string()[..8];
        candidate = format!("{prefix}{base}_{suffix}");
        if !taken.contains(&candidate) && is_valid_resource_name(&candidate) {
            return Ok(candidate);
        }
    }
    Err("Could not allocate unique project resource name".into())
}

fn is_valid_resource_name(name: &str) -> bool {
    name.starts_with(PG_PREFIX) || name.starts_with(REDIS_PREFIX)
}

fn is_mesh_resource(name: &str, engine: &str) -> bool {
    match engine {
        "postgresql" => name.starts_with(PG_PREFIX),
        "redis" => name.starts_with(REDIS_PREFIX),
        _ => false,
    }
}

fn next_redis_db_index(store: &AppStore, profile_id: &str) -> Result<u32, String> {
    let projects = list_by_profile(store, profile_id)?;
    let used: HashSet<u32> = projects
        .into_iter()
        .filter_map(|p| p.redis_db_index)
        .collect();
    for index in 1..16 {
        if !used.contains(&index) {
            return Ok(index);
        }
    }
    if !used.contains(&0) {
        return Ok(0);
    }
    Err("All Redis DB indexes (0–15) are assigned — delete an unused project first".into())
}

fn generate_password() -> String {
    URL_SAFE_NO_PAD.encode(Uuid::new_v4().as_bytes())
        + &URL_SAFE_NO_PAD.encode(Uuid::new_v4().as_bytes())
}

fn sql_escape(value: &str) -> String {
    value.replace('\'', "''")
}

async fn provision_postgres(
    connection: &SshConnection,
    resource: &str,
    password: &str,
    sudo_password: Option<&str>,
) -> Result<(), DbProjectError> {
    if !resource.starts_with(PG_PREFIX) {
        return Err(DbProjectError::Operation("Invalid PostgreSQL resource name".into()));
    }
    // Pass the password entirely via a bash variable decoded from base64 so
    // that the password never needs escaping in the SQL heredoc.
    // Pass the password via a bash variable decoded from base64 so it never
    // conflicts with shell or SQL quoting.  $PASS in heredoc/args is expanded by
    // bash — URL-safe-base64 has no special chars so this is always safe.
    let pass_b64 = STANDARD.encode(password.as_bytes());
    let body = format!(
        r#"set -e
{sudo}
DB={resource}
PASS="$(printf '%s' '{pass_b64}' | base64 -d)"

# ── Role: create or update if a leftover exists from a failed prior attempt ──
# (|| true on the SELECT keeps set -e from triggering on a benign query failure)
ROLE_EXISTS=$(run_sudo -u postgres psql -t -A -c "SELECT 1 FROM pg_roles WHERE rolname='$DB';" 2>/dev/null || true)
if [ "$ROLE_EXISTS" = "1" ]; then
  run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "ALTER ROLE \"$DB\" WITH LOGIN PASSWORD '$PASS' CONNECTION LIMIT 50;"
else
  run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE ROLE \"$DB\" WITH LOGIN PASSWORD '$PASS' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 50;"
fi

# ── Database: create only if it does not already exist ───────────────────────
# CREATE DATABASE cannot run inside a transaction so we do it separately.
DB_EXISTS=$(run_sudo -u postgres psql -t -A -c "SELECT 1 FROM pg_database WHERE datname='$DB';" 2>/dev/null || true)
if [ "$DB_EXISTS" != "1" ]; then
  run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$DB\" OWNER \"$DB\";"
fi
run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "REVOKE ALL ON DATABASE \"$DB\" FROM PUBLIC; GRANT CONNECT ON DATABASE \"$DB\" TO \"$DB\";"

# ── Schema setup — database is guaranteed to exist at this point ─────────────
run_sudo -u postgres psql -d "$DB" -v ON_ERROR_STOP=1 <<EOSQL
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT ALL ON SCHEMA public TO "$DB";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO "$DB";
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO "$DB";
EOSQL
echo "MESH_DB_PROJECT|ok|postgresql|$DB"
"#,
        sudo = sudo_helpers(sudo_password),
        resource = resource,
        pass_b64 = pass_b64,
    );
    run_script(connection, &wrap_db_script(&body)).await
}

async fn deprovision_postgres(
    connection: &SshConnection,
    resource: &str,
    sudo_password: Option<&str>,
) -> Result<(), DbProjectError> {
    if !resource.starts_with(PG_PREFIX) {
        return Err(DbProjectError::Operation(
            "Refusing to drop non-Mesh PostgreSQL resource".into(),
        ));
    }
    let body = format!(
        r#"set -e
{sudo}
DB={resource}
run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$DB' AND pid <> pg_backend_pid();"
run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$DB\";"
run_sudo -u postgres psql -v ON_ERROR_STOP=1 -c "DROP ROLE IF EXISTS \"$DB\";"
echo "MESH_DB_PROJECT|ok|dropped|$DB"
"#,
        sudo = sudo_helpers(sudo_password),
        resource = resource,
    );
    run_script(connection, &wrap_db_script(&body)).await
}

async fn provision_redis(
    connection: &SshConnection,
    resource: &str,
    password: &str,
    db_index: u32,
    prefix: &str,
    sudo_password: Option<&str>,
) -> Result<(), DbProjectError> {
    if !resource.starts_with(REDIS_PREFIX) {
        return Err(DbProjectError::Operation("Invalid Redis resource name".into()));
    }
    // Encode password as base64 so it is safe regardless of its characters.
    // IMPORTANT: the Redis ACL ">" password prefix must be passed as a single
    // argument to redis-cli, NOT as shell redirection.  We pass it as ">$PASS"
    // (the > is inside double-quotes so shell does not treat it as redirect).
    let pass_b64 = STANDARD.encode(password.as_bytes());
    let prefix_quoted = shell_quote(prefix);
    let body = format!(
        r#"set -e
{sudo}
USER={resource}
PASS="$(echo '{pass_b64}' | base64 -d)"
IDX={db_index}
PREFIX={prefix_quoted}
if redis-cli ACL HELP >/dev/null 2>&1; then
  redis-cli ACL SETUSER "$USER" on ">$PASS" "~${{PREFIX}}*" +@read +@write +@string +@hash +@list +@set +@sortedset +@connection -@dangerous -flushall -flushdb -config -shutdown -debug >/dev/null
  echo "MESH_DB_PROJECT|ok|redis|$USER|acl"
else
  echo "MESH_DB_PROJECT|fail|redis|$USER|Redis ACL is required — upgrade Redis to v6+ or enable ACL support"
  exit 1
fi
"#,
        sudo = sudo_helpers(sudo_password),
        resource = shell_quote(resource),
        pass_b64 = pass_b64,
        db_index = db_index,
        prefix_quoted = prefix_quoted,
    );
    run_script(connection, &wrap_db_script(&body)).await
}

async fn deprovision_redis(
    connection: &SshConnection,
    resource: &str,
    db_index: u32,
    prefix: &str,
    sudo_password: Option<&str>,
) -> Result<(), DbProjectError> {
    if !resource.starts_with(REDIS_PREFIX) {
        return Err(DbProjectError::Operation(
            "Refusing to drop non-Mesh Redis resource".into(),
        ));
    }
    let prefix_quoted = shell_quote(prefix);
    let body = format!(
        r#"set -e
{sudo}
USER={resource}
IDX={db_index}
PREFIX={prefix_quoted}
if redis-cli ACL GETUSER "$USER" 2>/dev/null | grep -q flags; then
  redis-cli -n "$IDX" --scan --pattern "${{PREFIX}}*" 2>/dev/null | while IFS= read -r key; do
    [ -n "$key" ] && redis-cli -n "$IDX" DEL "$key" >/dev/null
  done
  redis-cli ACL DELUSER "$USER" >/dev/null 2>&1 || true
else
  redis-cli -n "$IDX" --scan --pattern "${{PREFIX}}*" 2>/dev/null | while IFS= read -r key; do
    [ -n "$key" ] && redis-cli -n "$IDX" DEL "$key" >/dev/null
  done
fi
echo "MESH_DB_PROJECT|ok|dropped|$USER"
"#,
        sudo = sudo_helpers(sudo_password),
        resource = shell_quote(resource),
        db_index = db_index,
        prefix_quoted = prefix_quoted,
    );
    run_script(connection, &wrap_db_script(&body)).await
}

// ─── Remote access configuration ─────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureRemoteAccessResult {
    pub postgresql_configured: bool,
    pub postgresql_message: String,
    pub redis_configured: bool,
    pub redis_message: String,
    pub success: bool,
    pub message: String,
}

/// Configure PostgreSQL and Redis to accept external connections.
///
/// PostgreSQL: uses `ALTER SYSTEM SET listen_addresses = '*'` (no file editing
/// required) and adds a `host all all 0.0.0.0/0 md5` entry to pg_hba.conf,
/// then reloads the service.
///
/// Redis: first tries `redis-cli CONFIG SET bind "0.0.0.0"` at runtime (no
/// file editing required); if that fails, falls back to editing redis.conf.
/// redis-cli CONFIG REWRITE is used to persist the change.
pub async fn configure_remote_access(
    connection: &SshConnection,
    sudo_password: Option<&str>,
) -> Result<ConfigureRemoteAccessResult, DbProjectError> {
    let body = format!(
        r#"
# ── sudo helpers (return 1, never exit, so other sections always run) ────────
{sudo_graceful}

# ── PostgreSQL ────────────────────────────────────────────────────────────────
PG_OK=0
PG_MSG=""
PG_STEPS=""

# Step 1: Set listen_addresses = '*' via ALTER SYSTEM (writes postgresql.auto.conf).
# NOTE: listen_addresses requires a full PostgreSQL RESTART (not just reload).
if run_sudo -u postgres psql -t -A -c "ALTER SYSTEM SET listen_addresses TO '*';" 2>/dev/null; then
  PG_STEPS="listen_addresses=*"
else
  # Fallback: edit postgresql.conf directly
  PG_CONF=""
  for cand in /etc/postgresql/*/main/postgresql.conf /etc/postgresql/postgresql.conf /var/lib/pgsql/*/data/postgresql.conf; do
    [ -f "$cand" ] && PG_CONF="$cand" && break
  done
  if [ -n "$PG_CONF" ]; then
    if grep -qE "^[[:space:]]*listen_addresses[[:space:]]*=" "$PG_CONF" 2>/dev/null; then
      run_sudo sed -i "s|^[[:space:]]*listen_addresses[[:space:]]*=.*|listen_addresses = '*'|" "$PG_CONF" 2>/dev/null && PG_STEPS="listen_addresses=*(file)"
    else
      printf "\nlisten_addresses = '*'\n" | run_sudo tee -a "$PG_CONF" >/dev/null 2>&1 && PG_STEPS="listen_addresses=*(file)"
    fi
  else
    PG_STEPS="listen_addresses:FAILED"
  fi
fi

# Step 2: Update pg_hba.conf — add scram-sha-256 AND md5 rules for 0.0.0.0/0
# (scram-sha-256 = PostgreSQL 14+ default; md5 = older clients / psql tools)
PG_HBA=""
PG_HBA_TRY=$(run_sudo -u postgres psql -t -A -c "SHOW hba_file;" 2>/dev/null | head -1 | tr -d '[:space:]' || true)
[ -n "$PG_HBA_TRY" ] && [ -f "$PG_HBA_TRY" ] && PG_HBA="$PG_HBA_TRY"
# Fallback paths
if [ -z "$PG_HBA" ]; then
  for cand in /etc/postgresql/*/main/pg_hba.conf /etc/postgresql/pg_hba.conf /var/lib/pgsql/*/data/pg_hba.conf; do
    [ -f "$cand" ] && PG_HBA="$cand" && break
  done
fi

HBA_OK=0
if [ -n "$PG_HBA" ] && [ -f "$PG_HBA" ]; then
  HBA_CHANGED=0
  # scram-sha-256 for IPv4 (required for PostgreSQL 14+)
  if ! grep -qE "^host[[:space:]]+all[[:space:]]+all[[:space:]]+0\.0\.0\.0/0[[:space:]]+scram-sha-256" "$PG_HBA" 2>/dev/null; then
    run_sudo bash -c "printf 'host\tall\tall\t0.0.0.0/0\tscram-sha-256\n' >> \"$PG_HBA\"" 2>/dev/null && HBA_CHANGED=1 || true
  else
    HBA_CHANGED=1
  fi
  # md5 for IPv4 (compatibility with older clients / TablePlus / DBeaver defaults)
  if ! grep -qE "^host[[:space:]]+all[[:space:]]+all[[:space:]]+0\.0\.0\.0/0[[:space:]]+md5" "$PG_HBA" 2>/dev/null; then
    run_sudo bash -c "printf 'host\tall\tall\t0.0.0.0/0\tmd5\n' >> \"$PG_HBA\"" 2>/dev/null || true
  fi
  # scram-sha-256 for IPv6
  if ! grep -qE "^host[[:space:]]+all[[:space:]]+all[[:space:]]+::/0" "$PG_HBA" 2>/dev/null; then
    run_sudo bash -c "printf 'host\tall\tall\t::/0\t\tscram-sha-256\n' >> \"$PG_HBA\"" 2>/dev/null || true
  fi
  if [ "$HBA_CHANGED" = "1" ]; then
    HBA_OK=1
    PG_STEPS="$PG_STEPS,hba:OK($PG_HBA)"
  else
    PG_STEPS="$PG_STEPS,hba:WRITE_FAILED"
  fi
else
  PG_STEPS="$PG_STEPS,hba:NOT_FOUND"
fi

# Step 3: RESTART PostgreSQL (listen_addresses requires full restart)
RESTARTED=0
if run_sudo systemctl restart postgresql 2>/dev/null; then
  RESTARTED=1
elif run_sudo pg_ctlcluster "$(ls /etc/postgresql 2>/dev/null | sort -V | tail -1)" main restart 2>/dev/null; then
  RESTARTED=1
elif run_sudo service postgresql restart 2>/dev/null; then
  RESTARTED=1
fi

if [ "$RESTARTED" = "1" ]; then
  PG_STEPS="$PG_STEPS,restarted:OK"
  if [ "$HBA_OK" = "1" ]; then
    PG_OK=1
    PG_MSG="Restarted. listen_addresses=* active. pg_hba allows all hosts (scram-sha-256 + md5). Connect on port 5432."
  else
    PG_OK=0
    PG_MSG="Restarted but pg_hba.conf NOT updated — connections will still be rejected. Add manually: sudo bash -c \"printf 'host all all 0.0.0.0/0 scram-sha-256\n' >> $PG_HBA\" then reload."
  fi
else
  run_sudo -u postgres psql -t -A -c "SELECT pg_reload_conf();" 2>/dev/null || true
  PG_STEPS="$PG_STEPS,restarted:FAILED"
  if [ "$HBA_OK" = "1" ]; then
    PG_OK=0
    PG_MSG="pg_hba.conf updated but PostgreSQL restart FAILED — listen_addresses not yet active. Run: sudo systemctl restart postgresql"
  else
    PG_OK=0
    PG_MSG="pg_hba.conf NOT updated and restart FAILED. Run: sudo bash -c \"printf 'host all all 0.0.0.0/0 scram-sha-256\n' >> $PG_HBA && systemctl restart postgresql\""
  fi
fi
echo "MESH_REMOTE|pg|$PG_OK|$PG_MSG"

# ── Redis ─────────────────────────────────────────────────────────────────────
REDIS_OK=0
REDIS_MSG="Redis: not checked"

# Check if Redis is running first
REDIS_PING=$(redis-cli PING 2>/dev/null || true)
if [ "$REDIS_PING" = "PONG" ]; then
  # Try CONFIG SET at runtime — no file access required
  CFG_SET_OUT=$(redis-cli CONFIG SET bind "0.0.0.0" 2>&1 || true)
  if echo "$CFG_SET_OUT" | grep -qi "OK"; then
    REDIS_OK=1
    REDIS_MSG="bind=0.0.0.0 set at runtime (CONFIG SET)"
    # Persist to config file
    REWRITE_OUT=$(redis-cli CONFIG REWRITE 2>&1 || true)
    if echo "$REWRITE_OUT" | grep -qi "OK"; then
      REDIS_MSG="$REDIS_MSG + saved to redis.conf (CONFIG REWRITE)"
    else
      REDIS_MSG="$REDIS_MSG (CONFIG REWRITE not saved: $REWRITE_OUT)"
    fi
  else
    # CONFIG SET bind rejected (Redis 7+ restricts it) — fall back to file
    REDIS_CONF=""
    # Try to find config via process args
    REDIS_CONF_PS="$(ps aux 2>/dev/null | grep -E 'redis-server[[:space:]].*\.conf' | grep -v grep | awk '{{for(i=1;i<=NF;i++) if($i~/\.conf$/) print $i}}' | head -1 || true)"
    [ -n "$REDIS_CONF_PS" ] && [ -f "$REDIS_CONF_PS" ] && REDIS_CONF="$REDIS_CONF_PS"
    # Fallback: common paths
    if [ -z "$REDIS_CONF" ]; then
      for cand in /etc/redis/redis.conf /etc/redis.conf /usr/local/etc/redis.conf /etc/redis/redis-server.conf; do
        [ -f "$cand" ] && REDIS_CONF="$cand" && break
      done
    fi
    if [ -n "$REDIS_CONF" ]; then
      if grep -qE "^[[:space:]]*bind[[:space:]]" "$REDIS_CONF" 2>/dev/null; then
        run_sudo sed -i "s|^[[:space:]]*bind[[:space:]].*|bind 0.0.0.0|" "$REDIS_CONF" 2>/dev/null
      else
        printf "\nbind 0.0.0.0\n" | run_sudo tee -a "$REDIS_CONF" >/dev/null 2>&1 || true
      fi
      if grep -qE "^[[:space:]]*protected-mode[[:space:]]" "$REDIS_CONF" 2>/dev/null; then
        run_sudo sed -i "s|^[[:space:]]*protected-mode[[:space:]].*|protected-mode no|" "$REDIS_CONF" 2>/dev/null || true
      else
        printf "\nprotected-mode no\n" | run_sudo tee -a "$REDIS_CONF" >/dev/null 2>&1 || true
      fi
      if run_sudo systemctl restart redis-server 2>/dev/null \
         || run_sudo systemctl restart redis 2>/dev/null \
         || run_sudo service redis-server restart 2>/dev/null \
         || run_sudo service redis restart 2>/dev/null; then
        REDIS_OK=1
        REDIS_MSG="redis.conf edited (bind 0.0.0.0) + Redis restarted"
      else
        REDIS_MSG="redis.conf edited but restart failed — run: sudo systemctl restart redis-server"
      fi
    else
      REDIS_MSG="CONFIG SET bind rejected ($CFG_SET_OUT) and redis.conf not found — try: redis-cli CONFIG SET bind '127.0.0.1 0.0.0.0'"
    fi
  fi
  # Remove protected-mode at runtime too (if still running)
  redis-cli CONFIG SET protected-mode no 2>/dev/null || true
else
  REDIS_MSG="Redis is not running or not reachable — start Redis first"
fi
echo "MESH_REMOTE|redis|$REDIS_OK|$REDIS_MSG"
echo "MESH_REMOTE|done"
"#,
        sudo_graceful = sudo_helpers_graceful(sudo_password),
    );

    let payload = connection.exec(&wrap_db_script(&body)).await?;

    let mut pg_ok = false;
    let mut pg_msg = "Not configured".to_string();
    let mut redis_ok = false;
    let mut redis_msg = "Not configured".to_string();

    for line in payload.lines().map(str::trim) {
        if let Some(rest) = line.strip_prefix("MESH_REMOTE|pg|") {
            let parts: Vec<&str> = rest.splitn(2, '|').collect();
            pg_ok = parts.first().map(|v| *v == "1").unwrap_or(false);
            pg_msg = parts.get(1).unwrap_or(&"").to_string();
        } else if let Some(rest) = line.strip_prefix("MESH_REMOTE|redis|") {
            let parts: Vec<&str> = rest.splitn(2, '|').collect();
            redis_ok = parts.first().map(|v| *v == "1").unwrap_or(false);
            redis_msg = parts.get(1).unwrap_or(&"").to_string();
        }
    }

    // Only report overall success when BOTH pg_hba.conf and listen_addresses
    // changes actually applied — a true pg_ok already requires both.
    let success = pg_ok && redis_ok;
    let message = match (pg_ok, redis_ok) {
        (true, true) => "PostgreSQL and Redis configured for external connections. Open ports 5432 and 6379 in your firewall if needed.".into(),
        (true, false) => format!("PostgreSQL configured. Redis issue: {redis_msg}"),
        (false, true) => format!("Redis configured. PostgreSQL issue: {pg_msg}"),
        (false, false) => format!("Remote access failed. PG: {pg_msg} | Redis: {redis_msg}"),
    };

    Ok(ConfigureRemoteAccessResult {
        postgresql_configured: pg_ok,
        postgresql_message: pg_msg,
        redis_configured: redis_ok,
        redis_message: redis_msg,
        success,
        message,
    })
}

/// Wraps a script body in a base64-encoded execution shell so single quotes,
/// heredocs, and other special characters inside the script are never
/// misinterpreted by the outer SSH command shell.
fn wrap_db_script(body: &str) -> String {
    let encoded = STANDARD.encode(body.as_bytes());
    format!("sh -lc \"echo '{encoded}' | base64 -d | bash\" 2>&1")
}

async fn run_script(connection: &SshConnection, script: &str) -> Result<(), DbProjectError> {
    let payload = connection.exec(script).await?;
    if payload.lines().any(|line| line.contains("MESH_DB_PROJECT|ok|")) {
        return Ok(());
    }
    // Extract the most useful error line — prefer explicit fail sentinel, fall back to last non-empty
    let last_useful = payload
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .last()
        .unwrap_or("unknown error");
    if payload.contains("MESH_DB_PROJECT|fail|") || payload.contains("sudo required") {
        let detail = payload
            .lines()
            .map(str::trim)
            .filter(|line| line.contains("MESH_DB_PROJECT|fail|") || line.contains("sudo required"))
            .last()
            .unwrap_or(last_useful)
            .trim_start_matches("MESH_DB_PROJECT|fail|")
            .to_string();
        return Err(DbProjectError::Operation(detail));
    }
    // Prefer lines that look like actual errors for better diagnostics
    let error_detail = payload
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line.is_empty()
                && (line.contains("ERROR")
                    || line.contains("FATAL")
                    || line.contains("error")
                    || line.contains("failed")
                    || line.starts_with("psql:")
                    || line.starts_with("redis"))
        })
        .last()
        .unwrap_or(last_useful);
    Err(DbProjectError::Operation(format!(
        "Project provisioning failed: {error_detail}"
    )))
}

fn sudo_helpers(sudo_password: Option<&str>) -> String {
    let pass_b64 = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| STANDARD.encode(value.as_bytes()))
        .unwrap_or_default();
    // The script is already base64-wrapped so we can freely use any characters here.
    format!(
        r#"SUDO_PASS="$(printf '%s' '{pass_b64}' | base64 -d 2>/dev/null || true)"
run_sudo() {{
  if sudo -n true >/dev/null 2>&1; then sudo "$@"; return; fi
  if [ -n "$SUDO_PASS" ]; then printf '%s\n' "$SUDO_PASS" | sudo -S "$@"; return; fi
  echo "MESH_DB_PROJECT|fail|sudo required"
  exit 1
}}"#
    )
}

/// Like sudo_helpers but uses `return 1` instead of `exit 1` so each section
/// of the configure_remote_access script can still run even if sudo is
/// unavailable for one section.
fn sudo_helpers_graceful(sudo_password: Option<&str>) -> String {
    let pass_b64 = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| STANDARD.encode(value.as_bytes()))
        .unwrap_or_default();
    format!(
        r#"SUDO_PASS="$(printf '%s' '{pass_b64}' | base64 -d 2>/dev/null || true)"
run_sudo() {{
  if sudo -n true >/dev/null 2>&1; then sudo "$@"; return $?; fi
  if [ -n "$SUDO_PASS" ]; then printf '%s\n' "$SUDO_PASS" | sudo -S "$@" 2>/dev/null; return $?; fi
  return 1
}}"#
    )
}

fn shell_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn unix_timestamp_secs() -> i64 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::{params, Connection};

    fn open_test_db() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory db");
        conn.execute_batch(
            "CREATE TABLE db_projects (
                id TEXT PRIMARY KEY NOT NULL,
                profile_id TEXT NOT NULL,
                workspace_project_id TEXT NOT NULL DEFAULT '',
                name TEXT NOT NULL,
                engine TEXT NOT NULL,
                resource_name TEXT NOT NULL,
                username TEXT NOT NULL,
                password TEXT NOT NULL,
                canvas_x REAL NOT NULL DEFAULT 120,
                canvas_y REAL NOT NULL DEFAULT 120,
                host TEXT NOT NULL,
                port INTEGER NOT NULL,
                redis_db_index INTEGER,
                redis_key_prefix TEXT,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
            );",
        )
        .expect("create table");
        conn
    }

    fn insert_test_row(conn: &Connection, created_at: impl rusqlite::ToSql) {
        conn.execute(
            "INSERT INTO db_projects (
                id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
            params![
                "id-1",
                "profile-1",
                "workspace-1",
                "Demo",
                "postgresql",
                "mesh_p_demo",
                "mesh_p_demo",
                "secret",
                120.0,
                120.0,
                "127.0.0.1",
                5432,
                None::<i32>,
                None::<&str>,
                created_at,
            ],
        )
        .expect("insert row");
    }

    #[test]
    fn map_row_reads_integer_created_at() {
        let conn = open_test_db();
        insert_test_row(&conn, 1_700_000_000_i64);

        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects WHERE id = ?1",
            )
            .expect("prepare");
        let row = stmt.query_row(["id-1"], map_row).expect("map row");

        assert_eq!(row.created_at, 1_700_000_000);
    }

    #[test]
    fn map_row_reads_text_created_at_from_legacy_rows() {
        let conn = open_test_db();
        insert_test_row(&conn, "1700000001");

        let mut stmt = conn
            .prepare(
                "SELECT id, profile_id, workspace_project_id, name, engine, resource_name, username, password,
                        canvas_x, canvas_y, host, port, redis_db_index, redis_key_prefix, created_at
                 FROM db_projects WHERE id = ?1",
            )
            .expect("prepare");
        let row = stmt.query_row(["id-1"], map_row).expect("map row");

        assert_eq!(row.created_at, 1_700_000_001);
    }

    #[test]
    fn migration_normalizes_text_created_at() {
        let conn = open_test_db();
        insert_test_row(&conn, "1700000042");

        conn.execute_batch(
            "UPDATE db_projects
             SET created_at = CAST(created_at AS INTEGER)
             WHERE typeof(created_at) != 'integer';",
        )
        .expect("migrate");

        let stored_type: String = conn
            .query_row(
                "SELECT typeof(created_at) FROM db_projects WHERE id = ?1",
                ["id-1"],
                |row| row.get(0),
            )
            .expect("typeof");
        assert_eq!(stored_type, "integer");
    }
}
