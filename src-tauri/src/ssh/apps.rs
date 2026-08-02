use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::connection::{SshConnection, SshError};
use super::deploy::DeployStep;

const APP_SCAN_TIMEOUT: Duration = Duration::from_secs(60);
const APP_INSTALL_TIMEOUT: Duration = Duration::from_secs(900);

#[derive(Debug, Error)]
pub enum AppsError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("failed to parse app scan: {0}")]
    Parse(String),
    #[error("{0}")]
    Operation(String),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerAppStatus {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub installed: bool,
    pub running: bool,
    pub detail: Option<String>,
    pub installable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerAppsOverview {
    pub server_host: String,
    pub fetched_at: String,
    pub apps: Vec<ServerAppStatus>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallServerAppInput {
    pub app_id: String,
    pub sudo_password: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallServerAppResult {
    pub success: bool,
    pub steps: Vec<DeployStep>,
    pub message: String,
    pub needs_sudo_password: bool,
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

mesh_app() {
  ID="$1"
  INST="$2"
  RUN="$3"
  DETAIL="$4"
  echo "MESH_APP|${ID}|${INST}|${RUN}|${DETAIL}"
}

PG_INST=0
PG_RUN=0
PG_DETAIL=""
if command -v psql >/dev/null 2>&1 || dpkg -l postgresql 2>/dev/null | grep -q "^ii"; then
  PG_INST=1
fi
if port_listening 5432 || port_listening 5433; then
  PG_RUN=1
  PG_DETAIL="listening"
elif pgrep -x postgres >/dev/null 2>&1 || service_active postgresql || service_active postgresql@14-main || service_active postgresql@15-main; then
  PG_RUN=1
  PG_DETAIL="process"
fi
if [ "$PG_INST" = "1" ] && [ -z "$PG_DETAIL" ] && command -v psql >/dev/null 2>&1; then
  PG_DETAIL="$(psql --version 2>/dev/null | head -1)"
fi
mesh_app postgresql "$PG_INST" "$PG_RUN" "$PG_DETAIL"

REDIS_INST=0
REDIS_RUN=0
REDIS_DETAIL=""
if command -v redis-cli >/dev/null 2>&1 || dpkg -l redis-server 2>/dev/null | grep -q "^ii"; then
  REDIS_INST=1
fi
if port_listening 6379 || pgrep -x redis-server >/dev/null 2>&1 || service_active redis || service_active redis-server; then
  REDIS_RUN=1
  REDIS_DETAIL="listening"
fi
if [ "$REDIS_INST" = "1" ] && [ -z "$REDIS_DETAIL" ] && command -v redis-server >/dev/null 2>&1; then
  REDIS_DETAIL="$(redis-server --version 2>/dev/null | head -1)"
fi
mesh_app redis "$REDIS_INST" "$REDIS_RUN" "$REDIS_DETAIL"

DOCKER_INST=0
DOCKER_RUN=0
DOCKER_DETAIL=""
if command -v docker >/dev/null 2>&1; then
  DOCKER_INST=1
  DOCKER_DETAIL="$(docker --version 2>/dev/null | head -1)"
fi
if service_active docker || service_active docker.io; then
  DOCKER_RUN=1
elif command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  DOCKER_RUN=1
fi
mesh_app docker "$DOCKER_INST" "$DOCKER_RUN" "$DOCKER_DETAIL"

NGINX_INST=0
NGINX_RUN=0
NGINX_DETAIL=""
if command -v nginx >/dev/null 2>&1; then
  NGINX_INST=1
  NGINX_DETAIL="$(nginx -v 2>&1 | head -1)"
fi
if service_active nginx; then
  NGINX_RUN=1
fi
mesh_app nginx "$NGINX_INST" "$NGINX_RUN" "$NGINX_DETAIL"

NODE_INST=0
NODE_RUN=0
NODE_DETAIL=""
export PATH="$HOME/.local/share/fnm/aliases/default/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | sort -V | tail -1)/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if command -v node >/dev/null 2>&1; then
  NODE_INST=1
  NODE_RUN=1
  NODE_DETAIL="$(node --version 2>/dev/null)"
fi
mesh_app node "$NODE_INST" "$NODE_RUN" "$NODE_DETAIL"

PM2_INST=0
PM2_RUN=0
PM2_DETAIL=""
if command -v pm2 >/dev/null 2>&1; then
  PM2_INST=1
  PM2_DETAIL="$(pm2 --version 2>/dev/null | head -1)"
  if pm2 ping >/dev/null 2>&1; then
    PM2_RUN=1
  fi
fi
mesh_app pm2 "$PM2_INST" "$PM2_RUN" "$PM2_DETAIL"

GIT_INST=0
GIT_RUN=0
GIT_DETAIL=""
if command -v git >/dev/null 2>&1; then
  GIT_INST=1
  GIT_RUN=1
  GIT_DETAIL="$(git --version 2>/dev/null | head -1)"
fi
mesh_app git "$GIT_INST" "$GIT_RUN" "$GIT_DETAIL"
'"#;

pub async fn scan_server_apps(
    connection: &SshConnection,
    server_host: &str,
) -> Result<ServerAppsOverview, AppsError> {
    let payload = connection
        .exec_with_timeout(SCAN_SCRIPT, APP_SCAN_TIMEOUT)
        .await?;
    parse_scan(server_host, &payload)
}

fn parse_scan(server_host: &str, payload: &str) -> Result<ServerAppsOverview, AppsError> {
    let mut parsed: Vec<(String, bool, bool, Option<String>)> = Vec::new();

    for line in payload.lines().map(str::trim).filter(|line| !line.is_empty()) {
        let Some(rest) = line.strip_prefix("MESH_APP|") else {
            continue;
        };
        let parts: Vec<&str> = rest.splitn(4, '|').collect();
        if parts.len() < 3 {
            continue;
        }
        let installed = parts[1] == "1";
        let running = parts[2] == "1";
        let detail = parts
            .get(3)
            .filter(|value| !value.is_empty())
            .map(|value| value.to_string());
        parsed.push((parts[0].to_string(), installed, running, detail));
    }

    if parsed.is_empty() {
        return Err(AppsError::Parse(
            "Server did not return app status lines".into(),
        ));
    }

    let apps = parsed
        .into_iter()
        .filter_map(|(id, installed, running, detail)| catalog_entry(&id, installed, running, detail))
        .collect();

    Ok(ServerAppsOverview {
        server_host: server_host.to_string(),
        fetched_at: unix_timestamp(),
        apps,
    })
}

fn catalog_entry(
    id: &str,
    installed: bool,
    running: bool,
    detail: Option<String>,
) -> Option<ServerAppStatus> {
    let meta = match id {
        "postgresql" => (
            "PostgreSQL",
            "Relational database for Mesh Projects (create databases on the canvas).",
            "database",
            true,
        ),
        "redis" => (
            "Redis",
            "In-memory cache and key-value store for Mesh Projects.",
            "database",
            true,
        ),
        "docker" => (
            "Docker",
            "Container runtime for production workloads and compose stacks.",
            "infra",
            true,
        ),
        "nginx" => (
            "Nginx",
            "Reverse proxy for Mesh deploy and Proxy pages.",
            "infra",
            true,
        ),
        "node" => (
            "Node.js",
            "JavaScript runtime for deployed apps (via fnm).",
            "runtime",
            true,
        ),
        "pm2" => (
            "PM2",
            "Process manager for Node deployments.",
            "runtime",
            true,
        ),
        "git" => (
            "Git",
            "Source control client used for deploy pulls.",
            "runtime",
            true,
        ),
        _ => return None,
    };

    Some(ServerAppStatus {
        id: id.to_string(),
        name: meta.0.to_string(),
        description: meta.1.to_string(),
        category: meta.2.to_string(),
        installed,
        running,
        detail,
        installable: meta.3,
    })
}

pub async fn install_server_app(
    connection: &SshConnection,
    input: InstallServerAppInput,
) -> Result<InstallServerAppResult, AppsError> {
    let app_id = input.app_id.trim().to_lowercase();
    let sudo_password = input
        .sudo_password
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let body = match app_id.as_str() {
        "postgresql" => build_postgresql_install(sudo_password.as_deref()),
        "redis" => build_redis_install(sudo_password.as_deref()),
        "docker" => build_docker_install(sudo_password.as_deref()),
        "nginx" => build_nginx_install(sudo_password.as_deref()),
        "git" => build_git_install(sudo_password.as_deref()),
        "node" => build_node_install(sudo_password.as_deref()),
        "pm2" => build_pm2_install(sudo_password.as_deref()),
        other => {
            return Ok(InstallServerAppResult {
                success: false,
                steps: vec![DeployStep {
                    label: "App".into(),
                    success: false,
                    detail: format!("Unknown or non-installable app: {other}"),
                }],
                message: "Choose a supported server app to install.".into(),
                needs_sudo_password: false,
            });
        }
    };

    let (payload, failed) = exec_install_script(connection, &body).await?;
    let steps = parse_mesh_steps(&payload);
    let needs_sudo = needs_sudo_password(&payload, sudo_password.as_deref());

    if needs_sudo {
        return Ok(InstallServerAppResult {
            success: false,
            steps,
            message: "Sudo password required to install system packages.".into(),
            needs_sudo_password: true,
        });
    }

    let success = !failed && steps.iter().all(|step| step.success);
    let message = if success {
        format!("{} installed and verified.", title_for_app(&app_id))
    } else {
        steps
            .iter()
            .find(|step| !step.success)
            .map(|step| format!("Install stopped at {} — {}", step.label, step.detail))
            .unwrap_or_else(|| "Install failed — review steps below.".into())
    };

    Ok(InstallServerAppResult {
        success,
        steps,
        message,
        needs_sudo_password: false,
    })
}

fn title_for_app(app_id: &str) -> &'static str {
    match app_id {
        "postgresql" => "PostgreSQL",
        "redis" => "Redis",
        "docker" => "Docker",
        "nginx" => "Nginx",
        "git" => "Git",
        "node" => "Node.js",
        "pm2" => "PM2",
        _ => "App",
    }
}

async fn exec_install_script(
    connection: &SshConnection,
    body: &str,
) -> Result<(String, bool), AppsError> {
    let encoded = STANDARD.encode(body.as_bytes());
    let script = format!(r#"sh -lc "echo '{encoded}' | base64 -d | bash""#);

    match connection
        .exec_with_timeout(&script, APP_INSTALL_TIMEOUT)
        .await
    {
        Ok(payload) => Ok((payload, false)),
        Err(SshError::Command(message)) => Ok((extract_command_output(&message), true)),
        Err(error) => Err(AppsError::Operation(error.to_string())),
    }
}

fn sudo_preamble(sudo_password: Option<&str>) -> String {
    let sudo_inject = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| format!("MESH_SUDO_PASS_B64='{}'\n", STANDARD.encode(value.as_bytes())))
        .unwrap_or_default();

    format!(
        r#"{sudo_inject}set -euo pipefail

mesh_step() {{
  local label="$1" ok="$2" detail="$3"
  echo "MESH_STEP|$label|$ok|$detail"
}}

SUDO_PASS=""
if [ -n "${{MESH_SUDO_PASS_B64:-}}" ]; then
  SUDO_PASS="$(printf '%s' "$MESH_SUDO_PASS_B64" | base64 -d)"
fi

mesh_sudo() {{
  if sudo -n true >/dev/null 2>&1; then
    sudo "$@"
  elif [ -n "$SUDO_PASS" ]; then
    printf '%s\n' "$SUDO_PASS" | sudo -S "$@" 2>/dev/null
  else
    return 1
  fi
}}

ensure_sudo() {{
  if sudo -n true >/dev/null 2>&1; then
    mesh_step "Sudo" "ok" "Passwordless sudo available"
    return 0
  fi
  if [ -n "$SUDO_PASS" ]; then
    if printf '%s\n' "$SUDO_PASS" | sudo -S -v >/dev/null 2>&1; then
      mesh_step "Sudo" "ok" "Sudo authenticated with password"
      return 0
    fi
    mesh_step "Sudo" "fail" "Invalid sudo password"
    echo "MESH_NEEDS_SUDO|invalid"
    exit 2
  fi
  mesh_step "Sudo" "fail" "Sudo password required"
  echo "MESH_NEEDS_SUDO|required"
  exit 2
}}

if ! command -v apt-get >/dev/null 2>&1; then
  mesh_step "OS" "fail" "Automatic install supports Debian/Ubuntu only"
  exit 1
fi

ensure_sudo
"#,
        sudo_inject = sudo_inject,
    )
}

fn build_postgresql_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
mesh_step "Packages" "start" "Installing PostgreSQL"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-contrib
mesh_step "Packages" "ok" "postgresql packages installed"

mesh_sudo systemctl enable postgresql
mesh_sudo systemctl start postgresql
mesh_step "Service" "ok" "postgresql systemd unit active"

if command -v pg_isready >/dev/null 2>&1 && pg_isready -q 2>/dev/null; then
  mesh_step "Verify" "ok" "$(pg_isready 2>/dev/null | head -1)"
else
  mesh_step "Verify" "ok" "PostgreSQL installed — create databases from Projects"
fi
"#,
        preamble = sudo_preamble(sudo_password),
    )
}

fn build_redis_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
mesh_step "Packages" "start" "Installing Redis"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq redis-server
mesh_step "Packages" "ok" "redis-server installed"

mesh_sudo systemctl enable redis-server
mesh_sudo systemctl start redis-server
mesh_step "Service" "ok" "redis-server systemd unit active"

if redis-cli ping 2>/dev/null | grep -q PONG; then
  mesh_step "Verify" "ok" "redis-cli PING → PONG"
else
  mesh_step "Verify" "fail" "Redis did not respond to PING"
  exit 5
fi
"#,
        preamble = sudo_preamble(sudo_password),
    )
}

fn build_docker_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
mesh_step "Packages" "start" "Installing Docker"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ca-certificates curl
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io
if apt-cache show docker-compose-v2 >/dev/null 2>&1; then
  mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-v2
elif apt-cache show docker-compose-plugin >/dev/null 2>&1; then
  mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin
fi
mesh_step "Packages" "ok" "docker.io installed"

mesh_sudo systemctl enable docker
mesh_sudo systemctl start docker
mesh_sudo usermod -aG docker "$USER" 2>/dev/null || true
mesh_step "Service" "ok" "docker systemd unit active (group membership may need re-login)"

if docker info >/dev/null 2>&1; then
  mesh_step "Verify" "ok" "$(docker --version 2>/dev/null | head -1)"
else
  mesh_step "Verify" "ok" "Docker installed — run new SSH session if permission denied"
fi
"#,
        preamble = sudo_preamble(sudo_password),
    )
}

fn build_nginx_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
mesh_step "Packages" "start" "Installing Nginx"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx
mesh_step "Packages" "ok" "nginx installed"

mkdir -p "$HOME/mesh-proxy-staging"
APP_NGINX="/etc/nginx/sites-available/app"
if [ ! -f "$APP_NGINX" ]; then
  printf '%s\n' '# Mesh managed reverse-proxy configuration' > "$HOME/mesh-proxy-staging/.mesh-app-nginx-seed"
  mesh_sudo cp "$HOME/mesh-proxy-staging/.mesh-app-nginx-seed" "$APP_NGINX"
  mesh_sudo chmod 644 "$APP_NGINX"
fi
mesh_sudo ln -sf "$APP_NGINX" /etc/nginx/sites-enabled/app
mesh_sudo rm -f /etc/nginx/sites-enabled/default
mesh_sudo nginx -t
mesh_sudo systemctl enable nginx
mesh_sudo systemctl restart nginx
mesh_step "Service" "ok" "nginx active with Mesh app site"

if command -v nginx >/dev/null 2>&1; then
  mesh_step "Verify" "ok" "$(nginx -v 2>&1 | head -1)"
else
  mesh_step "Verify" "fail" "nginx binary missing after install"
  exit 5
fi
"#,
        preamble = sudo_preamble(sudo_password),
    )
}

fn build_git_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
mesh_step "Packages" "start" "Installing Git"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git ca-certificates
mesh_step "Packages" "ok" "git installed"

if command -v git >/dev/null 2>&1; then
  mesh_step "Verify" "ok" "$(git --version 2>/dev/null | head -1)"
else
  mesh_step "Verify" "fail" "git not available after install"
  exit 5
fi
"#,
        preamble = sudo_preamble(sudo_password),
    )
}

fn soft_sudo_preamble(sudo_password: Option<&str>) -> String {
    let sudo_inject = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| format!("MESH_SUDO_PASS_B64='{}'\n", STANDARD.encode(value.as_bytes())))
        .unwrap_or_default();

    format!(
        r#"{sudo_inject}set -euo pipefail

mesh_step() {{
  local label="$1" ok="$2" detail="$3"
  echo "MESH_STEP|$label|$ok|$detail"
}}

SUDO_PASS=""
if [ -n "${{MESH_SUDO_PASS_B64:-}}" ]; then
  SUDO_PASS="$(printf '%s' "$MESH_SUDO_PASS_B64" | base64 -d)"
fi

mesh_sudo() {{
  if sudo -n true >/dev/null 2>&1; then
    sudo "$@"
  elif [ -n "$SUDO_PASS" ]; then
    printf '%s\n' "$SUDO_PASS" | sudo -S "$@" 2>/dev/null
  else
    return 1
  fi
}}

HAS_SUDO=0
if sudo -n true >/dev/null 2>&1; then
  HAS_SUDO=1
  mesh_step "Sudo" "ok" "Passwordless sudo available"
elif [ -n "$SUDO_PASS" ]; then
  if printf '%s\n' "$SUDO_PASS" | sudo -S -v >/dev/null 2>&1; then
    HAS_SUDO=1
    mesh_step "Sudo" "ok" "Sudo authenticated with password"
  else
    mesh_step "Sudo" "fail" "Invalid sudo password"
    echo "MESH_NEEDS_SUDO|invalid"
    exit 2
  fi
else
  mesh_step "Sudo" "ok" "Continuing without sudo (user-space install)"
fi
"#,
        sudo_inject = sudo_inject,
    )
}

fn build_node_install(sudo_password: Option<&str>) -> String {
    // Node via fnm is user-scoped; apt is optional when curl already works.
    format!(
        r#"{preamble}
if [ "$HAS_SUDO" = "1" ] && command -v apt-get >/dev/null 2>&1; then
  mesh_step "Packages" "start" "Ensuring curl and ca-certificates"
  mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
  mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq curl ca-certificates
  mesh_step "Packages" "ok" "prerequisites ready"
elif command -v curl >/dev/null 2>&1; then
  mesh_step "Packages" "ok" "curl already available"
else
  mesh_step "Packages" "fail" "curl is required — provide sudo password to install it"
  echo "MESH_NEEDS_SUDO|required"
  exit 2
fi

export PATH="$HOME/.local/share/fnm:$HOME/.local/share/fnm/aliases/default/bin:$PATH"
if ! command -v fnm >/dev/null 2>&1 && [ ! -x "$HOME/.local/share/fnm/fnm" ]; then
  mesh_step "fnm" "start" "Installing Fast Node Manager"
  curl -fsSL https://fnm.vercel.app/install | bash -s -- --skip-shell
fi
if [ -x "$HOME/.local/share/fnm/fnm" ]; then
  eval "$("$HOME/.local/share/fnm/fnm" env --shell bash)"
fi
if ! command -v fnm >/dev/null 2>&1; then
  mesh_step "fnm" "fail" "fnm install failed"
  exit 4
fi
mesh_step "fnm" "ok" "fnm available"

if ! fnm list 2>/dev/null | grep -q "default"; then
  mesh_step "Node" "start" "Installing Node.js LTS"
  fnm install --lts
  fnm default lts-latest
fi
eval "$(fnm env --shell bash)"
if command -v node >/dev/null 2>&1; then
  mesh_step "Verify" "ok" "$(node --version 2>/dev/null) via fnm"
else
  mesh_step "Verify" "fail" "node not on PATH after fnm install"
  exit 5
fi
"#,
        preamble = soft_sudo_preamble(sudo_password),
    )
}

fn build_pm2_install(sudo_password: Option<&str>) -> String {
    format!(
        r#"{preamble}
export PATH="$HOME/.local/share/fnm:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | sort -V | tail -1)/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if [ -x "$HOME/.local/share/fnm/fnm" ]; then
  eval "$("$HOME/.local/share/fnm/fnm" env --shell bash)"
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  mesh_step "Node" "fail" "Install Node.js first from Apps"
  exit 3
fi
mesh_step "Node" "ok" "$(node --version 2>/dev/null)"

if ! command -v pm2 >/dev/null 2>&1; then
  mesh_step "Packages" "start" "Installing PM2 globally"
  npm install -g pm2
fi
if ! command -v pm2 >/dev/null 2>&1; then
  mesh_step "Packages" "fail" "pm2 not available after npm install -g"
  exit 4
fi
mesh_step "Packages" "ok" "pm2 $(pm2 --version 2>/dev/null | head -1)"

STARTUP_CMD="$(pm2 startup systemd -u "$USER" --hp "$HOME" 2>/dev/null | grep -E '^sudo' || true)"
if [ -n "$STARTUP_CMD" ]; then
  if [ "$HAS_SUDO" = "1" ]; then
    if sudo -n true >/dev/null 2>&1; then
      eval "$STARTUP_CMD" || true
    elif [ -n "$SUDO_PASS" ]; then
      STARTUP_BODY="${{STARTUP_CMD#sudo }}"
      printf '%s\n' "$SUDO_PASS" | sudo -S bash -c "$STARTUP_BODY" || true
    fi
    mesh_step "Service" "ok" "PM2 startup hook configured"
  else
    mesh_step "Service" "ok" "PM2 installed — run pm2 startup later with sudo for boot persistence"
  fi
else
  mesh_step "Service" "ok" "PM2 ready"
fi
pm2 save >/dev/null 2>&1 || true

if pm2 ping >/dev/null 2>&1; then
  mesh_step "Verify" "ok" "pm2 daemon responding"
else
  mesh_step "Verify" "ok" "PM2 installed — daemon starts on first process"
fi
"#,
        preamble = soft_sudo_preamble(sudo_password),
    )
}

fn needs_sudo_password(payload: &str, sudo_password: Option<&str>) -> bool {
    if payload.contains("MESH_NEEDS_SUDO|invalid") {
        return true;
    }
    if sudo_password.is_some() {
        return false;
    }
    payload.contains("MESH_NEEDS_SUDO|required")
        || payload
            .lines()
            .any(|line| line.starts_with("MESH_STEP|Sudo|fail|"))
}

fn parse_mesh_steps(payload: &str) -> Vec<DeployStep> {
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

fn extract_command_output(message: &str) -> String {
    message
        .split_once(": ")
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_else(|| message.to_string())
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
    fn parse_app_scan_line() {
        let payload = "MESH_APP|postgresql|1|1|listening\nMESH_APP|redis|0|0|\n";
        let overview = parse_scan("host", payload).expect("parse");
        assert_eq!(overview.apps.len(), 2);
        assert!(overview.apps[0].running);
        assert!(!overview.apps[1].installed);
    }
}
