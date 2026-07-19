use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use thiserror::Error;

use super::connection::{SshConnection, SshError};
use super::script::wrap_bash;

const DEPLOY_ROOT: &str = "$HOME/mesh-deployments";
pub const DEPLOY_LOG_EVENT: &str = "deploy://log";
const PATH_EXPORT: &str = r#"export PATH="/usr/local/go/bin:$HOME/go/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | sort -V | tail -1)/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH""#;
const DEPLOY_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Debug, Error)]
pub enum DeployError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("invalid repository URL: {0}")]
    InvalidRepo(String),
    #[error("invalid app name: {0}")]
    InvalidName(String),
    #[error("deploy failed: {0}")]
    Failed(String),
    #[error("{0}")]
    Operation(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployLogLine {
    pub chunk: String,
    pub stderr: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployStep {
    pub label: String,
    pub success: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployResult {
    pub app_name: String,
    pub repo_url: String,
    pub deploy_dir: String,
    pub pm2_name: String,
    pub success: bool,
    pub steps: Vec<DeployStep>,
    pub port: Option<u16>,
    pub local_url: Option<String>,
    pub server_host: String,
    pub message: String,
    pub log_output: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullDeployOptions {
    pub install_command: Option<String>,
    pub build_command: Option<String>,
    pub start_command: Option<String>,
    pub run_install: bool,
    pub run_build: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GithubCheckResult {
    pub app_name: String,
    pub repo_url: Option<String>,
    pub reachable: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteUpdateCheck {
    pub app_name: String,
    pub changed: bool,
    pub local_sha: String,
    pub remote_sha: String,
    pub branch: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeploymentEntry {
    pub app_name: String,
    pub repo_url: Option<String>,
    pub deploy_dir: String,
    pub pm2_name: String,
    pub pm2_status: Option<String>,
    pub port: Option<u16>,
    pub local_url: Option<String>,
    pub source_type: String,
    pub source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployOverview {
    pub deployments: Vec<DeploymentEntry>,
    pub server_host: String,
    pub deploy_root: String,
    pub fetched_at: String,
}

pub async fn list_deployments(
    connection: &SshConnection,
    server_host: &str,
) -> Result<DeployOverview, DeployError> {
    let script = format!(
        r#"sh -lc '{PATH_EXPORT}; ROOT={DEPLOY_ROOT}; echo MESH_DEPLOY_ROOT|$ROOT; for d in "$ROOT"/*; do [ -d "$d" ] || continue; name=$(basename "$d"); url=""; if [ -f "$d/.mesh-repo" ]; then url=$(cat "$d/.mesh-repo" 2>/dev/null); fi; src="github"; if [ -f "$d/.mesh-source" ]; then src=$(cat "$d/.mesh-source" 2>/dev/null); fi; extra=""; if [ -f "$d/.mesh-local-path" ]; then extra=$(cat "$d/.mesh-local-path" 2>/dev/null); elif [ -f "$d/.mesh-server-path" ]; then extra=$(cat "$d/.mesh-server-path" 2>/dev/null); fi; saved_port=""; if [ -f "$d/.mesh-port" ]; then saved_port=$(tr -cd "0-9" < "$d/.mesh-port" | head -c 6); fi; echo MESH_DEPLOY|$name|$url|$d|$src|$extra|$saved_port; done'"#
    );
    let payload = connection.exec(&script).await?;
    let mut deployments = Vec::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_DEPLOY|") {
            let parts: Vec<&str> = rest.splitn(7, '|').collect();
            if parts.len() < 3 {
                continue;
            }
            let app_name = parts[0].to_string();
            let repo_url = if parts[1].is_empty() {
                None
            } else {
                Some(parts[1].to_string())
            };
            let deploy_dir = parts[2].to_string();
            let source_type = parts
                .get(3)
                .filter(|value| !value.is_empty())
                .unwrap_or(&"github")
                .to_string();
            let source_path = parts
                .get(4)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_string());
            let saved_port = parts
                .get(5)
                .and_then(|value| value.trim().parse::<u16>().ok())
                .filter(|port| *port > 0);
            let pm2_name = format!("mesh-{app_name}");
            deployments.push(DeploymentEntry {
                app_name,
                repo_url,
                deploy_dir,
                pm2_name,
                pm2_status: None,
                port: saved_port,
                local_url: None,
                source_type,
                source_path,
            });
        }
    }

    merge_mesh_pm2_deployments(connection, &mut deployments).await?;
    enrich_with_pm2_ports(connection, server_host, &mut deployments).await?;
    enrich_ports_from_deploy_dirs(connection, server_host, &mut deployments).await?;

    Ok(DeployOverview {
        deployments,
        server_host: server_host.to_string(),
        deploy_root: DEPLOY_ROOT.replace("$HOME", "~"),
        fetched_at: unix_timestamp(),
    })
}

pub async fn run_deploy(
    connection: &SshConnection,
    server_host: &str,
    repo_url: &str,
    install_command: Option<&str>,
    build_command: Option<&str>,
    start_command: &str,
    app_name: Option<&str>,
    project_root: Option<&str>,
    env_mesh: Option<&str>,
    env_runtime: Option<&str>,
    on_log: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
) -> Result<DeployResult, DeployError> {
    let repo_url = validate_repo_url(repo_url)?;
    let slug = app_name
        .map(validate_app_name)
        .transpose()?
        .unwrap_or_else(|| slug_from_repo(&repo_url));
    validate_app_name(&slug)?;

    let start_command = start_command.trim();
    let install_command = install_command.map(str::trim).filter(|s| !s.is_empty());
    let build_command = build_command.map(str::trim).filter(|s| !s.is_empty());
    let env_mesh = env_mesh.map(str::trim).filter(|s| !s.is_empty());
    let env_runtime = env_runtime.map(str::trim).filter(|s| !s.is_empty());
    let project_root = project_root.map(str::trim).filter(|s| !s.is_empty() && *s != ".");
    let pm2_name = format!("mesh-{slug}");
    let deploy_dir = format!("{DEPLOY_ROOT}/{slug}");

    let body = build_deploy_body(
        DeployMode::Fresh {
            repo_url: &repo_url,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        },
        &slug,
        &pm2_name,
        project_root,
    );
    let (payload, failed) = exec_deploy_script(connection, &body, on_log).await?;
    finish_deploy_result(
        slug,
        repo_url,
        deploy_dir,
        pm2_name,
        server_host,
        payload,
        failed,
    )
}

pub async fn run_deploy_from_upload(
    connection: &SshConnection,
    server_host: &str,
    archive_remote_path: &str,
    local_label: &str,
    source_type: &str,
    install_command: Option<&str>,
    build_command: Option<&str>,
    start_command: &str,
    app_name: Option<&str>,
    project_root: Option<&str>,
    env_mesh: Option<&str>,
    env_runtime: Option<&str>,
    on_log: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
) -> Result<DeployResult, DeployError> {
    let slug = app_name
        .map(validate_app_name)
        .transpose()?
        .unwrap_or_else(|| slug_from_label(local_label));
    validate_app_name(&slug)?;

    let start_command = start_command.trim();
    let install_command = install_command.map(str::trim).filter(|s| !s.is_empty());
    let build_command = build_command.map(str::trim).filter(|s| !s.is_empty());
    let env_mesh = env_mesh.map(str::trim).filter(|s| !s.is_empty());
    let env_runtime = env_runtime.map(str::trim).filter(|s| !s.is_empty());
    let project_root = project_root.map(str::trim).filter(|s| !s.is_empty() && *s != ".");
    let pm2_name = format!("mesh-{slug}");
    let deploy_dir = format!("{DEPLOY_ROOT}/{slug}");

    let body = build_deploy_body(
        DeployMode::Upload {
            archive_remote_path,
            local_label,
            source_type,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        },
        &slug,
        &pm2_name,
        project_root,
    );
    let (payload, failed) = exec_deploy_script(connection, &body, on_log).await?;
    finish_deploy_result(
        slug,
        String::new(),
        deploy_dir,
        pm2_name,
        server_host,
        payload,
        failed,
    )
}

pub async fn run_deploy_from_server_path(
    connection: &SshConnection,
    server_host: &str,
    server_path: &str,
    install_command: Option<&str>,
    build_command: Option<&str>,
    start_command: &str,
    app_name: Option<&str>,
    project_root: Option<&str>,
    env_mesh: Option<&str>,
    env_runtime: Option<&str>,
    on_log: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
) -> Result<DeployResult, DeployError> {
    let server_path = server_path.trim();
    if server_path.is_empty() || server_path.contains('\n') {
        return Err(DeployError::Operation("Invalid server folder path".into()));
    }

    let slug = app_name
        .map(validate_app_name)
        .transpose()?
        .unwrap_or_else(|| slug_from_label(server_path));
    validate_app_name(&slug)?;

    let start_command = start_command.trim();
    let install_command = install_command.map(str::trim).filter(|s| !s.is_empty());
    let build_command = build_command.map(str::trim).filter(|s| !s.is_empty());
    let env_mesh = env_mesh.map(str::trim).filter(|s| !s.is_empty());
    let env_runtime = env_runtime.map(str::trim).filter(|s| !s.is_empty());
    let project_root = project_root.map(str::trim).filter(|s| !s.is_empty() && *s != ".");
    let pm2_name = format!("mesh-{slug}");
    let deploy_dir = format!("{DEPLOY_ROOT}/{slug}");

    let body = build_deploy_body(
        DeployMode::ServerPath {
            server_path,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        },
        &slug,
        &pm2_name,
        project_root,
    );
    let (payload, failed) = exec_deploy_script(connection, &body, on_log).await?;
    finish_deploy_result(
        slug,
        String::new(),
        deploy_dir,
        pm2_name,
        server_host,
        payload,
        failed,
    )
}

pub async fn read_deploy_env(
    connection: &SshConnection,
    app_name: &str,
) -> Result<String, DeployError> {
    let slug = validate_app_name(app_name)?;
    let dir = deploy_dir_for(&slug);
    let body = format!(
        r#"DIR="{dir}"
if [ -f "$DIR/.mesh-env" ]; then cat "$DIR/.mesh-env"
elif [ -f "$DIR/.env" ]; then cat "$DIR/.env"
fi"#
    );
    connection
        .exec(&wrap_bash(&body))
        .await
        .map_err(|error| DeployError::Failed(error.to_string()))
}

pub async fn sync_deploy_env_for_pull(
    connection: &SshConnection,
    store: &crate::store::AppStore,
    workspace_project_id: Option<&str>,
    app_name: &str,
) -> Result<(), DeployError> {
    let slug = validate_app_name(app_name)?;
    let raw = read_deploy_env(connection, app_name).await?;
    if raw.trim().is_empty() {
        return Ok(());
    }
    let resolved = super::db_projects::resolve_deploy_env_content(
        store,
        workspace_project_id,
        Some(raw.trim()),
    )
    .map_err(DeployError::Operation)?;
    let Some(runtime_env) = resolved else {
        return Ok(());
    };
    write_deploy_env_files(connection, &slug, Some(raw.trim()), &runtime_env).await
}

async fn write_deploy_env_files(
    connection: &SshConnection,
    slug: &str,
    mesh_env: Option<&str>,
    runtime_env: &str,
) -> Result<(), DeployError> {
    let dir = deploy_dir_for(slug);
    let mesh_block = mesh_env
        .filter(|value| !value.trim().is_empty())
        .map(|value| b64_write(r#""$DEPLOY_DIR/.mesh-env""#, value))
        .unwrap_or_default();
    let runtime_block = b64_write(r#""$DEPLOY_DIR/.env""#, runtime_env);
    let body = format!(
        r#"set -e
DEPLOY_DIR="{dir}"
mkdir -p "$DEPLOY_DIR"
{mesh_block}
{runtime_block}
echo synced"#,
        mesh_block = mesh_block,
        runtime_block = runtime_block,
    );
    connection
        .exec(&wrap_bash(&body))
        .await
        .map_err(|error| DeployError::Failed(error.to_string()))?;
    Ok(())
}

async fn read_deploy_port_for_removal(
    connection: &SshConnection,
    slug: &str,
    pm2_name: &str,
) -> Option<u16> {
    let dir = deploy_dir_for(slug);
    // IMPORTANT: mesh_port_for_root_pid must be defined BEFORE it is called.
    // SS must also be captured before the function that uses it runs.
    let body = format!(
        r#"{PATH_EXPORT}
DIR="{dir}"
PM2="{pm2_name}"
SS=$(ss -tlnp 2>/dev/null | tail -n +2)
mesh_port_for_root_pid() {{
  local queue="$1"
  local seen=""
  while [ -n "$queue" ]; do
    local p="${{queue%% *}}"
    [ -z "$p" ] && break
    queue="${{queue#"$p"}}"
    queue="${{queue# }}"
    case " $seen " in *" $p "*) continue ;; esac
    seen="$seen $p"
    line=$(printf '%s\n' "$SS" | grep -F "pid=$p," | head -1)
    if [ -z "$line" ]; then
      line=$(printf '%s\n' "$SS" | grep -F "pid=$p)" | head -1)
    fi
    if [ -n "$line" ]; then
      local_addr=$(echo "$line" | awk '{{print $4}}')
      port=${{local_addr##*:}}
      if [ -n "$port" ]; then echo "$port"; return 0; fi
    fi
    for child in $(pgrep -P "$p" 2>/dev/null); do queue="$queue $child"; done
  done
  return 1
}}
if [ -f "$DIR/.env" ]; then
  v=$(grep -m1 "^PORT=" "$DIR/.env" 2>/dev/null | cut -d= -f2- | tr -d " \r\"'")
  case "$v" in
    ''|*[!0-9]*) ;;
    *) echo "$v"; exit 0 ;;
  esac
fi
pid=$(pm2 jlist 2>/dev/null | grep -F "\"name\":\"$PM2\"" -A20 | grep -m1 '"pid"' | grep -Eo '[0-9]+' | head -1)
if [ -n "$pid" ]; then
  port=$(mesh_port_for_root_pid "$pid" 2>/dev/null || true)
  if [ -n "$port" ]; then echo "$port"; exit 0; fi
fi"#,
        pm2_name = pm2_name,
    );
    let payload = connection.exec(&wrap_bash(&body)).await.ok()?;
    payload
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .and_then(|line| line.parse::<u16>().ok())
}

fn proxy_bound_to_deployment(
    proxy: &super::proxy::NginxProxyEntry,
    pm2_name: &str,
    deploy_port: Option<u16>,
) -> bool {
    if proxy.pm2_app.as_deref() == Some(pm2_name) {
        return true;
    }
    if let Some(port) = deploy_port {
        if proxy.target_port == port {
            return true;
        }
    }
    false
}

pub async fn pull_deploy(
    connection: &SshConnection,
    server_host: &str,
    app_name: &str,
    on_log: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
    options: Option<PullDeployOptions>,
) -> Result<DeployResult, DeployError> {
    let slug = validate_app_name(app_name)?;
    let pm2_name = format!("mesh-{slug}");
    let deploy_dir = format!("{DEPLOY_ROOT}/{slug}");

    let body = build_deploy_body(
        DeployMode::Pull {
            options: options.as_ref(),
        },
        &slug,
        &pm2_name,
        None,
    );
    let (payload, failed) = exec_deploy_script(connection, &body, on_log).await?;
    let repo_url = read_deploy_meta(connection, &slug).await.unwrap_or_default();
    finish_deploy_result(
        slug,
        repo_url,
        deploy_dir,
        pm2_name,
        server_host,
        payload,
        failed,
    )
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveDeployResult {
    pub app_name: String,
    pub removed: bool,
    pub message: String,
    pub manual_commands: Vec<String>,
}

pub async fn remove_deployment(
    connection: &SshConnection,
    app_name: &str,
) -> Result<RemoveDeployResult, DeployError> {
    let slug = validate_app_name(app_name)?;
    let pm2_name = format!("mesh-{slug}");
    let deploy_dir = format!("{DEPLOY_ROOT}/{slug}");

    let deploy_port = read_deploy_port_for_removal(connection, &slug, &pm2_name).await;
    let mut manual_commands = Vec::new();
    let mut notes = Vec::new();
    let mut nginx_pending = false;

    match super::proxy::collect_overview(connection, "0.0.0.0", "", "").await {
        Ok(overview) => {
            for proxy in overview.proxies {
                if !proxy_bound_to_deployment(&proxy, &pm2_name, deploy_port) {
                    continue;
                }
                match super::proxy::remove_proxy(connection, &proxy.domain).await {
                    Ok(result) => {
                        if result.removed {
                            notes.push(format!("Removed domain {}", proxy.domain));
                        } else {
                            nginx_pending = true;
                            notes.push(format!(
                                "Domain {} staged — finish removal in Server terminal",
                                proxy.domain
                            ));
                            manual_commands.extend(result.apply_commands);
                        }
                    }
                    Err(error) => {
                        nginx_pending = true;
                        notes.push(format!("Domain {}: {error}", proxy.domain));
                    }
                }
            }
        }
        Err(error) => {
            nginx_pending = true;
            notes.push(format!(
                "Could not scan nginx proxies — verify domains manually: {error}"
            ));
        }
    }

    let body = format!(
        r#"set -e
{PATH_EXPORT}
PM2="{pm2_name}"
DIR="{deploy_dir}"
pm2 delete "$PM2" >/dev/null 2>&1 || true
pm2 save >/dev/null 2>&1 || true
if [ -d "$DIR" ]; then rm -rf "$DIR"; fi
echo removed"#
    );

    connection
        .exec(&wrap_bash(&body))
        .await
        .map_err(|error| DeployError::Failed(error.to_string()))?;

    let fully_removed = !nginx_pending && manual_commands.is_empty();
    let message = if notes.is_empty() {
        format!("Deleted project {slug} — PM2 process and server codebase removed.")
    } else if fully_removed {
        format!(
            "Deleted project {slug} — PM2 and codebase removed. {}",
            notes.join(" ")
        )
    } else {
        format!(
            "Deleted project {slug} — PM2 and codebase removed. Finish nginx cleanup in Server terminal. {}",
            notes.join(" ")
        )
    };

    Ok(RemoveDeployResult {
        app_name: slug,
        removed: fully_removed,
        message,
        manual_commands,
    })
}

async fn read_deploy_meta(connection: &SshConnection, slug: &str) -> Result<String, DeployError> {
    Ok(read_meta_in_dir(connection, slug, ".mesh-repo").await)
}

async fn read_meta_in_dir(connection: &SshConnection, slug: &str, file: &str) -> String {
    const ALLOWED: &[&str] = &[
        ".mesh-install",
        ".mesh-build",
        ".mesh-start",
        ".mesh-repo",
    ];
    if !ALLOWED.contains(&file) {
        return String::new();
    }
    let dir = deploy_dir_for(slug);
    let body = format!(
        r#"DIR="{dir}"
cat "$DIR/{file}" 2>/dev/null || true"#,
        file = file,
    );
    connection
        .exec(&wrap_bash(&body))
        .await
        .unwrap_or_default()
        .trim()
        .to_string()
}

pub async fn read_deploy_commands(
    connection: &SshConnection,
    app_name: &str,
) -> Result<(String, String, String), DeployError> {
    let slug = validate_app_name(app_name)?;
    let install = read_meta_in_dir(connection, &slug, ".mesh-install").await;
    let build = read_meta_in_dir(connection, &slug, ".mesh-build").await;
    let start = read_meta_in_dir(connection, &slug, ".mesh-start").await;
    Ok((install, build, start))
}

pub async fn save_deploy_commands(
    connection: &SshConnection,
    app_name: &str,
    install_command: Option<&str>,
    build_command: Option<&str>,
    start_command: &str,
) -> Result<(), DeployError> {
    let slug = validate_app_name(app_name)?;
    let start_command = start_command.trim();
    if start_command.is_empty() {
        return Err(DeployError::Operation(
            "Start command is required for auto-pull".into(),
        ));
    }
    let dir = deploy_dir_for(&slug);
    let install = install_command.unwrap_or("").trim();
    let build = build_command.unwrap_or("").trim();
    let mut writes = vec![
        b64_write(&format!(r#""$DIR/.mesh-start""#), start_command),
    ];
    if !install.is_empty() {
        writes.push(b64_write(r#""$DIR/.mesh-install""#, install));
    } else {
        writes.push(r#"rm -f "$DIR/.mesh-install""#.into());
    }
    if !build.is_empty() {
        writes.push(b64_write(r#""$DIR/.mesh-build""#, build));
    } else {
        writes.push(r#"rm -f "$DIR/.mesh-build""#.into());
    }
    let write_block = writes.join("\n");
    let body = format!(
        r#"set -e
DIR="{dir}"
if [ ! -d "$DIR" ]; then echo "missing"; exit 22; fi
{write_block}
echo ok"#
    );
    let payload = connection.exec(&wrap_bash(&body)).await?;
    if !payload.contains("ok") {
        return Err(DeployError::Failed(
            "Failed to save deploy commands on server".into(),
        ));
    }
    Ok(())
}

pub async fn check_github_for_app(
    connection: &SshConnection,
    app_name: &str,
) -> Result<GithubCheckResult, DeployError> {
    let slug = validate_app_name(app_name)?;
    let dir = deploy_dir_for(&slug);
    let body = format!(
        r#"set -e
DIR="{dir}"
if [ ! -d "$DIR/.git" ]; then echo "MESH_GH|no_repo||Not a git repository — deploy first"; exit 0; fi
URL=$(git -C "$DIR" remote get-url origin 2>/dev/null || true)
if [ -z "$URL" ]; then echo "MESH_GH|no_remote||No git remote configured"; exit 0; fi
export GIT_TERMINAL_PROMPT=0
BRANCH=$(git -C "$DIR" symbolic-ref --short HEAD 2>/dev/null || echo main)
if git -C "$DIR" ls-remote --exit-code origin "refs/heads/$BRANCH" >/dev/null 2>&1; then
  echo "MESH_GH|ok|$URL|GitHub reachable on branch $BRANCH"
else
  echo "MESH_GH|fail|$URL|Cannot reach GitHub — check deploy keys or HTTPS credentials"
fi"#
    );
    let payload = connection.exec(&wrap_bash(&body)).await?;
    parse_github_result(&slug, &payload)
}

pub async fn check_remote_update(
    connection: &SshConnection,
    app_name: &str,
) -> Result<RemoteUpdateCheck, DeployError> {
    let slug = validate_app_name(app_name)?;
    let dir = deploy_dir_for(&slug);
    let body = format!(
        r#"set -e
DIR="{dir}"
if [ ! -d "$DIR/.git" ]; then echo "MESH_REMOTE|||no_repo|unchanged"; exit 0; fi
BRANCH=$(git -C "$DIR" symbolic-ref --short HEAD 2>/dev/null || echo main)
LOCAL=$(git -C "$DIR" rev-parse HEAD 2>/dev/null || echo "")
export GIT_TERMINAL_PROMPT=0
REMOTE=$(git -C "$DIR" ls-remote origin "refs/heads/$BRANCH" 2>/dev/null | awk "{{print $1}}" | head -1)
if [ -n "$LOCAL" ] && [ -n "$REMOTE" ] && [ "$LOCAL" != "$REMOTE" ]; then
  STATUS=changed
else
  STATUS=unchanged
fi
echo "MESH_REMOTE|$LOCAL|$REMOTE|$BRANCH|$STATUS"#
    );
    let payload = connection.exec(&wrap_bash(&body)).await?;
    parse_remote_update(&slug, &payload)
}

fn parse_github_result(app_name: &str, payload: &str) -> Result<GithubCheckResult, DeployError> {
    let line = payload
        .lines()
        .find(|line| line.starts_with("MESH_GH|"))
        .unwrap_or("MESH_GH|fail||Unknown");
    let parts: Vec<&str> = line.splitn(4, '|').collect();
    let status = parts.get(1).unwrap_or(&"fail");
    let repo_url = parts
        .get(2)
        .filter(|value| !value.is_empty())
        .map(|value| value.to_string());
    let message = parts.get(3).unwrap_or(&"").to_string();
    Ok(GithubCheckResult {
        app_name: app_name.to_string(),
        repo_url,
        reachable: *status == "ok",
        message,
    })
}

fn parse_remote_update(app_name: &str, payload: &str) -> Result<RemoteUpdateCheck, DeployError> {
    let line = payload
        .lines()
        .find(|line| line.starts_with("MESH_REMOTE|"))
        .unwrap_or("MESH_REMOTE||||unchanged");
    let parts: Vec<&str> = line.splitn(5, '|').collect();
    Ok(RemoteUpdateCheck {
        app_name: app_name.to_string(),
        local_sha: parts.get(1).unwrap_or(&"").to_string(),
        remote_sha: parts.get(2).unwrap_or(&"").to_string(),
        branch: parts.get(3).unwrap_or(&"main").to_string(),
        changed: parts.get(4).unwrap_or(&"unchanged") == &"changed",
    })
}

async fn merge_mesh_pm2_deployments(
    connection: &SshConnection,
    deployments: &mut Vec<DeploymentEntry>,
) -> Result<(), DeployError> {
    let script = format!(r#"sh -lc '{PATH_EXPORT}; pm2 jlist 2>/dev/null || echo "[]"'"#);
    let payload = connection.exec(&script).await?;
    let json_start = payload.find('[').unwrap_or(0);
    let json: serde_json::Value = serde_json::from_str(&payload[json_start..]).unwrap_or_default();

    let existing: std::collections::HashSet<String> =
        deployments.iter().map(|entry| entry.app_name.clone()).collect();

    let Some(list) = json.as_array() else {
        return Ok(());
    };

    for item in list {
        let name = item.get("name").and_then(|value| value.as_str()).unwrap_or("");
        let Some(slug) = name.strip_prefix("mesh-") else {
            continue;
        };
        if slug.is_empty() || existing.contains(slug) {
            continue;
        }

        deployments.push(DeploymentEntry {
            app_name: slug.to_string(),
            repo_url: None,
            deploy_dir: format!("{DEPLOY_ROOT}/{slug}"),
            pm2_name: name.to_string(),
            pm2_status: None,
            port: None,
            local_url: None,
            source_type: "local".into(),
            source_path: None,
        });
    }

    Ok(())
}

async fn enrich_with_pm2_ports(
    connection: &SshConnection,
    server_host: &str,
    deployments: &mut [DeploymentEntry],
) -> Result<(), DeployError> {
    if deployments.is_empty() {
        return Ok(());
    }

    let script = format!(
        r#"sh -lc '{PATH_EXPORT}; pm2 jlist 2>/dev/null || echo "[]"'"#
    );
    let payload = connection.exec(&script).await?;
    let json_start = payload.find('[').unwrap_or(0);
    let json: serde_json::Value = serde_json::from_str(&payload[json_start..]).unwrap_or_default();

    let mut name_to_status: std::collections::HashMap<String, (String, Option<u32>)> =
        std::collections::HashMap::new();
    let mut name_to_port: std::collections::HashMap<String, u16> = std::collections::HashMap::new();
    if let Some(list) = json.as_array() {
        for item in list {
            let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let status = item
                .get("pm2_env")
                .and_then(|env| env.get("status"))
                .and_then(|v| v.as_str())
                .unwrap_or("unknown")
                .to_string();
            let pid = item
                .get("pid")
                .and_then(|v| v.as_u64())
                .map(|v| v as u32);
            name_to_status.insert(name.to_string(), (status, pid));
            if let Some(port) = pm2_env_port(item) {
                name_to_port.insert(name.to_string(), port);
            }
        }
    }

    if !name_to_status.is_empty() {
        let mut port_calls = String::new();
        for (name, (_, pid)) in &name_to_status {
            if let Some(pid) = pid {
                let safe_name = name.replace('\\', "\\\\").replace('"', "\\\"");
                port_calls.push_str(&format!(
                    "port=$(mesh_port_for_root_pid {pid}); printf 'MESH_PM2_PORT|%s|%s\\n' \"{safe_name}\" \"$port\"\n"
                ));
            }
        }
        let body = format!(
            r#"{PATH_EXPORT}
SS=$(ss -tlnp 2>/dev/null | tail -n +2)
mesh_port_for_root_pid() {{
  local queue="$1"
  local seen=""
  while [ -n "$queue" ]; do
    local pid="${{queue%% *}}"
    [ -z "$pid" ] && break
    queue="${{queue#"$pid"}}"
    queue="${{queue# }}"
    case " $seen " in *" $pid "*) continue ;; esac
    seen="$seen $pid"
    line=$(printf '%s\n' "$SS" | grep -F "pid=$pid," | head -1)
    if [ -z "$line" ]; then
      line=$(printf '%s\n' "$SS" | grep -F "pid=$pid)" | head -1)
    fi
    if [ -n "$line" ]; then
      local_addr=$(echo "$line" | awk '{{print $4}}')
      port=${{local_addr##*:}}
      if [ -n "$port" ]; then echo "$port"; return 0; fi
    fi
    for child in $(pgrep -P "$pid" 2>/dev/null); do queue="$queue $child"; done
  done
  return 1
}}
{port_calls}"#
        );
        let port_payload = connection.exec(&wrap_bash(&body)).await?;
        for line in port_payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
            let Some(rest) = line.strip_prefix("MESH_PM2_PORT|") else {
                continue;
            };
            let mut parts = rest.splitn(3, '|');
            let Some(name) = parts.next() else {
                continue;
            };
            let Some(port_raw) = parts.next() else {
                continue;
            };
            let Ok(port) = port_raw.trim().parse::<u16>() else {
                continue;
            };
            if port > 0 {
                name_to_port.insert(name.to_string(), port);
            }
        }
    }

    for entry in deployments.iter_mut() {
        if let Some((status, _)) = name_to_status.get(&entry.pm2_name) {
            entry.pm2_status = Some(status.clone());
        }
        let port = name_to_port
            .get(&entry.pm2_name)
            .copied()
            .or(entry.port);
        if let Some(port) = port.filter(|value| *value > 0) {
            entry.port = Some(port);
            entry.local_url = Some(format!("http://{server_host}:{port}"));
        }
    }

    Ok(())
}

fn pm2_env_port(item: &serde_json::Value) -> Option<u16> {
    let env = item.get("pm2_env")?;
    if let Some(value) = parse_port_value(env.get("PORT")) {
        return Some(value);
    }
    for key in ["env", "env_production", "env_development"] {
        if let Some(nested) = env.get(key).and_then(|value| parse_port_value(value.get("PORT"))) {
            return Some(nested);
        }
    }
    None
}

fn parse_port_value(value: Option<&serde_json::Value>) -> Option<u16> {
    let value = value?;
    if let Some(number) = value.as_u64() {
        return u16::try_from(number).ok().filter(|port| *port > 0);
    }
    value
        .as_str()
        .and_then(|raw| raw.trim().parse::<u16>().ok())
        .filter(|port| *port > 0)
}

async fn enrich_ports_from_deploy_dirs(
    connection: &SshConnection,
    server_host: &str,
    deployments: &mut [DeploymentEntry],
) -> Result<(), DeployError> {
    let missing: Vec<String> = deployments
        .iter()
        .filter(|entry| entry.port.unwrap_or(0) == 0)
        .map(|entry| entry.app_name.clone())
        .collect();
    if missing.is_empty() {
        return Ok(());
    }

    let mut body = String::from(format!("ROOT={DEPLOY_ROOT}\n"));
    for slug in &missing {
        body.push_str(&format!(
            r#"DIR="$ROOT/{slug}"
port=""
if [ -f "$DIR/.mesh-port" ]; then
  port=$(tr -cd "0-9" < "$DIR/.mesh-port" | head -c 6)
elif [ -f "$DIR/.env" ]; then
  port=$(grep -E '^PORT=' "$DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -cd '0-9')
elif [ -f "$DIR/package.json" ] && grep -q '"next"' "$DIR/package.json" 2>/dev/null; then
  port=3000
fi
echo "MESH_ENV_PORT|mesh-{slug}|$port"
"#
        ));
    }

    let script = wrap_bash(&body);
    let payload = connection.exec(&script).await?;
    let mut slug_to_port: std::collections::HashMap<String, u16> = std::collections::HashMap::new();
    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let Some(rest) = line.strip_prefix("MESH_ENV_PORT|") else {
            continue;
        };
        let mut parts = rest.splitn(2, '|');
        let Some(pm2_name) = parts.next() else {
            continue;
        };
        let Some(port_raw) = parts.next() else {
            continue;
        };
        let Ok(port) = port_raw.trim().parse::<u16>() else {
            continue;
        };
        if port > 0 {
            if let Some(slug) = pm2_name.strip_prefix("mesh-") {
                slug_to_port.insert(slug.to_string(), port);
            }
        }
    }

    for entry in deployments.iter_mut() {
        if entry.port.unwrap_or(0) > 0 {
            continue;
        }
        if let Some(port) = slug_to_port.get(&entry.app_name).copied() {
            entry.port = Some(port);
            entry.local_url = Some(format!("http://{server_host}:{port}"));
        }
    }

    Ok(())
}

fn build_env_blocks(path_prefix: &str, mesh_env: Option<&str>, runtime_env: Option<&str>) -> String {
    let runtime = runtime_env.or(mesh_env);
    let mesh = mesh_env.or(runtime_env);
    match (mesh, runtime) {
        (None, None) => String::new(),
        (Some(mesh_text), Some(runtime_text)) if mesh_text != runtime_text => format!(
            "{}\n{}",
            b64_write(&format!(r#""{path_prefix}/.mesh-env""#), mesh_text),
            b64_write(&format!(r#""{path_prefix}/.env""#), runtime_text),
        ),
        (Some(text), _) | (None, Some(text)) => format!(
            "{}\n{}",
            b64_write(&format!(r#""{path_prefix}/.mesh-env""#), text),
            b64_write(&format!(r#""{path_prefix}/.env""#), text),
        ),
    }
}

enum DeployMode<'a> {
    Fresh {
        repo_url: &'a str,
        install_command: Option<&'a str>,
        build_command: Option<&'a str>,
        start_command: &'a str,
        env_mesh: Option<&'a str>,
        env_runtime: Option<&'a str>,
    },
    Pull {
        options: Option<&'a PullDeployOptions>,
    },
    Upload {
        archive_remote_path: &'a str,
        local_label: &'a str,
        source_type: &'a str,
        install_command: Option<&'a str>,
        build_command: Option<&'a str>,
        start_command: &'a str,
        env_mesh: Option<&'a str>,
        env_runtime: Option<&'a str>,
    },
    ServerPath {
        server_path: &'a str,
        install_command: Option<&'a str>,
        build_command: Option<&'a str>,
        start_command: &'a str,
        env_mesh: Option<&'a str>,
        env_runtime: Option<&'a str>,
    },
}

const PROJECT_ROOT_BLOCK: &str = r#"
APP_DIR="$WORK_DIR"
PROJECT_ROOT="${MESH_PROJECT_ROOT:-}"
if [ -z "$PROJECT_ROOT" ] && [ -f "$WORK_DIR/.mesh-project-root" ]; then
  PROJECT_ROOT="$(tr -d '\r\n' < "$WORK_DIR/.mesh-project-root" 2>/dev/null || true)"
fi
if [ -z "$PROJECT_ROOT" ]; then
  if [ ! -f "$WORK_DIR/go.mod" ] && [ ! -f "$WORK_DIR/package.json" ] && ! ls "$WORK_DIR"/*.go >/dev/null 2>&1; then
    NESTED=$(find "$WORK_DIR" -maxdepth 5 \( -name go.mod -o -name package.json \) \
      -not -path '*/node_modules/*' -not -path '*/vendor/*' \
      -not -path '*/.git/*' -not -path '*/target/*' 2>/dev/null | sort | head -1)
    if [ -n "$NESTED" ]; then
      PROJECT_ROOT="$(dirname "${NESTED#"$WORK_DIR"/}")"
      [ "$PROJECT_ROOT" = "." ] && PROJECT_ROOT=""
    fi
  fi
fi
PROJECT_ROOT="${PROJECT_ROOT#./}"
[ -z "$PROJECT_ROOT" ] && PROJECT_ROOT="."
if [ "$PROJECT_ROOT" != "." ]; then
  APP_DIR="$WORK_DIR/$PROJECT_ROOT"
fi
if [ ! -d "$APP_DIR" ]; then
  echo "MESH_STEP|Detect|fail|Project root not found: $PROJECT_ROOT"
  exit 25
fi
printf '%s' "$PROJECT_ROOT" > "$WORK_DIR/.mesh-project-root"
cd "$APP_DIR"
echo "MESH_STEP|Detect|ok|Project root: ${PROJECT_ROOT}"
"#;

const STACK_DETECT_BLOCK: &str = r#"
mesh_detect_go_pkg() {
  if ls *.go >/dev/null 2>&1 && grep -ql "^package main" *.go 2>/dev/null; then
    echo "."
    return 0
  fi
  if [ -f cmd/main.go ]; then
    echo "./cmd"
    return 0
  fi
  if ls cmd/*.go >/dev/null 2>&1 && grep -ql "^package main" cmd/*.go 2>/dev/null; then
    echo "./cmd"
    return 0
  fi
  CMD_MAINS=""
  for d in cmd/*/; do
    [ -f "${d}main.go" ] || continue
    CMD_MAINS="$CMD_MAINS ${d%/}"
  done
  CMD_MAINS="${CMD_MAINS# }"
  if [ -n "$CMD_MAINS" ]; then
    COUNT=$(echo "$CMD_MAINS" | wc -w | tr -d ' ')
    if [ "$COUNT" = "1" ]; then
      echo "./$CMD_MAINS"
      return 0
    fi
    echo "./cmd/..."
    return 0
  fi
  MAIN_GO=$(find . -name "*.go" -not -path "*/vendor/*" -not -name "*_test.go" 2>/dev/null \
            | xargs grep -l "^package main" 2>/dev/null | head -1 || true)
  if [ -n "$MAIN_GO" ]; then
    echo "./$(dirname "$MAIN_GO" | sed 's|^\./||')"
    return 0
  fi
  echo "./..."
}
mesh_go_binary_name() {
  local pkg="$1"
  local name
  name=$(basename "$pkg")
  case "$name" in .|...|cmd) name="app" ;; esac
  echo "$name"
}
mesh_pm_name() {
  if [ -f pnpm-lock.yaml ]; then echo pnpm
  elif [ -f yarn.lock ]; then echo yarn
  else echo npm; fi
}
mesh_pm_install() {
  case "$(mesh_pm_name)" in
    pnpm) echo "pnpm install --frozen-lockfile" ;;
    yarn) echo "yarn install --frozen-lockfile" ;;
    npm)
      if [ -f package-lock.json ]; then echo "npm ci"
      else echo "npm install"; fi ;;
  esac
}
mesh_pm_run() {
  local script="$1"
  case "$(mesh_pm_name)" in
    pnpm) echo "pnpm run $script" ;;
    yarn)
      if [ "$script" = "start" ]; then echo "yarn start"
      else echo "yarn $script"; fi ;;
    npm)
      if [ "$script" = "start" ]; then echo "npm start"
      else echo "npm run $script"; fi ;;
  esac
}
if [ -f go.mod ]; then
  GOBUILD_PKG="$(mesh_detect_go_pkg)"
  GO_BIN="out"
  GO_NAME="$(mesh_go_binary_name "$GOBUILD_PKG")"
  INSTALL_CMD="go mod download"
  RUN_INSTALL=1
  BUILD_CMD="go build -ldflags=\"-w -s\" -o $GO_BIN $GOBUILD_PKG"
  START_CMD="./$GO_BIN"
  echo "MESH_STEP|Detect|ok|Go — building $GO_NAME ($GOBUILD_PKG) → ./$GO_BIN"
elif [ -f package.json ]; then
  INSTALL_CMD="$(mesh_pm_install)"
  RUN_INSTALL=1
  PM="$(mesh_pm_name)"
  if grep -q '"next"' package.json 2>/dev/null || [ -f next.config.js ] || [ -f next.config.mjs ] || [ -f next.config.ts ]; then
    BUILD_CMD="$(mesh_pm_run build)"
    START_CMD="$(mesh_pm_run start)"
    echo "MESH_STEP|Detect|ok|Next.js — $PM install, build, start"
  elif grep -q '"vite"' package.json 2>/dev/null || [ -f vite.config.js ] || [ -f vite.config.ts ]; then
    BUILD_CMD="$(mesh_pm_run build)"
    case "$PM" in
      pnpm) START_CMD="pnpm run preview -- --host 0.0.0.0 --port ${PORT:-4173}" ;;
      yarn) START_CMD="yarn preview --host 0.0.0.0 --port ${PORT:-4173}" ;;
      *) START_CMD="npm run preview -- --host 0.0.0.0 --port ${PORT:-4173}" ;;
    esac
    echo "MESH_STEP|Detect|ok|Vite — $PM install, build, preview"
  elif grep -q '"build"' package.json 2>/dev/null; then
    BUILD_CMD="$(mesh_pm_run build)"
    START_CMD="$(mesh_pm_run start)"
    echo "MESH_STEP|Detect|ok|Node.js — $PM install, build, start"
  else
    BUILD_CMD=""
    RUN_BUILD=0
    START_CMD="$(mesh_pm_run start)"
    echo "MESH_STEP|Detect|ok|Node.js — $PM install and start"
  fi
elif [ -z "$BUILD_CMD" ] || [ -z "$START_CMD" ]; then
  if [ -f cmd/main.go ] || ls *.go >/dev/null 2>&1; then
    GOBUILD_PKG="$(mesh_detect_go_pkg)"
    GO_BIN="out"
    GO_NAME="$(mesh_go_binary_name "$GOBUILD_PKG")"
    INSTALL_CMD="go mod download"
    RUN_INSTALL=1
    BUILD_CMD="go build -ldflags=\"-w -s\" -o $GO_BIN $GOBUILD_PKG"
    START_CMD="./$GO_BIN"
    echo "MESH_STEP|Detect|ok|Go — building $GO_NAME ($GOBUILD_PKG) → ./$GO_BIN"
  else
    echo "MESH_STEP|Detect|fail|Unknown stack — open Advanced build settings and set install/build/start"
    exit 25
  fi
fi
"#;

const BUILD_RUN_BLOCK: &str = r#"
APP_DIR="${APP_DIR:-$WORK_DIR}"
cd "$APP_DIR" || { echo "MESH_STEP|Build|fail|Cannot enter app directory $APP_DIR"; exit 19; }
OLDDIR="${OLDDIR:-$DIR.old}"
# Write metadata to APP_DIR so nested monorepos keep commands beside the app.
if [ -n "$BUILD_CMD" ]; then printf '%s' "$BUILD_CMD" > "$APP_DIR/.mesh-build"; fi
if [ -n "$START_CMD" ]; then printf '%s' "$START_CMD" > "$APP_DIR/.mesh-start"; fi
if [ -n "$INSTALL_CMD" ]; then printf '%s' "$INSTALL_CMD" > "$APP_DIR/.mesh-install"; fi
if [ -f "$DIR/.env" ]; then
  if [ "$APP_DIR" != "$DIR" ]; then cp "$DIR/.env" "$APP_DIR/.env"; fi
  echo "MESH_STEP|Env|ok|Environment configured"
elif [ -f "$APP_DIR/.env" ]; then
  echo "MESH_STEP|Env|ok|Environment configured"
elif [ -f "$WORK_DIR/.env" ]; then
  cp "$WORK_DIR/.env" "$APP_DIR/.env"
  echo "MESH_STEP|Env|ok|Environment configured"
elif [ -f "$DIR/.mesh-env" ]; then
  if [ "$APP_DIR" != "$DIR" ]; then
    cp "$DIR/.mesh-env" "$APP_DIR/.env"
  elif [ ! -f "$DIR/.env" ]; then
    cp "$DIR/.mesh-env" "$DIR/.env"
  fi
  echo "MESH_STEP|Env|ok|Environment configured from template"
elif [ -f "$APP_DIR/.env.example" ]; then
  echo "MESH_STEP|Env|fail|Add environment variables in Deploy before deploying"
  exit 26
else
  echo "MESH_STEP|Env|ok|No environment file required"
fi
if [ "${RUN_INSTALL:-0}" = "1" ] && [ -n "$INSTALL_CMD" ]; then
  if ! eval "$INSTALL_CMD"; then
    echo "MESH_STEP|Install|fail|Install command failed"
    exit 19
  fi
  echo "MESH_STEP|Install|ok|Install finished"
else
  echo "MESH_STEP|Install|ok|Skipped (install disabled)"
fi
if [ "${RUN_BUILD:-1}" = "1" ] && [ -n "$BUILD_CMD" ]; then
  # Auto-create the output directory if the build command targets a subpath
  # (e.g. go build -o bin/server → mkdir -p bin)
  _OUTDIR=$(echo "$BUILD_CMD" | grep -oP '(?<=-o )\S+' | head -1 | xargs dirname 2>/dev/null || true)
  if [ -n "$_OUTDIR" ] && [ "$_OUTDIR" != "." ]; then mkdir -p "$_OUTDIR" 2>/dev/null || true; fi
  unset _OUTDIR
  if ! eval "$BUILD_CMD"; then
    echo "MESH_STEP|Build|fail|Build command failed"
    exit 20
  fi
  echo "MESH_STEP|Build|ok|Build finished"
else
  echo "MESH_STEP|Build|ok|Skipped (no build command)"
fi
if [ "${MESH_SWAP_DIRS:-0}" = "1" ] && [ "$WORK_DIR" != "$DIR" ] && [ -d "$WORK_DIR" ]; then
  rm -rf "$OLDDIR" 2>/dev/null || true
  if [ -d "$DIR" ]; then mv "$DIR" "$OLDDIR"; fi
  mv "$WORK_DIR" "$DIR"
  WORK_DIR="$DIR"
  if [ "$PROJECT_ROOT" != "." ]; then
    APP_DIR="$WORK_DIR/$PROJECT_ROOT"
  else
    APP_DIR="$WORK_DIR"
  fi
fi
pm2 delete "$PM2" >/dev/null 2>&1 || true
START_CMD="$(printf '%s' "$START_CMD" | tr -d '\r' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
if [ -z "$START_CMD" ]; then
  echo "MESH_STEP|PM2|fail|Start command is empty"
  exit 23
fi
mesh_start_pm2() {
  cd "$APP_DIR" || return 1
  case "$START_CMD" in
    ./*)
      BIN="${START_CMD#./}"
      chmod +x "$APP_DIR/$BIN" 2>/dev/null || true
      pm2 start "$APP_DIR/$BIN" --name "$PM2" --cwd "$APP_DIR" --interpreter none >/dev/null 2>&1
      ;;
    npm\ run\ *)
      pm2 start npm --name "$PM2" --cwd "$APP_DIR" -- run ${START_CMD#npm run } >/dev/null 2>&1
      ;;
    npm\ start)
      pm2 start npm --name "$PM2" --cwd "$APP_DIR" -- start >/dev/null 2>&1
      ;;
    node\ *)
      pm2 start ${START_CMD#node } --name "$PM2" --cwd "$APP_DIR" >/dev/null 2>&1
      ;;
    *)
      pm2 start bash --name "$PM2" -- -lc "cd \"$APP_DIR\" && exec $START_CMD" >/dev/null 2>&1
      ;;
  esac
}
if ! mesh_start_pm2; then
  if [ -d "$OLDDIR" ]; then
    pm2 delete "$PM2" >/dev/null 2>&1 || true
    rm -rf "$DIR"
    mv "$OLDDIR" "$DIR"
    WORK_DIR="$DIR"
    if [ "$PROJECT_ROOT" != "." ]; then
      APP_DIR="$WORK_DIR/$PROJECT_ROOT"
    else
      APP_DIR="$WORK_DIR"
    fi
    if mesh_start_pm2; then
      sleep 2
      PM2_STATUS="$(pm2 describe "$PM2" 2>/dev/null | sed -n 's/.*status[^│]*│ \([^│]*\).*/\1/p' | head -1 | tr -d ' ')"
      if [ "$PM2_STATUS" = "online" ]; then
        echo "MESH_STEP|Rollback|ok|Restored previous deployment after start failure"
        rm -rf "$OLDDIR"
        exit 24
      fi
    fi
  fi
  echo "MESH_STEP|PM2|fail|PM2 failed to start process"
  exit 23
fi
pm2 save >/dev/null 2>&1 || true
sleep 3
PM2_STATUS="$(pm2 describe "$PM2" 2>/dev/null | sed -n 's/.*status[^│]*│ \([^│]*\).*/\1/p' | head -1 | tr -d ' ')"
if [ "$PM2_STATUS" != "online" ]; then
  if [ -d "$OLDDIR" ]; then
    pm2 delete "$PM2" >/dev/null 2>&1 || true
    rm -rf "$DIR"
    mv "$OLDDIR" "$DIR"
    WORK_DIR="$DIR"
    if [ "$PROJECT_ROOT" != "." ]; then
      APP_DIR="$WORK_DIR/$PROJECT_ROOT"
    else
      APP_DIR="$WORK_DIR"
    fi
    if mesh_start_pm2; then
      sleep 2
      PM2_STATUS="$(pm2 describe "$PM2" 2>/dev/null | sed -n 's/.*status[^│]*│ \([^│]*\).*/\1/p' | head -1 | tr -d ' ')"
      if [ "$PM2_STATUS" = "online" ]; then
        echo "MESH_STEP|Rollback|ok|Restored previous deployment after crash"
        rm -rf "$OLDDIR"
        exit 24
      fi
    fi
  fi
  ERR_TAIL="$(tail -5 "$HOME/.pm2/logs/${PM2}-error.log" 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g')"
  if [ -z "$ERR_TAIL" ]; then
    ERR_TAIL="$(tail -5 "$HOME/.pm2/logs/${PM2}-out.log" 2>/dev/null | tr '\n' ' ' | sed 's/  */ /g')"
  fi
  echo "MESH_STEP|PM2|fail|${ERR_TAIL:-Process is $PM2_STATUS — check start command and .env}"
  exit 24
fi
if [ -d "$OLDDIR" ]; then rm -rf "$OLDDIR"; fi
echo "MESH_STEP|PM2|ok|Process started (status: online)"
"#;

fn b64_write(path_expr: &str, content: &str) -> String {
    let encoded = STANDARD.encode(content.as_bytes());
    format!("echo '{encoded}' | base64 -d > {path_expr}")
}

fn deploy_dir_for(slug: &str) -> String {
    format!("{DEPLOY_ROOT}/{slug}")
}

fn deploy_init_vars(
    install_command: Option<&str>,
    build_command: Option<&str>,
    start_command: &str,
    project_root: Option<&str>,
) -> String {
    let install = install_command.unwrap_or("");
    let build = build_command.unwrap_or("");
    let run_install = if install.is_empty() { "0" } else { "1" };
    let mut lines = vec![
        format!("RUN_INSTALL={run_install}"),
        "RUN_BUILD=1".to_string(),
        format!("BUILD_CMD={}", b64_inline(build)),
        format!("START_CMD={}", b64_inline(start_command)),
    ];
    if !install.is_empty() {
        lines.push(format!("INSTALL_CMD={}", b64_inline(install)));
    }
    if let Some(root) = project_root.map(str::trim).filter(|value| !value.is_empty() && *value != ".") {
        lines.push(format!("MESH_PROJECT_ROOT={}", b64_inline(root)));
    }
    lines.join("\n")
}

fn optional_b64_write(path_expr: &str, content: Option<&str>) -> String {
    content
        .filter(|value| !value.is_empty())
        .map(|value| b64_write(path_expr, value))
        .unwrap_or_default()
}

fn build_deploy_body(mode: DeployMode<'_>, slug: &str, pm2_name: &str, project_root: Option<&str>) -> String {
    let (clone_block, init_vars, work_dir_override) = match &mode {
        DeployMode::Fresh {
            repo_url,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        } => {
            let build = build_command.unwrap_or("");
            let env_block = build_env_blocks("$DIR", *env_mesh, *env_runtime);
            let clone_block = format!(
                r#"if [ -d "$DIR/.git" ]; then
  if ! git -C "$DIR" pull --ff-only; then
    echo "MESH_STEP|Clone|fail|git pull failed — check remote access and conflicts"
    exit 21
  fi
  echo "MESH_STEP|Clone|ok|Repository updated"
else
  if ! git clone "{repo_url}" "$DIR"; then
    echo "MESH_STEP|Clone|fail|git clone failed — verify URL and GitHub access on server"
    exit 21
  fi
  echo "MESH_STEP|Clone|ok|Repository cloned"
fi
printf 'github' > "$DIR/.mesh-source"
{b64_repo}
{b64_install}
{b64_build}
{b64_start}
{env_block}"#,
                repo_url = repo_url.replace('"', "\\\""),
                b64_repo = b64_write(r#""$DIR/.mesh-repo""#, repo_url),
                b64_install = optional_b64_write(r#""$DIR/.mesh-install""#, *install_command),
                b64_build = b64_write(r#""$DIR/.mesh-build""#, build),
                b64_start = b64_write(r#""$DIR/.mesh-start""#, start_command),
                env_block = env_block,
            );
            let init_vars = deploy_init_vars(*install_command, *build_command, start_command, project_root);
            (clone_block, init_vars, String::new())
        }
        DeployMode::Pull { options } => {
            let pull_block = r#"if [ ! -d "$DIR/.git" ]; then
  echo "MESH_STEP|Pull|fail|No git repo at $DIR — deploy first"
  exit 21
fi
git -C "$DIR" pull --ff-only
echo "MESH_STEP|Pull|ok|Repository updated"
BUILD_CMD=""
START_CMD=""
INSTALL_CMD=""
if [ -f "$DIR/.mesh-install" ]; then INSTALL_CMD="$(cat "$DIR/.mesh-install")"; fi
if [ -f "$DIR/.mesh-build" ]; then BUILD_CMD="$(cat "$DIR/.mesh-build")"; fi
if [ -f "$DIR/.mesh-start" ]; then START_CMD="$(cat "$DIR/.mesh-start")"; fi"#
                .to_string();
            let init_vars = match options {
                Some(opts) => {
                    let install = opts.install_command.as_deref().unwrap_or("");
                    let build = opts.build_command.as_deref().unwrap_or("");
                    let start = opts.start_command.as_deref().unwrap_or("");
                    let mut lines = vec![
                        format!(
                            "RUN_INSTALL={}",
                            if opts.run_install { "1" } else { "0" }
                        ),
                        format!("RUN_BUILD={}", if opts.run_build { "1" } else { "0" }),
                    ];
                    if !install.is_empty() {
                        lines.push(format!("INSTALL_CMD={}", b64_inline(install)));
                    }
                    if !build.is_empty() {
                        lines.push(format!("BUILD_CMD={}", b64_inline(build)));
                    }
                    if !start.is_empty() {
                        lines.push(format!("START_CMD={}", b64_inline(start)));
                    }
                    if let Some(root) = project_root.map(str::trim).filter(|value| !value.is_empty() && *value != ".") {
                        lines.push(format!("MESH_PROJECT_ROOT={}", b64_inline(root)));
                    }
                    lines.join("\n")
                }
                None => deploy_init_vars(None, None, "", project_root),
            };
            (pull_block, init_vars, String::new())
        }
        DeployMode::Upload {
            archive_remote_path,
            local_label,
            source_type,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        } => {
            let build = build_command.unwrap_or("");
            let env_block = build_env_blocks("$NEWDIR", *env_mesh, *env_runtime);
            let archive = shell_single_quote(archive_remote_path);
            let clone_block = format!(
                r#"ARCHIVE={archive}
NEWDIR="$DIR.new"
OLDDIR="$DIR.old"
MESH_SWAP_DIRS=1
rm -rf "$NEWDIR"
mkdir -p "$NEWDIR"
if [ ! -f "$ARCHIVE" ]; then
  echo "MESH_STEP|Upload|fail|Uploaded archive missing on server"
  exit 27
fi
tar -xzf "$ARCHIVE" -C "$NEWDIR"
rm -f "$ARCHIVE"
{b64_source}
{b64_local}
{b64_install}
{b64_build}
{b64_start}
{env_block}
echo "MESH_STEP|Upload|ok|Codebase synced to staging directory""#,
                archive = archive,
                b64_source = b64_write(r#""$NEWDIR/.mesh-source""#, source_type),
                b64_local = b64_write(r#""$NEWDIR/.mesh-local-path""#, local_label),
                b64_install = optional_b64_write(r#""$NEWDIR/.mesh-install""#, *install_command),
                b64_build = b64_write(r#""$NEWDIR/.mesh-build""#, build),
                b64_start = b64_write(r#""$NEWDIR/.mesh-start""#, start_command),
                env_block = env_block,
            );
            let init_vars = deploy_init_vars(*install_command, *build_command, start_command, project_root);
            (
                clone_block,
                init_vars,
                "WORK_DIR=\"$DIR.new\"".to_string(),
            )
        }
        DeployMode::ServerPath {
            server_path,
            install_command,
            build_command,
            start_command,
            env_mesh,
            env_runtime,
        } => {
            let build = build_command.unwrap_or("");
            let env_block = build_env_blocks("$DIR", *env_mesh, *env_runtime);
            let path = shell_single_quote(server_path);
            let clone_block = format!(
                r#"SERVER_PATH={path}
if [ ! -d "$SERVER_PATH" ]; then
  echo "MESH_STEP|Path|fail|Server folder not found: $SERVER_PATH"
  exit 28
fi
mkdir -p "$DIR"
{b64_source}
{b64_server}
{b64_install}
{b64_build}
{b64_start}
{env_block}
echo "MESH_STEP|Path|ok|Using server folder $SERVER_PATH""#,
                path = path,
                b64_source = b64_write(r#""$DIR/.mesh-source""#, "server"),
                b64_server = b64_write(r#""$DIR/.mesh-server-path""#, server_path),
                b64_install = optional_b64_write(r#""$DIR/.mesh-install""#, *install_command),
                b64_build = b64_write(r#""$DIR/.mesh-build""#, build),
                b64_start = b64_write(r#""$DIR/.mesh-start""#, start_command),
                env_block = env_block,
            );
            let init_vars = deploy_init_vars(*install_command, *build_command, start_command, project_root);
            (
                clone_block,
                init_vars,
                format!(r#"WORK_DIR={path}"#, path = shell_single_quote(server_path)),
            )
        }
    };

    format!(
        r#"set -e
{PATH_EXPORT}
ROOT={DEPLOY_ROOT}
SLUG={slug}
PM2={pm2}
DIR="$ROOT/$SLUG"
WORK_DIR="$DIR"
mkdir -p "$ROOT"
echo "MESH_STEP|Prepare|ok|Deploy directory $DIR"
{clone_block}
{work_dir_override}
{PROJECT_ROOT_BLOCK}
{init_vars}
{STACK_DETECT_BLOCK}
{BUILD_RUN_BLOCK}
mesh_detect_port() {{
  local queue="$1"
  local seen=""
  while [ -n "$queue" ]; do
    local pid="${{queue%% *}}"
    [ -z "$pid" ] && break
    queue="${{queue#"$pid"}}"
    queue="${{queue# }}"
    case " $seen " in *" $pid "*) continue ;; esac
    seen="$seen $pid"
    line=$(ss -tlnp 2>/dev/null | grep -F "pid=$pid," | head -1)
    if [ -z "$line" ]; then
      line=$(ss -tlnp 2>/dev/null | grep -F "pid=$pid)" | head -1)
    fi
    if [ -n "$line" ]; then
      local_addr=$(echo "$line" | awk '{{print $4}}')
      port=${{local_addr##*:}}
      if [ -n "$port" ]; then echo "$port"; return 0; fi
    fi
    for child in $(pgrep -P "$pid" 2>/dev/null); do queue="$queue $child"; done
  done
  return 1
}}
PORT=""
if [ -f "$WORK_DIR/.env" ]; then
  PORT=$(grep -E '^PORT=' "$WORK_DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -cd '0-9')
elif [ -f "$DIR/.env" ]; then
  PORT=$(grep -E '^PORT=' "$DIR/.env" 2>/dev/null | tail -1 | cut -d= -f2- | tr -cd '0-9')
fi
if [ -z "$PORT" ] && [ -f "$WORK_DIR/package.json" ] && grep -q '"next"' "$WORK_DIR/package.json" 2>/dev/null; then
  PORT=3000
fi
for attempt in 1 2 3 4 5 6; do
  PID=$(pm2 pid "$PM2" 2>/dev/null | head -1)
  if [ -n "$PID" ] && [ "$PID" != "0" ]; then
    detected=$(mesh_detect_port "$PID" || true)
    if [ -n "$detected" ]; then PORT="$detected"; break; fi
  fi
  [ -n "$PORT" ] && break
  sleep 2
done
if [ -n "$PORT" ]; then
  echo "$PORT" > "$DIR/.mesh-port"
fi
echo "MESH_PORT|$PORT"
echo "MESH_STEP|Done|ok|Deploy complete"
"#,
        PATH_EXPORT = PATH_EXPORT,
        DEPLOY_ROOT = DEPLOY_ROOT,
        slug = slug,
        pm2 = pm2_name,
        clone_block = clone_block,
        work_dir_override = work_dir_override,
        init_vars = init_vars,
        PROJECT_ROOT_BLOCK = PROJECT_ROOT_BLOCK,
        STACK_DETECT_BLOCK = STACK_DETECT_BLOCK,
        BUILD_RUN_BLOCK = BUILD_RUN_BLOCK,
    )
}

fn b64_inline(content: &str) -> String {
    if content.is_empty() {
        return "\"\"".into();
    }
    format!(
        "\"$(echo '{}' | base64 -d)\"",
        STANDARD.encode(content.as_bytes())
    )
}

async fn exec_deploy_script(
    connection: &SshConnection,
    body: &str,
    on_log: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
) -> Result<(String, bool), DeployError> {
    let script = wrap_bash(body);
    match connection
        .exec_with_timeout_stream(&script, DEPLOY_TIMEOUT, on_log)
        .await
    {
        Ok(payload) => Ok((payload, false)),
        Err(SshError::Command(message)) => Ok((extract_command_output(&message), true)),
        Err(error) => Err(DeployError::Failed(error.to_string())),
    }
}

fn extract_command_output(message: &str) -> String {
    message
        .split_once(": ")
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_else(|| message.to_string())
}

fn finish_deploy_result(
    slug: String,
    repo_url: String,
    deploy_dir: String,
    pm2_name: String,
    server_host: &str,
    payload: String,
    failed: bool,
) -> Result<DeployResult, DeployError> {
    let mut steps = parse_steps(&payload);
    let mut success = deploy_pipeline_succeeded(&steps);
    if failed && success {
        success = false;
        steps.push(DeployStep {
            label: "SSH".into(),
            success: false,
            detail: "Deploy script exited with an error or timed out — verify server state before redeploying".into(),
        });
    }
    if !success {
        append_inferred_failure_step(&mut steps, &payload);
        success = deploy_pipeline_succeeded(&steps);
    }
    if success {
        steps.retain(|step| step.success);
    }
    let port = parse_port(&payload);
    let local_url = port.map(|p| format!("http://{server_host}:{p}"));
    let message = if success {
        local_url
            .as_ref()
            .map(|url| format!("App running at {url}"))
            .unwrap_or_else(|| "Deploy finished — check PM2 logs if port is not detected yet.".into())
    } else if steps.iter().any(|step| !step.success) {
        steps
            .iter()
            .find(|step| !step.success)
            .map(|step| format!("Deploy failed at {} — {}", step.label, step.detail))
            .unwrap_or_else(|| "Deploy failed — review steps below.".into())
    } else {
        "Deploy failed — review steps below.".into()
    };

    Ok(DeployResult {
        app_name: slug,
        repo_url,
        deploy_dir: deploy_dir.replace("$HOME", "~"),
        pm2_name,
        success,
        steps,
        port,
        local_url,
        server_host: server_host.to_string(),
        message,
        log_output: format_deploy_log(&payload),
    })
}

fn append_inferred_failure_step(steps: &mut Vec<DeployStep>, payload: &str) {
    if steps.iter().any(|step| !step.success) {
        return;
    }
    if steps.iter().any(|step| step.label == "PM2" && step.success) {
        return;
    }

    let detail = payload
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .find(|line| {
            line.contains(": line ")
                || line.contains("No such file or directory")
                || line.contains("command not found")
                || (line.starts_with("fatal:")
                    || line.starts_with("error:")
                    || line.starts_with("Error:"))
        })
        .map(|line| line.to_string());

    if let Some(detail) = detail {
        steps.push(DeployStep {
            label: "Script".into(),
            success: false,
            detail,
        });
    }
}

fn is_pm2_table_noise(line: &str) -> bool {
    let trimmed = line.trim();
    trimmed.starts_with('┌')
        || trimmed.starts_with('├')
        || trimmed.starts_with('└')
        || trimmed.starts_with('│')
        || trimmed.starts_with("[PM2]")
}

fn format_deploy_log(payload: &str) -> String {
    payload
        .lines()
        .filter(|line| {
            let trimmed = line.trim();
            !trimmed.is_empty()
                && !trimmed.starts_with("MESH_STEP|")
                && !trimmed.starts_with("MESH_PORT|")
                && !is_pm2_table_noise(trimmed)
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn parse_steps(payload: &str) -> Vec<DeployStep> {
    payload
        .lines()
        .filter_map(|line| {
            let rest = line.strip_prefix("MESH_STEP|")?;
            let parts: Vec<&str> = rest.splitn(3, '|').collect();
            if parts.len() < 2 {
                return None;
            }
            let status = parts[1];
            if status == "start" {
                return None;
            }
            Some(DeployStep {
                label: parts[0].to_string(),
                success: status == "ok",
                detail: parts.get(2).unwrap_or(&"").to_string(),
            })
        })
        .collect()
}

fn deploy_pipeline_succeeded(steps: &[DeployStep]) -> bool {
    if steps.is_empty() || steps.iter().any(|step| !step.success) {
        return false;
    }
    steps.iter().any(|step| {
        (step.label == "Done" || step.label == "PM2") && step.success
    })
}

fn deploy_succeeded(steps: &[DeployStep]) -> bool {
    deploy_pipeline_succeeded(steps)
        && steps.iter().any(|step| step.label == "Done" && step.success)
}

fn parse_port(payload: &str) -> Option<u16> {
    payload
        .lines()
        .find_map(|line| line.strip_prefix("MESH_PORT|"))
        .and_then(|value| value.trim().parse().ok())
        .filter(|port| *port > 0)
}

fn validate_repo_url(url: &str) -> Result<String, DeployError> {
    let url = url.trim();
    if !url.starts_with("https://github.com/")
        && !url.starts_with("git@github.com:")
        && !url.starts_with("http://github.com/")
    {
        return Err(DeployError::InvalidRepo(
            "use a GitHub HTTPS or git@ URL".into(),
        ));
    }
    if url.contains(' ') {
        return Err(DeployError::InvalidRepo("URL cannot contain spaces".into()));
    }
    Ok(url.to_string())
}

fn validate_app_name(name: &str) -> Result<String, DeployError> {
    let name = name.trim().to_ascii_lowercase();
    if name.is_empty() || name.len() > 48 {
        return Err(DeployError::InvalidName(
            "name must be 1–48 characters".into(),
        ));
    }
    if !name
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    {
        return Err(DeployError::InvalidName(
            "use letters, numbers, and hyphens only".into(),
        ));
    }
    Ok(name)
}

fn slug_from_repo(url: &str) -> String {
    let trimmed = url.trim_end_matches('/').trim_end_matches(".git");
    let segment = trimmed.rsplit('/').next().unwrap_or("app");
    validate_app_name(segment).unwrap_or_else(|_| "app".into())
}

fn slug_from_label(label: &str) -> String {
    let segment = std::path::Path::new(label.trim())
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or(label.trim());
    validate_app_name(segment).unwrap_or_else(|_| "app".into())
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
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
    fn slug_from_github_url() {
        assert_eq!(
            slug_from_repo("https://github.com/acme/my-app.git"),
            "my-app"
        );
    }

    #[test]
    fn parses_deploy_steps() {
        let payload = "MESH_STEP|Clone|ok|Cloned\nMESH_STEP|Build|fail|npm error";
        let steps = parse_steps(payload);
        assert_eq!(steps.len(), 2);
        assert!(steps[0].success);
        assert!(!steps[1].success);
    }

    #[test]
    fn ignores_in_progress_start_steps() {
        let payload = "MESH_STEP|Prepare|start|Working\nMESH_STEP|Prepare|ok|Ready\nMESH_STEP|Clone|ok|Updated\nMESH_STEP|Done|ok|Complete";
        let steps = parse_steps(payload);
        assert_eq!(steps.len(), 3);
        assert!(deploy_succeeded(&steps));
    }

    #[test]
    fn deploy_body_clones_before_metadata_writes() {
        let body = build_deploy_body(
            DeployMode::Fresh {
                repo_url: "https://github.com/acme/my-app.git",
                install_command: Some("npm ci"),
                build_command: Some("npm run build"),
                start_command: "npm start",
                env_mesh: None,
                env_runtime: None,
            },
            "my-app",
            "mesh-my-app",
            None,
        );
        let clone_pos = body.find("git clone").expect("git clone");
        let source_pos = body.find(".mesh-source").expect(".mesh-source");
        assert!(
            clone_pos < source_pos,
            "repository must be cloned before metadata files are written"
        );
    }

    #[test]
    fn pm2_online_counts_as_success_without_done_step() {
        let steps = vec![
            DeployStep {
                label: "Prepare".into(),
                success: true,
                detail: String::new(),
            },
            DeployStep {
                label: "PM2".into(),
                success: true,
                detail: "Process started (status: online)".into(),
            },
        ];
        assert!(deploy_pipeline_succeeded(&steps));
        assert!(!deploy_succeeded(&steps));
    }

    #[test]
    fn finish_result_succeeds_when_pm2_online_without_done() {
        let payload = "MESH_STEP|Prepare|ok|Ready\nMESH_STEP|Clone|ok|Cloned\nMESH_STEP|Build|ok|Built\nMESH_STEP|PM2|ok|Process started (status: online)\nMESH_PORT|\n└────┴────┘";
        let result = finish_deploy_result(
            "quality".into(),
            "https://github.com/org/repo.git".into(),
            "~/mesh-deployments/quality".into(),
            "mesh-quality".into(),
            "1.2.3.4",
            payload.to_string(),
            false,
        )
        .expect("result");
        assert!(result.success, "PM2 online must count as deploy success");
        assert!(
            !result.steps.iter().any(|step| step.label == "Script"),
            "must not invent Script failure steps"
        );
    }

    #[test]
    fn finish_result_fails_when_ssh_failed_even_if_pm2_online_in_output() {
        let payload = "MESH_STEP|Prepare|ok|Ready\nMESH_STEP|PM2|ok|Process started (status: online)";
        let result = finish_deploy_result(
            "quality".into(),
            String::new(),
            "~/mesh-deployments/quality".into(),
            "mesh-quality".into(),
            "1.2.3.4",
            payload.to_string(),
            true,
        )
        .expect("result");
        assert!(!result.success);
        assert!(result.steps.iter().any(|step| step.label == "SSH"));
    }

    #[test]
    fn format_deploy_log_strips_pm2_table() {
        let log = format_deploy_log("MESH_STEP|PM2|ok|online\n│ id │ name │\n└────┴────┘\nBuild ok");
        assert!(!log.contains('│'));
        assert!(!log.contains('└'));
        assert!(log.contains("Build ok"));
    }

    #[test]
    fn deploy_body_includes_build_and_pm2_steps() {
        let body = build_deploy_body(
            DeployMode::Fresh {
                repo_url: "https://github.com/es-dev-s/Travio-server.git",
                install_command: None,
                build_command: Some("go build -o travio ."),
                start_command: "./travio",
                env_mesh: Some("DATABASE_URL=postgres://x\nJWT_SECRET=secret"),
                env_runtime: Some("DATABASE_URL=postgres://x\nJWT_SECRET=secret"),
            },
            "travio",
            "mesh-travio",
            None,
        );
        assert!(body.contains("MESH_STEP|Build|ok|Build finished"));
        assert!(body.contains("MESH_STEP|PM2|ok|Process started"));
        assert!(body.contains("base64 -d"));
        assert!(!body.contains("echo 'go build"));
    }
}
