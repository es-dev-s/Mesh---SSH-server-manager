use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::connection::{SshConnection, SshError};
use super::deploy::{self, DeployError, DeployResult, DeployStep};
use super::proxy::{self, CreateProxyResult, ProxyError};

const PATH_EXPORT: &str = r#"export PATH="/usr/local/go/bin:$HOME/go/bin:$HOME/.local/share/fnm/aliases/default/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | sort -V | tail -1)/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH""#;
const PROVISION_TIMEOUT: Duration = Duration::from_secs(1200);
const APP_NGINX_CONFIG: &str = "/etc/nginx/sites-available/app";

#[derive(Debug, Error)]
pub enum ProvisionError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error(transparent)]
    Deploy(#[from] DeployError),
    #[error(transparent)]
    Proxy(#[from] ProxyError),
    #[error("provisioning failed: {0}")]
    Failed(String),
    #[error("{0}")]
    Operation(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestDeployment {
    pub app_name: String,
    pub repo_url: String,
    pub build_command: Option<String>,
    pub start_command: String,
    pub env_content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestProxy {
    pub domain: String,
    pub port: u16,
    pub websocket_enabled: bool,
    pub pm2_app: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerManifest {
    pub exported_at: String,
    pub source_host: String,
    pub deployments: Vec<ManifestDeployment>,
    pub proxies: Vec<ManifestProxy>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisionResult {
    pub success: bool,
    pub steps: Vec<DeployStep>,
    pub deploy_results: Vec<DeployResult>,
    pub proxy_results: Vec<CreateProxyResult>,
    pub message: String,
    pub manual_commands: Option<String>,
    pub needs_sudo_password: bool,
}

pub async fn export_server_manifest(
    connection: &SshConnection,
    server_host: &str,
    dns_ip: &str,
) -> Result<ServerManifest, ProvisionError> {
    let overview = deploy::list_deployments(connection, server_host).await?;
    let mut deployments = Vec::new();

    for entry in overview.deployments {
        let Some(repo_url) = entry.repo_url.filter(|url| !url.is_empty()) else {
            continue;
        };

        let slug = entry.app_name;
        let dir = format!("$HOME/mesh-deployments/{slug}");
        let build = read_meta_file(connection, &format!("{dir}/.mesh-build")).await;
        let start = read_meta_file(connection, &format!("{dir}/.mesh-start")).await;
        let env = read_meta_file(connection, &format!("{dir}/.mesh-env")).await;

        let start_command = if start.trim().is_empty() {
            "npm start".to_string()
        } else {
            start
        };

        deployments.push(ManifestDeployment {
            app_name: slug,
            repo_url,
            build_command: if build.trim().is_empty() {
                None
            } else {
                Some(build)
            },
            start_command,
            env_content: if env.trim().is_empty() {
                None
            } else {
                Some(env)
            },
        });
    }

    let base_domain = std::env::var("PROXY_BASE_DOMAIN")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| server_host.to_string());
    let proxy_overview =
        proxy::collect_overview(connection, dns_ip, server_host, &base_domain).await?;
    let mut proxies = Vec::new();

    for entry in proxy_overview.proxies {
        let websocket_enabled = detect_websocket(connection, &entry.domain).await;
        proxies.push(ManifestProxy {
            domain: entry.domain,
            port: entry.target_port,
            websocket_enabled,
            pm2_app: entry.pm2_app.clone(),
        });
    }

    Ok(ServerManifest {
        exported_at: unix_timestamp(),
        source_host: server_host.to_string(),
        deployments,
        proxies,
    })
}

pub async fn full_config_server(
    connection: &SshConnection,
    server_host: &str,
    dns_ip: &str,
    manifest: Option<&ServerManifest>,
    replay_manifest: bool,
    sudo_password: Option<&str>,
) -> Result<ProvisionResult, ProvisionError> {
    let (payload, failed) = match exec_bootstrap(connection, sudo_password).await {
        Ok(result) => result,
        Err(error) => {
            return Ok(ProvisionResult {
                success: false,
                steps: vec![DeployStep {
                    label: "Bootstrap".into(),
                    success: false,
                    detail: error.to_string(),
                }],
                deploy_results: Vec::new(),
                proxy_results: Vec::new(),
                message: format!("Server bootstrap failed: {error}"),
                manual_commands: None,
                needs_sudo_password: false,
            });
        }
    };

    let mut steps = parse_steps(&payload);
    let bootstrap_ok = !failed && steps.iter().all(|step| step.success);

    if !bootstrap_ok {
        let manual = extract_manual_commands(&payload);
        let needs_sudo = needs_sudo_password(&payload, sudo_password);
        let message = if needs_sudo {
            "Bootstrap needs your sudo password to install packages and configure nginx.".into()
        } else {
            steps
                .iter()
                .find(|step| !step.success)
                .map(|step| format!("Bootstrap stopped at {} — {}", step.label, step.detail))
                .unwrap_or_else(|| "Bootstrap failed — review steps below.".into())
        };
        return Ok(ProvisionResult {
            success: false,
            steps,
            deploy_results: Vec::new(),
            proxy_results: Vec::new(),
            message,
            manual_commands: manual,
            needs_sudo_password: needs_sudo,
        });
    }

    if !replay_manifest {
        return Ok(ProvisionResult {
            success: true,
            steps,
            deploy_results: Vec::new(),
            proxy_results: Vec::new(),
            message: "Server is configured with git, nginx, Node.js, and PM2. Deploy apps from the Deploy page or run again with a saved manifest.".into(),
            manual_commands: None,
            needs_sudo_password: false,
        });
    }

    let Some(manifest) = manifest else {
        steps.push(DeployStep {
            label: "Manifest".into(),
            success: false,
            detail: "No saved manifest — export from your old server first (Save manifest), then replay.".into(),
        });
        return Ok(ProvisionResult {
            success: false,
            steps,
            deploy_results: Vec::new(),
            proxy_results: Vec::new(),
            message: "Bootstrap succeeded but no manifest was provided to replay deployments and proxies.".into(),
            manual_commands: None,
            needs_sudo_password: false,
        });
    };

    let mut deploy_results = Vec::new();
    for deployment in &manifest.deployments {
        steps.push(DeployStep {
            label: format!("Deploy {}", deployment.app_name),
            success: true,
            detail: "Starting…".into(),
        });

        match deploy::run_deploy(
            connection,
            server_host,
            &deployment.repo_url,
            None,
            deployment.build_command.as_deref(),
            &deployment.start_command,
            Some(&deployment.app_name),
            None,
            deployment.env_content.as_deref(),
            deployment.env_content.as_deref(),
            None,
        )
        .await
        {
            Ok(result) => {
                let idx = steps.len() - 1;
                steps[idx] = DeployStep {
                    label: format!("Deploy {}", deployment.app_name),
                    success: result.success,
                    detail: result.message.clone(),
                };
                deploy_results.push(result);
            }
            Err(error) => {
                let idx = steps.len() - 1;
                steps[idx] = DeployStep {
                    label: format!("Deploy {}", deployment.app_name),
                    success: false,
                    detail: error.to_string(),
                };
            }
        }
    }

    let mut pm2_to_port: std::collections::HashMap<String, u16> = std::collections::HashMap::new();
    for result in &deploy_results {
        if let Some(port) = result.port {
            pm2_to_port.insert(result.pm2_name.clone(), port);
        }
    }

    match proxy::ensure_app_nginx_config(connection).await {
        Ok(()) => steps.push(DeployStep {
            label: "Nginx app config".into(),
            success: true,
            detail: format!("Verified {APP_NGINX_CONFIG}"),
        }),
        Err(error) => {
            steps.push(DeployStep {
                label: "Nginx app config".into(),
                success: false,
                detail: error.to_string(),
            });
            return Ok(ProvisionResult {
                success: false,
                steps,
                deploy_results,
                proxy_results: Vec::new(),
                message: "Bootstrap and deploys finished but nginx app config could not be created — proxies were not replayed.".into(),
                manual_commands: None,
                needs_sudo_password: false,
            });
        }
    }

    let base_domain = std::env::var("PROXY_BASE_DOMAIN")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| server_host.to_string());
    let mut proxy_results = Vec::new();
    for proxy_entry in &manifest.proxies {
        let port = proxy_entry
            .pm2_app
            .as_ref()
            .and_then(|pm2| pm2_to_port.get(pm2).copied())
            .unwrap_or(proxy_entry.port);

        steps.push(DeployStep {
            label: format!("Proxy {}", proxy_entry.domain),
            success: true,
            detail: if port != proxy_entry.port {
                format!("Creating on port {port} (from fresh deploy)…")
            } else {
                "Creating…".into()
            },
        });

        match proxy::create_proxy(
            connection,
            dns_ip,
            server_host,
            &base_domain,
            &proxy_entry.domain,
            port,
            proxy_entry.websocket_enabled,
        )
        .await
        {
            Ok(result) => {
                let idx = steps.len() - 1;
                steps[idx] = DeployStep {
                    label: format!("Proxy {}", proxy_entry.domain),
                    success: result.applied,
                    detail: result.message.clone(),
                };
                proxy_results.push(result);
            }
            Err(error) => {
                let idx = steps.len() - 1;
                steps[idx] = DeployStep {
                    label: format!("Proxy {}", proxy_entry.domain),
                    success: false,
                    detail: error.to_string(),
                };
            }
        }
    }

    if !proxy_results.is_empty() {
        if let Ok(reload) = proxy::reload_nginx(connection).await {
            steps.push(DeployStep {
                label: "Nginx reload".into(),
                success: reload.reloaded,
                detail: reload.message,
            });
        }
    }

    let deploy_ok = deploy_results.iter().all(|result| result.success);
    let proxy_ok = proxy_results.is_empty() || proxy_results.iter().all(|result| result.applied);
    let success = bootstrap_ok && deploy_ok && proxy_ok;

    let message = if success {
        format!(
            "Server fully configured from manifest exported at {} ({} deployments, {} proxies).",
            manifest.exported_at,
            manifest.deployments.len(),
            manifest.proxies.len()
        )
    } else if !deploy_ok {
        "Bootstrap finished but one or more deployments failed — review steps below.".into()
    } else {
        "Deployments succeeded but one or more nginx proxies need manual apply — check Proxy page or Server terminal.".into()
    };

    Ok(ProvisionResult {
        success,
        steps,
        deploy_results,
        proxy_results,
        message,
        manual_commands: None,
        needs_sudo_password: false,
    })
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

async fn read_meta_file(connection: &SshConnection, path: &str) -> String {
    let escaped = shell_single_quote(path);
    connection
        .exec(&format!(r#"sh -lc 'cat {escaped} 2>/dev/null || true'"#))
        .await
        .unwrap_or_default()
}

async fn detect_websocket(connection: &SshConnection, domain: &str) -> bool {
    let escaped = shell_single_quote(domain);
    let script = format!(
        r#"sh -lc 'grep -A20 "server_name {escaped}" {APP_NGINX_CONFIG} /etc/nginx/sites-enabled/* 2>/dev/null | grep -qi "upgrade" && echo yes || echo no'"#
    );
    connection
        .exec(&script)
        .await
        .map(|payload| payload.trim() == "yes")
        .unwrap_or(false)
}

async fn exec_bootstrap(
    connection: &SshConnection,
    sudo_password: Option<&str>,
) -> Result<(String, bool), ProvisionError> {
    let body = build_bootstrap_script(sudo_password);
    let encoded = STANDARD.encode(body.as_bytes());
    let script = format!(r#"sh -lc "echo '{encoded}' | base64 -d | bash""#);

    match connection
        .exec_with_timeout(&script, PROVISION_TIMEOUT)
        .await
    {
        Ok(payload) => Ok((payload, false)),
        Err(SshError::Command(message)) => Ok((extract_command_output(&message), true)),
        Err(error) => Err(ProvisionError::Failed(error.to_string())),
    }
}

fn build_bootstrap_script(sudo_password: Option<&str>) -> String {
    let sudo_inject = sudo_password
        .filter(|value| !value.is_empty())
        .map(|value| format!("MESH_SUDO_PASS_B64='{}'\n", STANDARD.encode(value.as_bytes())))
        .unwrap_or_default();

    format!(
        r#"{sudo_inject}set -euo pipefail
{PATH_EXPORT}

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

mesh_step "Preflight" "ok" "Checking server prerequisites"

if ! command -v apt-get >/dev/null 2>&1; then
  mesh_step "OS" "fail" "Automatic install supports Debian/Ubuntu only — install git, nginx, Node, and PM2 manually"
  exit 1
fi

if sudo -n true >/dev/null 2>&1; then
  mesh_step "Sudo" "ok" "Passwordless sudo available"
elif [ -n "$SUDO_PASS" ]; then
  if printf '%s\n' "$SUDO_PASS" | sudo -S -v >/dev/null 2>&1; then
    mesh_step "Sudo" "ok" "Sudo authenticated with password"
  else
    mesh_step "Sudo" "fail" "Invalid sudo password"
    echo "MESH_NEEDS_SUDO|invalid"
    exit 2
  fi
else
  mesh_step "Sudo" "fail" "Sudo password required to install packages and configure nginx"
  echo "MESH_NEEDS_SUDO|required"
  exit 2
fi

mesh_step "Packages" "start" "Installing git, nginx, curl, build tools, dnsutils, golang"
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
mesh_sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git nginx curl ca-certificates build-essential dnsutils golang-go
mesh_step "Packages" "ok" "System packages installed (includes Go for deploy auto-detect)"

if command -v git >/dev/null 2>&1; then
  mesh_step "Git" "ok" "$(git --version 2>/dev/null | head -1)"
else
  mesh_step "Git" "fail" "git not available after install"
  exit 3
fi

if ! command -v fnm >/dev/null 2>&1 && [ ! -x "$HOME/.local/share/fnm/fnm" ]; then
  mesh_step "Node" "start" "Installing fnm (Fast Node Manager)"
  curl -fsSL https://fnm.vercel.app/install | bash -s -- --skip-shell
fi
export PATH="$HOME/.local/share/fnm:$PATH"
if [ -x "$HOME/.local/share/fnm/fnm" ]; then
  eval "$("$HOME/.local/share/fnm/fnm" env --shell bash)"
fi
if command -v fnm >/dev/null 2>&1; then
  if ! fnm list 2>/dev/null | grep -q "default"; then
    fnm install --lts
    fnm default lts-latest
  fi
  mesh_step "Node" "ok" "$(node --version 2>/dev/null) via fnm"
else
  mesh_step "Node" "fail" "fnm install failed — install Node.js manually"
  exit 4
fi

if ! command -v pm2 >/dev/null 2>&1; then
  mesh_step "PM2" "start" "Installing PM2 globally"
  npm install -g pm2
fi
mesh_step "PM2" "ok" "$(pm2 --version 2>/dev/null | head -1)"

mkdir -p "$HOME/mesh-deployments" "$HOME/mesh-proxy-staging"
mesh_step "Directories" "ok" "~/mesh-deployments and ~/mesh-proxy-staging ready"

APP_NGINX_SEED_B64='IyBNZXNoIG1hbmFnZWQgcmV2ZXJzZSBwcm94eSBjb25maWd1cmF0aW9uCiMgU2VydmVyIGJsb2NrcyBmb3IgZGVwbG95ZWQgYXBwcyBhcmUgYXBwZW5kZWQgaGVyZSBieSBNZXNoLgo='
if [ ! -f {APP_NGINX_CONFIG} ]; then
  mesh_step "Nginx" "start" "Creating {APP_NGINX_CONFIG}"
  printf '%s' "$APP_NGINX_SEED_B64" | base64 -d > "$HOME/mesh-proxy-staging/.mesh-app-nginx-seed"
  mesh_sudo cp "$HOME/mesh-proxy-staging/.mesh-app-nginx-seed" {APP_NGINX_CONFIG}
  mesh_sudo chmod 644 {APP_NGINX_CONFIG}
  mesh_sudo ln -sf {APP_NGINX_CONFIG} /etc/nginx/sites-enabled/app
  mesh_sudo rm -f /etc/nginx/sites-enabled/default
  mesh_sudo nginx -t
  mesh_sudo systemctl enable nginx
  mesh_sudo systemctl reload nginx
  mesh_step "Nginx" "ok" "Created app nginx config and reloaded"
else
  mesh_sudo ln -sf {APP_NGINX_CONFIG} /etc/nginx/sites-enabled/app 2>/dev/null || true
  mesh_step "Nginx" "ok" "Using existing {APP_NGINX_CONFIG}"
fi

if command -v pm2 >/dev/null 2>&1; then
  STARTUP_CMD="$(pm2 startup systemd -u "$USER" --hp "$HOME" 2>/dev/null | grep -E '^sudo' || true)"
  if [ -n "$STARTUP_CMD" ]; then
    if sudo -n true >/dev/null 2>&1; then
      eval "$STARTUP_CMD" || true
    elif [ -n "$SUDO_PASS" ]; then
      STARTUP_BODY="${{STARTUP_CMD#sudo }}"
      printf '%s\n' "$SUDO_PASS" | sudo -S bash -c "$STARTUP_BODY" || true
    fi
  fi
  pm2 save >/dev/null 2>&1 || true
  mesh_step "PM2 startup" "ok" "PM2 startup hook configured"
fi

mesh_step "Verify" "ok" "Server ready for Mesh deploy and proxy workflows"
"#,
        sudo_inject = sudo_inject,
        PATH_EXPORT = PATH_EXPORT,
        APP_NGINX_CONFIG = APP_NGINX_CONFIG,
    )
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

fn extract_manual_commands(payload: &str) -> Option<String> {
    let lines: Vec<&str> = payload
        .lines()
        .filter_map(|line| line.strip_prefix("MESH_MANUAL|"))
        .collect();
    if lines.is_empty() {
        None
    } else {
        Some(lines.join("\n"))
    }
}

fn extract_command_output(message: &str) -> String {
    message
        .split_once(": ")
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_else(|| message.to_string())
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
    fn bootstrap_script_emits_mesh_steps() {
        let script = build_bootstrap_script(None);
        assert!(script.contains("MESH_STEP|"));
        assert!(script.contains("mesh-deployments"));
        assert!(script.contains(APP_NGINX_CONFIG));
    }

    #[test]
    fn parse_provision_steps() {
        let payload = "MESH_STEP|Git|ok|git version 2.43\nMESH_STEP|Sudo|fail|no sudo\n";
        let steps = parse_steps(payload);
        assert_eq!(steps.len(), 2);
        assert!(steps[0].success);
        assert!(!steps[1].success);
    }
}
