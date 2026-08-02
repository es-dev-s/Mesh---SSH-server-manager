/// Load-balancer management via nginx.
///
/// # Isolation guarantee
/// This module ONLY writes/reads files under:
///   - /etc/nginx/conf.d/mesh-lb-{slug}.conf  (created exclusively by us)
///   - $HOME/mesh-lb-staging/                  (staging area)
///
/// It NEVER opens, reads, or appends to:
///   - /etc/nginx/sites-available/app         (Proxy domain config)
///   - any file managed by proxy.rs
///
/// All mutations follow the same backup → write → nginx -t → reload → rollback
/// pattern used by proxy.rs.

use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::connection::{SshConnection, SshError};

// ── Constants ──────────────────────────────────────────────────────────────
const LB_STAGING_DIR: &str = "mesh-lb-staging";
const CONFD_DIR: &str = "/etc/nginx/conf.d";
pub const LB_FILE_PREFIX: &str = "mesh-lb-";

// ── Error type ─────────────────────────────────────────────────────────────
#[derive(Debug, Error)]
pub enum LbError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("validation error: {0}")]
    Validation(String),
    #[error("insufficient privileges: {0}")]
    Privilege(String),
    #[error("nginx test failed: {0}")]
    NginxTest(String),
    #[error("nginx reload failed: {0}")]
    NginxReload(String),
    #[error("{0}")]
    Operation(String),
}

impl LbError {
    pub fn is_transport_error(&self) -> bool {
        matches!(self, LbError::Ssh(error) if error.is_transport_error())
    }
}

// ── Serialisable types ─────────────────────────────────────────────────────
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LbBackend {
    pub host: String,
    pub port: u16,
    pub weight: u16,
    pub backup: bool,
    pub max_fails: u32,
    pub fail_timeout_secs: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateLbInput {
    pub name: String,
    pub listen_port: u16,
    pub algorithm: String, // "round_robin" | "least_conn" | "ip_hash"
    pub backends: Vec<LbBackend>,
    pub keepalive: u32,
    #[serde(default = "default_true")]
    pub websocket_enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateLbInput {
    pub slug: String,
    pub listen_port: u16,
    pub algorithm: String,
    pub backends: Vec<LbBackend>,
    pub keepalive: u32,
    #[serde(default = "default_true")]
    pub websocket_enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbPool {
    pub slug: String,
    pub name: String,
    pub listen_port: u16,
    pub algorithm: String,
    pub backends: Vec<LbBackend>,
    pub keepalive: u32,
    pub websocket_enabled: bool,
    pub config_file: String,
    pub port_active: bool,
    pub passwordless_sudo: bool,
    pub apply_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbOverview {
    pub pools: Vec<LbPool>,
    pub server_host: String,
    pub confd_available: bool,
    pub passwordless_sudo: bool,
    pub fetched_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbApplyResult {
    pub slug: String,
    pub applied: bool,
    pub message: String,
    pub apply_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbDeleteResult {
    pub slug: String,
    pub deleted: bool,
    pub message: String,
    pub apply_command: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbBackendLiveStats {
    pub host: String,
    pub port: u16,
    pub backup: bool,
    /// ESTABLISHED TCP sockets touching this backend port (nginx ↔ app).
    pub active_connections: u64,
    /// HTTP requests proxied to this backend in the last ~60s (from Mesh LB access log).
    pub requests_last_minute: u64,
    pub listening: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbPoolLiveStats {
    pub slug: String,
    pub name: String,
    pub listen_port: u16,
    /// Clients currently connected to the LB listen port (open sockets).
    pub client_connections: u64,
    pub backend_connections: u64,
    /// HTTP requests through this LB in the last ~60s.
    pub requests_last_minute: u64,
    pub access_log_enabled: bool,
    pub backends: Vec<LbBackendLiveStats>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LbLiveStats {
    pub pools: Vec<LbPoolLiveStats>,
    pub total_client_connections: u64,
    pub total_backend_connections: u64,
    pub total_requests_last_minute: u64,
    pub fetched_at: String,
}

// ── Slug helpers ───────────────────────────────────────────────────────────
pub fn slugify(name: &str) -> String {
    let slug: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' { c } else { '-' })
        .collect();
    let slug = slug.trim_matches('-').to_string();
    if slug.is_empty() {
        "lb".to_string()
    } else {
        slug.chars().take(40).collect()
    }
}

pub fn lb_conf_path(slug: &str) -> String {
    format!("{CONFD_DIR}/{LB_FILE_PREFIX}{slug}.conf")
}

fn lb_staging_path(slug: &str) -> String {
    format!("$HOME/{LB_STAGING_DIR}/{LB_FILE_PREFIX}{slug}.conf")
}

fn upstream_ident(slug: &str) -> String {
    // nginx upstream names: letters, digits, underscore only
    slug.chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .chars()
        .take(40)
        .collect::<String>()
}

// ── Config generation ──────────────────────────────────────────────────────
fn generate_lb_config(slug: &str, input: &CreateLbInput) -> Result<String, LbError> {
    if input.backends.is_empty() {
        return Err(LbError::Validation("at least one backend is required".into()));
    }

    let ident = upstream_ident(slug);
    if ident.is_empty() {
        return Err(LbError::Validation("invalid pool name for nginx upstream".into()));
    }
    let upstream_name = format!("mesh_lb_{ident}");
    let upgrade_var = format!("mesh_lb_{ident}_upgrade");

    let algo_directive = match input.algorithm.as_str() {
        "least_conn" => "    least_conn;\n",
        "ip_hash" => "    ip_hash;\n",
        "round_robin" | "" => "",
        other => {
            return Err(LbError::Validation(format!(
                "unknown algorithm \"{other}\" — use round_robin, least_conn, or ip_hash"
            )))
        }
    };

    let mut backend_lines = String::new();
    for backend in &input.backends {
        if backend.port == 0 {
            return Err(LbError::Validation(format!(
                "backend {}:{} has invalid port 0",
                backend.host, backend.port
            )));
        }
        validate_backend_host(&backend.host)?;
        let weight = backend.weight.max(1);
        // Faster failover defaults for production if caller sends 0
        let max_fails = if backend.max_fails == 0 {
            2
        } else {
            backend.max_fails
        };
        let fail_timeout = if backend.fail_timeout_secs == 0 {
            10
        } else {
            backend.fail_timeout_secs
        };
        let backup_flag = if backend.backup { " backup" } else { "" };
        backend_lines.push_str(&format!(
            "    server {host}:{port} weight={weight} max_fails={max_fails} fail_timeout={fail_timeout}s{backup_flag};\n",
            host = backend.host.trim(),
            port = backend.port,
        ));
    }

    // Production default: enough idle upstream sockets for concurrent users
    let keepalive = input.keepalive.max(16).min(512);

    let connection_header = if input.websocket_enabled {
        format!("        proxy_set_header Upgrade $http_upgrade;\n        proxy_set_header Connection ${upgrade_var};")
    } else {
        "        proxy_set_header Connection \"\";".to_string()
    };

    let map_block = if input.websocket_enabled {
        format!(
            r#"# WebSocket + keepalive: empty Connection keeps upstream keepalive;
# Upgrade requests switch to "upgrade".
map $http_upgrade ${upgrade_var} {{
    default upgrade;
    ''      "";
}}

"#
        )
    } else {
        String::new()
    };

    let access_log = lb_access_log_path(slug);
    let config = format!(
        r#"# Mesh Load Balancer — {slug}
# Managed by Mesh. Do not edit manually.
# Production: failover (proxy_next_upstream), keepalive, health endpoint.
# Isolation: separate from Proxy domain configs (sites-available/app).

{map_block}# Per-pool log format (unique name) for live hit stats in Mesh.
log_format mesh_lb_{ident} '$remote_addr|$time_iso8601|$status|$upstream_addr|$request_uri';

upstream {upstream_name} {{
{algo_directive}{backend_lines}    keepalive {keepalive};
}}

server {{
    listen {listen_port};
    listen [::]:{listen_port};
    # No server_name — dedicated port only; put a Proxy domain in front if needed.

    client_max_body_size 50m;
    client_body_timeout 60s;
    client_header_timeout 30s;

    access_log {access_log} mesh_lb_{ident};

    # Liveness for uptime monitors / frontend probes (does not hit backends).
    location = /__mesh_health {{
        access_log off;
        add_header Content-Type text/plain;
        return 200 'ok\n';
    }}

    location / {{
        proxy_pass http://{upstream_name};
        proxy_http_version 1.1;

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
{connection_header}

        # Fail over to next healthy backend on connection/upstream errors.
        proxy_next_upstream error timeout http_502 http_503 http_504;
        proxy_next_upstream_tries 3;
        proxy_next_upstream_timeout 10s;

        proxy_connect_timeout 5s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;

        proxy_buffering on;
        proxy_buffer_size 16k;
        proxy_buffers 8 32k;
        proxy_busy_buffers_size 64k;
    }}
}}
"#,
        map_block = map_block,
        upstream_name = upstream_name,
        algo_directive = algo_directive,
        backend_lines = backend_lines,
        keepalive = keepalive,
        listen_port = input.listen_port,
        connection_header = connection_header,
        access_log = access_log,
        ident = ident,
    );
    Ok(config)
}

fn lb_access_log_path(slug: &str) -> String {
    format!("/var/log/nginx/mesh-lb-{slug}.access.log")
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn validate_backend_host(host: &str) -> Result<(), LbError> {
    let host = host.trim();
    if host.is_empty() {
        return Err(LbError::Validation("backend host cannot be empty".into()));
    }
    if host.len() > 253 {
        return Err(LbError::Validation("backend host is too long".into()));
    }
    // Allow IPv4, IPv6-ish, hostname — reject shell metacharacters
    if host.chars().any(|c| {
        !(c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '[' | ']'))
    }) {
        return Err(LbError::Validation(format!(
            "backend host \"{host}\" contains invalid characters"
        )));
    }
    Ok(())
}

// ── SSH helpers ────────────────────────────────────────────────────────────
async fn check_passwordless_sudo(connection: &SshConnection) -> Result<bool, LbError> {
    let payload = connection
        .exec(r#"sh -lc 'sudo -n true >/dev/null 2>&1 && echo yes || echo no'"#)
        .await?;
    Ok(payload.trim() == "yes")
}

async fn check_confd_available(connection: &SshConnection) -> Result<bool, LbError> {
    // conf.d is standard on Debian/Ubuntu: nginx.conf includes conf.d/*.conf
    let payload = connection
        .exec(r#"sh -lc 'test -d /etc/nginx/conf.d && grep -q "conf.d" /etc/nginx/nginx.conf 2>/dev/null && echo yes || echo no'"#)
        .await?;
    Ok(payload.trim() == "yes")
}

async fn stage_lb_config(
    connection: &SshConnection,
    slug: &str,
    content: &str,
) -> Result<(), LbError> {
    let b64 = STANDARD.encode(content.as_bytes());
    let staging_path = lb_staging_path(slug);
    let script = format!(
        r#"sh -lc 'mkdir -p "$HOME/{LB_STAGING_DIR}" && printf "%s" "{b64}" | base64 -d > {staging_path} && echo ok'"#
    );
    let payload = connection.exec(&script).await?;
    if payload.trim() != "ok" {
        return Err(LbError::Operation(format!(
            "failed to stage LB config at {staging_path}"
        )));
    }
    Ok(())
}

async fn apply_lb_config_auto(connection: &SshConnection, slug: &str) -> Result<(), LbError> {
    let staged = lb_staging_path(slug);
    let target = lb_conf_path(slug);
    let script = format!(
        r#"sh -lc 'set -e
STAGED="{staged}"
TARGET="{target}"
if [ ! -s "$STAGED" ]; then
  echo "staged file missing: $STAGED" >&2
  exit 10
fi
sudo env STAGED="$STAGED" TARGET="$TARGET" bash -c '"'"'set -e
if [ -f "$TARGET" ]; then
  BAK="$TARGET.bak.$(date +%s)"
  cp "$TARGET" "$BAK"
  restore() {{ cp "$BAK" "$TARGET"; rm -f "$BAK"; }}
else
  BAK=""
  restore() {{ rm -f "$TARGET"; }}
fi
trap restore ERR
cp "$STAGED" "$TARGET"
if ! nginx -t >/dev/null 2>&1; then
  nginx -t 2>&1 | head -20 >&2
  restore
  trap - ERR
  exit 11
fi
if ! systemctl reload nginx; then
  restore
  trap - ERR
  exit 12
fi
trap - ERR
if [ -n "$BAK" ]; then rm -f "$BAK"; fi
rm -f "$STAGED"
echo applied'"'"''"#
    );

    match connection
        .exec_with_timeout(&script, Duration::from_secs(30))
        .await
    {
        Ok(_) => Ok(()),
        Err(SshError::Command(msg)) if msg.contains("status 10") => {
            Err(LbError::Operation("staged config missing — try again".into()))
        }
        Err(SshError::Command(msg)) if msg.contains("status 11") => {
            Err(LbError::NginxTest(extract_nginx_error(&msg)))
        }
        Err(SshError::Command(msg)) if msg.contains("status 12") => {
            Err(LbError::NginxReload(
                "nginx reload failed — previous LB config restored".into(),
            ))
        }
        Err(SshError::Command(msg)) if msg.to_lowercase().contains("sudo") => {
            Err(LbError::Privilege(msg))
        }
        Err(err) => Err(LbError::Ssh(err)),
    }
}

fn build_manual_apply_command(slug: &str) -> String {
    let staged = lb_staging_path(slug).replace("$HOME", "~");
    let target = lb_conf_path(slug);
    format!("sudo cp {staged} {target} && sudo nginx -t && sudo systemctl reload nginx")
}

fn extract_nginx_error(message: &str) -> String {
    message
        .lines()
        .filter(|line| line.contains("nginx:") || line.contains("error"))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .chars()
        .take(400)
        .collect()
}

// ── Scan existing LB files ─────────────────────────────────────────────────
async fn list_lb_files(connection: &SshConnection) -> Result<Vec<(String, String)>, LbError> {
    let script = format!(
        r#"sh -lc 'for f in {CONFD_DIR}/{LB_FILE_PREFIX}*.conf; do [ -f "$f" ] || continue; echo "MESH_LB_FILE|$f"; cat "$f"; echo "MESH_LB_END"; done'"#
    );
    let payload = connection.exec(&script).await?;
    let mut files = Vec::new();
    let mut current_path: Option<String> = None;
    let mut current_body = String::new();

    for line in payload.lines() {
        if let Some(rest) = line.strip_prefix("MESH_LB_FILE|") {
            if let Some(path) = current_path.take() {
                files.push((path, current_body.clone()));
                current_body.clear();
            }
            current_path = Some(rest.trim().to_string());
            continue;
        }
        if line == "MESH_LB_END" {
            if let Some(path) = current_path.take() {
                files.push((path, current_body.clone()));
                current_body.clear();
            }
            continue;
        }
        current_body.push_str(line);
        current_body.push('\n');
    }
    if let Some(path) = current_path {
        files.push((path, current_body));
    }
    Ok(files)
}

fn parse_lb_config(slug: &str, path: &str, content: &str) -> LbPool {
    let mut listen_port: u16 = 80;
    let mut algorithm = "round_robin".to_string();
    let mut backends: Vec<LbBackend> = Vec::new();
    let mut keepalive: u32 = 64;
    let mut name_hint = slug.replace('-', " ");
    let mut in_upstream = false;
    let mut websocket_enabled = content.contains("http_upgrade")
        || content.contains("_upgrade {")
        || content.contains("_upgrade{");

    for line in content.lines() {
        let t = line.trim();
        if let Some(rest) = t.strip_prefix("# Mesh Load Balancer —") {
            name_hint = rest.trim().to_string();
        }
        if t.starts_with("upstream ") {
            in_upstream = true;
            continue;
        }
        if in_upstream {
            if t == "}" {
                in_upstream = false;
                continue;
            }
            if t == "least_conn;" {
                algorithm = "least_conn".to_string();
            } else if t == "ip_hash;" {
                algorithm = "ip_hash".to_string();
            } else if t.starts_with("keepalive ") {
                if let Ok(v) = t
                    .trim_start_matches("keepalive")
                    .trim()
                    .trim_end_matches(';')
                    .trim()
                    .parse::<u32>()
                {
                    keepalive = v;
                }
            } else if t.starts_with("server ") {
                if let Some(backend) = parse_backend_line(t) {
                    backends.push(backend);
                }
            }
            continue;
        }
        if t.starts_with("listen ") {
            // Prefer the first numeric listen (ignore [::]:port duplicate)
            let port_str = t
                .trim_start_matches("listen")
                .trim()
                .trim_end_matches(';')
                .trim()
                .trim_start_matches("[::]:");
            if let Ok(p) = port_str.parse::<u16>() {
                if listen_port == 80 || !t.contains("[::]") {
                    listen_port = p;
                }
            }
        }
        if t.contains("Connection \"\"") && !content.contains("http_upgrade") {
            websocket_enabled = false;
        }
    }

    LbPool {
        slug: slug.to_string(),
        name: name_hint,
        listen_port,
        algorithm,
        backends,
        keepalive,
        websocket_enabled,
        config_file: path.to_string(),
        port_active: false,
        passwordless_sudo: false,
        apply_command: None,
    }
}

fn parse_backend_line(line: &str) -> Option<LbBackend> {
    // "server 127.0.0.1:3000 weight=1 max_fails=3 fail_timeout=30s;"
    let rest = line
        .trim_start_matches("server")
        .trim()
        .trim_end_matches(';')
        .trim();
    let mut parts = rest.split_whitespace();
    let addr = parts.next()?;
    let (host, port_str) = addr.rsplit_once(':')?;
    let port = port_str.parse::<u16>().ok()?;
    let mut weight = 1u16;
    let mut backup = false;
    let mut max_fails = 3u32;
    let mut fail_timeout_secs = 30u32;
    for part in parts {
        if let Some(v) = part.strip_prefix("weight=") {
            weight = v.parse().unwrap_or(1);
        } else if let Some(v) = part.strip_prefix("max_fails=") {
            max_fails = v.parse().unwrap_or(3);
        } else if let Some(v) = part.strip_prefix("fail_timeout=") {
            fail_timeout_secs = v.trim_end_matches('s').parse().unwrap_or(30);
        } else if part == "backup" {
            backup = true;
        }
    }
    Some(LbBackend {
        host: host.to_string(),
        port,
        weight,
        backup,
        max_fails,
        fail_timeout_secs,
    })
}

async fn probe_listening_ports(
    connection: &SshConnection,
) -> Result<std::collections::HashSet<u16>, LbError> {
    let payload = connection
        .exec(r#"ss -tlnp 2>/dev/null | awk 'NR>1 {print $4}'"#)
        .await?;
    let mut set = std::collections::HashSet::new();
    for line in payload.lines() {
        let port_part = line.trim().rsplit(':').next().unwrap_or("");
        if let Ok(p) = port_part.parse::<u16>() {
            set.insert(p);
        }
    }
    Ok(set)
}

fn unix_timestamp() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

// ── Public API ─────────────────────────────────────────────────────────────

pub async fn list_load_balancers(
    connection: &SshConnection,
    server_host: &str,
) -> Result<LbOverview, LbError> {
    let passwordless_sudo = check_passwordless_sudo(connection).await?;
    let confd_available = check_confd_available(connection).await?;
    let lb_files = list_lb_files(connection).await?;
    let listening_ports = probe_listening_ports(connection).await?;

    let pools = lb_files
        .iter()
        .filter_map(|(path, content)| {
            let filename = path.rsplit('/').next()?;
            let slug = filename
                .strip_prefix(LB_FILE_PREFIX)?
                .strip_suffix(".conf")?
                .to_string();
            let mut pool = parse_lb_config(&slug, path, content);
            pool.port_active = listening_ports.contains(&pool.listen_port);
            pool.passwordless_sudo = passwordless_sudo;
            if !passwordless_sudo {
                pool.apply_command = Some(build_manual_apply_command(&slug));
            }
            Some(pool)
        })
        .collect();

    Ok(LbOverview {
        pools,
        server_host: server_host.to_string(),
        confd_available,
        passwordless_sudo,
        fetched_at: unix_timestamp(),
    })
}

/// Live TCP connection counts + HTTP hit rates per pool / backend.
pub async fn get_load_balancer_stats(
    connection: &SshConnection,
) -> Result<LbLiveStats, LbError> {
    let lb_files = list_lb_files(connection).await?;
    let pools_meta: Vec<(LbPool, bool)> = lb_files
        .iter()
        .filter_map(|(path, content)| {
            let filename = path.rsplit('/').next()?;
            let slug = filename
                .strip_prefix(LB_FILE_PREFIX)?
                .strip_suffix(".conf")?
                .to_string();
            let pool = parse_lb_config(&slug, path, content);
            let access_log_enabled = content.contains(&lb_access_log_path(&slug))
                || content.contains("access_log /var/log/nginx/mesh-lb-");
            Some((pool, access_log_enabled))
        })
        .collect();

    let (established, listening) = collect_tcp_snapshot(connection).await?;
    let hit_map = collect_access_hit_counts(connection, &pools_meta).await?;

    let mut pools = Vec::new();
    let mut total_client = 0u64;
    let mut total_backend = 0u64;
    let mut total_requests = 0u64;

    for (pool, access_log_enabled) in pools_meta {
        let client_connections = count_port_hits(&established, pool.listen_port);
        total_client += client_connections;

        let pool_hits = hit_map.get(&pool.slug);
        let requests_last_minute = pool_hits.map(|h| h.total).unwrap_or(0);
        total_requests += requests_last_minute;

        let mut backends = Vec::new();
        let mut backend_connections = 0u64;
        for backend in &pool.backends {
            let active = count_backend_hits(&established, &backend.host, backend.port);
            backend_connections += active;
            let key = format!("{}:{}", normalize_ip(&backend.host), backend.port);
            let requests_last_minute = pool_hits
                .and_then(|h| h.by_upstream.get(&key).copied())
                .unwrap_or(0);
            backends.push(LbBackendLiveStats {
                host: backend.host.clone(),
                port: backend.port,
                backup: backend.backup,
                active_connections: active,
                requests_last_minute,
                listening: listening_on_host(&listening, &backend.host, backend.port),
            });
        }
        total_backend += backend_connections;

        pools.push(LbPoolLiveStats {
            slug: pool.slug,
            name: pool.name,
            listen_port: pool.listen_port,
            client_connections,
            backend_connections,
            requests_last_minute,
            access_log_enabled,
            backends,
        });
    }

    Ok(LbLiveStats {
        pools,
        total_client_connections: total_client,
        total_backend_connections: total_backend,
        total_requests_last_minute: total_requests,
        fetched_at: unix_timestamp(),
    })
}

struct PoolHitCounts {
    total: u64,
    by_upstream: std::collections::HashMap<String, u64>,
}

async fn collect_access_hit_counts(
    connection: &SshConnection,
    pools: &[(LbPool, bool)],
) -> Result<std::collections::HashMap<String, PoolHitCounts>, LbError> {
    let mut out = std::collections::HashMap::new();
    if pools.is_empty() {
        return Ok(out);
    }

    // Emit last ~800 lines per pool log; Mesh filters to last 60s by ISO timestamp.
    let mut script = String::from(
        r#"sh -lc 'NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ); echo "MESH_NOW|$NOW""#,
    );
    for (pool, enabled) in pools {
        if !enabled {
            continue;
        }
        let path = lb_access_log_path(&pool.slug);
        // Paths are Mesh-generated (/var/log/nginx/mesh-lb-<slug>.access.log).
        script.push_str(&format!(
            r#"; echo "MESH_LOG_BEGIN|{slug}"; if [ -f {path} ]; then tail -n 800 {path}; fi; echo "MESH_LOG_END|{slug}""#,
            slug = pool.slug,
            path = path,
        ));
    }
    script.push('\'');

    let payload = match connection
        .exec_with_timeout(&script, Duration::from_secs(20))
        .await
    {
        Ok(p) => p,
        Err(_) => return Ok(out),
    };

    let mut now_secs: Option<i64> = None;
    let mut current_slug: Option<String> = None;
    let mut current = PoolHitCounts {
        total: 0,
        by_upstream: std::collections::HashMap::new(),
    };

    for line in payload.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix("MESH_NOW|") {
            now_secs = parse_iso_epoch(rest.trim());
            continue;
        }
        if let Some(slug) = line.strip_prefix("MESH_LOG_BEGIN|") {
            if let Some(prev) = current_slug.take() {
                out.insert(prev, std::mem::replace(
                    &mut current,
                    PoolHitCounts {
                        total: 0,
                        by_upstream: std::collections::HashMap::new(),
                    },
                ));
            }
            current_slug = Some(slug.trim().to_string());
            continue;
        }
        if let Some(slug) = line.strip_prefix("MESH_LOG_END|") {
            let slug = slug.trim().to_string();
            if current_slug.as_deref() == Some(slug.as_str()) {
                out.insert(
                    slug,
                    std::mem::replace(
                        &mut current,
                        PoolHitCounts {
                            total: 0,
                            by_upstream: std::collections::HashMap::new(),
                        },
                    ),
                );
                current_slug = None;
            }
            continue;
        }
        if current_slug.is_none() {
            continue;
        }
        // Format: ip|iso8601|status|upstream_addr|uri
        let parts: Vec<&str> = line.splitn(5, '|').collect();
        if parts.len() < 4 {
            continue;
        }
        if let (Some(now), Some(ts)) = (now_secs, parse_iso_epoch(parts[1])) {
            if now.saturating_sub(ts) > 60 {
                continue;
            }
        }
        current.total += 1;
        // upstream may be "127.0.0.1:21118" or "127.0.0.1:21118 : 127.0.0.1:21119"
        let upstream = parts[3].split(',').next().unwrap_or("").trim();
        let upstream = upstream.split_whitespace().next().unwrap_or("").trim();
        if let Some((host, port)) = upstream.rsplit_once(':') {
            if port.parse::<u16>().is_ok() {
                let key = format!("{}:{}", normalize_ip(host), port);
                *current.by_upstream.entry(key).or_insert(0) += 1;
            }
        }
    }
    if let Some(slug) = current_slug {
        out.insert(slug, current);
    }
    Ok(out)
}

fn parse_iso_epoch(value: &str) -> Option<i64> {
    // 2026-07-24T09:30:01+00:00 or 2026-07-24T09:30:01Z
    let cleaned = value.trim().replace('Z', "+00:00");
    let (date, rest) = cleaned.split_once('T')?;
    let (y, m, d) = {
        let mut it = date.split('-');
        (
            it.next()?.parse::<i64>().ok()?,
            it.next()?.parse::<i64>().ok()?,
            it.next()?.parse::<i64>().ok()?,
        )
    };
    let time = rest.split(['+', '-']).next()?.trim_end_matches('Z');
    let mut tit = time.split(':');
    let hh = tit.next()?.parse::<i64>().ok()?;
    let mm = tit.next()?.parse::<i64>().ok()?;
    let ss = tit
        .next()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0) as i64;
    // Approximate UTC epoch without chrono dependency (good enough for 60s window).
    let days = days_from_civil(y, m, d)?;
    Some(days * 86400 + hh * 3600 + mm * 60 + ss)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    // Howard Hinnant algorithm (days since Unix epoch)
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

async fn collect_tcp_snapshot(
    connection: &SshConnection,
) -> Result<(Vec<(String, u16, String, u16)>, std::collections::HashSet<(String, u16)>), LbError>
{
    // MESH_EST|local_ip|local_port|peer_ip|peer_port
    // MESH_LISTEN|ip|port
    let script = r#"sh -lc '
ss -Htan state established 2>/dev/null | while IFS= read -r line; do
  [ -z "$line" ] && continue
  set -- $line
  local=""
  peer=""
  for tok in "$@"; do
    case "$tok" in
      *:[0-9]*|[*:]*)
        if [ -z "$local" ]; then local="$tok"
        else peer="$tok"
        fi
        ;;
    esac
  done
  [ -z "$local" ] || [ -z "$peer" ] && continue
  lip="${local%:*}"
  lport="${local##*:}"
  pip="${peer%:*}"
  pport="${peer##*:}"
  case "$lport" in (*[!0-9]*) continue ;; esac
  case "$pport" in (*[!0-9]*) continue ;; esac
  echo "MESH_EST|$lip|$lport|$pip|$pport"
done
ss -Htan state listening 2>/dev/null | while IFS= read -r line; do
  [ -z "$line" ] && continue
  set -- $line
  local=""
  for tok in "$@"; do
    case "$tok" in
      *:[0-9]*|[*:]*) local="$tok"; break ;;
    esac
  done
  [ -z "$local" ] && continue
  lip="${local%:*}"
  lport="${local##*:}"
  case "$lport" in (*[!0-9]*) continue ;; esac
  echo "MESH_LISTEN|$lip|$lport"
done
'"#;

    let payload = connection
        .exec_with_timeout(script, Duration::from_secs(15))
        .await?;

    let mut established = Vec::new();
    let mut listening = std::collections::HashSet::new();

    for line in payload.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Some(rest) = line.strip_prefix("MESH_EST|") {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() != 4 {
                continue;
            }
            let Ok(lport) = parts[1].parse::<u16>() else { continue };
            let Ok(pport) = parts[3].parse::<u16>() else { continue };
            established.push((
                normalize_ip(parts[0]),
                lport,
                normalize_ip(parts[2]),
                pport,
            ));
        } else if let Some(rest) = line.strip_prefix("MESH_LISTEN|") {
            let parts: Vec<&str> = rest.split('|').collect();
            if parts.len() != 2 {
                continue;
            }
            let Ok(port) = parts[1].parse::<u16>() else { continue };
            listening.insert((normalize_ip(parts[0]), port));
        }
    }

    Ok((established, listening))
}

fn normalize_ip(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches(|c| c == '[' || c == ']');
    if trimmed == "*" || trimmed == "0.0.0.0" || trimmed == "::" || trimmed == ":::*" {
        return "0.0.0.0".into();
    }
    // ss may show ::ffff:127.0.0.1
    if let Some(v4) = trimmed.strip_prefix("::ffff:") {
        return v4.to_string();
    }
    trimmed.to_string()
}

fn count_port_hits(established: &[(String, u16, String, u16)], port: u16) -> u64 {
    established
        .iter()
        .filter(|(_, lport, _, pport)| *lport == port || *pport == port)
        .count() as u64
}

fn count_backend_hits(
    established: &[(String, u16, String, u16)],
    host: &str,
    port: u16,
) -> u64 {
    let host = normalize_ip(host);
    let is_local = matches!(
        host.as_str(),
        "127.0.0.1" | "localhost" | "::1" | "0.0.0.0"
    );

    established
        .iter()
        .filter(|(lip, lport, pip, pport)| {
            // Connection toward this backend service port
            let touches_port = *lport == port || *pport == port;
            if !touches_port {
                return false;
            }
            if is_local {
                // Same-server backends: count sockets on this port (nginx ↔ app).
                return true;
            }
            // Remote backend: match peer or local IP to the configured host
            *pip == host || *lip == host
        })
        .count() as u64
}

fn listening_on_host(
    listening: &std::collections::HashSet<(String, u16)>,
    host: &str,
    port: u16,
) -> bool {
    let host = normalize_ip(host);
    let local_backend = matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1" | "0.0.0.0");
    listening.iter().any(|(ip, p)| {
        if *p != port {
            return false;
        }
        if local_backend {
            return matches!(
                ip.as_str(),
                "127.0.0.1" | "::1" | "0.0.0.0" | "*" | "localhost"
            ) || ip == &host;
        }
        ip == &host || ip == "0.0.0.0" || ip == "*"
    })
}

pub async fn create_load_balancer(
    connection: &SshConnection,
    input: CreateLbInput,
) -> Result<LbApplyResult, LbError> {
    validate_input(&input.name, input.listen_port, &input.backends)?;
    let slug = slugify(&input.name);
    let target = lb_conf_path(&slug);

    // Guard: refuse to overwrite files not created by Mesh
    let exists_check = connection
        .exec(&format!(
            r#"sh -lc 'if [ -f {target} ]; then grep -q "Mesh Load Balancer" {target} && echo mesh || echo foreign; else echo absent; fi'"#
        ))
        .await?;
    if exists_check.trim() == "foreign" {
        return Err(LbError::Validation(format!(
            "{target} exists but was not created by Mesh — rename it and retry"
        )));
    }

    ensure_listen_port_available(connection, input.listen_port, None).await?;

    let config = generate_lb_config(&slug, &input)?;
    stage_lb_config(connection, &slug, &config).await?;

    let passwordless = check_passwordless_sudo(connection).await?;
    if passwordless {
        apply_lb_config_auto(connection, &slug).await?;
        Ok(LbApplyResult {
            slug,
            applied: true,
            message: format!(
                "Load balancer \"{}\" created on port {} (failover + health at /__mesh_health).",
                input.name, input.listen_port
            ),
            apply_command: None,
        })
    } else {
        let cmd = build_manual_apply_command(&slug);
        Ok(LbApplyResult {
            slug,
            applied: false,
            message: format!(
                "Staged. Run the apply command in Server terminal to activate \"{}\".",
                input.name
            ),
            apply_command: Some(cmd),
        })
    }
}

pub async fn update_load_balancer(
    connection: &SshConnection,
    input: UpdateLbInput,
) -> Result<LbApplyResult, LbError> {
    validate_input(&input.slug, input.listen_port, &input.backends)?;
    ensure_listen_port_available(connection, input.listen_port, Some(&input.slug)).await?;

    let create_equiv = CreateLbInput {
        name: input.slug.clone(),
        listen_port: input.listen_port,
        algorithm: input.algorithm,
        backends: input.backends,
        keepalive: input.keepalive,
        websocket_enabled: input.websocket_enabled,
    };
    let config = generate_lb_config(&input.slug, &create_equiv)?;
    stage_lb_config(connection, &input.slug, &config).await?;

    let passwordless = check_passwordless_sudo(connection).await?;
    if passwordless {
        apply_lb_config_auto(connection, &input.slug).await?;
        Ok(LbApplyResult {
            slug: input.slug.clone(),
            applied: true,
            message: format!(
                "Load balancer \"{}\" updated (nginx tested + reloaded safely).",
                input.slug
            ),
            apply_command: None,
        })
    } else {
        let cmd = build_manual_apply_command(&input.slug);
        Ok(LbApplyResult {
            slug: input.slug.clone(),
            applied: false,
            message: format!(
                "Staged. Run the apply command in Server terminal to update \"{}\".",
                input.slug
            ),
            apply_command: Some(cmd),
        })
    }
}

pub async fn delete_load_balancer(
    connection: &SshConnection,
    slug: &str,
) -> Result<LbDeleteResult, LbError> {
    let slug = slug.trim();
    if slug.is_empty() {
        return Err(LbError::Validation("slug is required".into()));
    }
    let target = lb_conf_path(slug);

    // Safety: only delete files that contain our marker
    let check = connection
        .exec(&format!(
            r#"sh -lc 'if [ -f {target} ]; then grep -q "Mesh Load Balancer" {target} && echo mesh || echo foreign; else echo absent; fi'"#
        ))
        .await?;
    if check.trim() != "mesh" {
        return Err(LbError::Operation(format!(
            "No Mesh-managed LB found at {target}"
        )));
    }

    let passwordless = check_passwordless_sudo(connection).await?;
    if !passwordless {
        let cmd =
            format!("sudo rm -f {target} && sudo nginx -t && sudo systemctl reload nginx");
        return Ok(LbDeleteResult {
            slug: slug.to_string(),
            deleted: false,
            message:
                "Passwordless sudo not available — run the command in Server terminal.".into(),
            apply_command: Some(cmd),
        });
    }

    let script = format!(
        r#"sh -lc 'set -e
TARGET="{target}"
BAK="$TARGET.bak.$(date +%s)"
sudo cp "$TARGET" "$BAK"
sudo rm -f "$TARGET"
if ! sudo nginx -t >/dev/null 2>&1; then
  sudo nginx -t 2>&1 >&2
  sudo cp "$BAK" "$TARGET"
  sudo rm -f "$BAK"
  exit 11
fi
sudo systemctl reload nginx
sudo rm -f "$BAK"
echo deleted'"#
    );

    match connection
        .exec_with_timeout(&script, Duration::from_secs(30))
        .await
    {
        Ok(_) => Ok(LbDeleteResult {
            slug: slug.to_string(),
            deleted: true,
            message: format!("Load balancer \"{slug}\" deleted and nginx reloaded."),
            apply_command: None,
        }),
        Err(SshError::Command(msg)) if msg.contains("status 11") => {
            Err(LbError::NginxTest(extract_nginx_error(&msg)))
        }
        Err(err) => Err(LbError::Ssh(err)),
    }
}

// ── Input validation ───────────────────────────────────────────────────────
fn validate_input(name: &str, listen_port: u16, backends: &[LbBackend]) -> Result<(), LbError> {
    if name.trim().is_empty() {
        return Err(LbError::Validation("name is required".into()));
    }
    if listen_port < 1024 {
        return Err(LbError::Validation(
            "listen port must be ≥ 1024 (privileged ports need root bind)".into(),
        ));
    }
    // Keep clear of common Mesh/nginx services
    if matches!(listen_port, 80 | 443 | 22 | 5432 | 6379) {
        return Err(LbError::Validation(format!(
            "listen port {listen_port} is reserved — choose another port (e.g. 9000)"
        )));
    }
    if backends.is_empty() {
        return Err(LbError::Validation(
            "at least one backend is required".into(),
        ));
    }
    let active_backends = backends.iter().filter(|b| !b.backup).count();
    if active_backends == 0 {
        return Err(LbError::Validation(
            "at least one non-backup backend is required".into(),
        ));
    }

    let mut seen = std::collections::HashSet::new();
    for backend in backends {
        if backend.port == 0 {
            return Err(LbError::Validation(format!(
                "backend {}:{} has invalid port 0",
                backend.host, backend.port
            )));
        }
        validate_backend_host(&backend.host)?;
        if backend.port == listen_port
            && (backend.host == "127.0.0.1"
                || backend.host == "localhost"
                || backend.host == "::1"
                || backend.host == "0.0.0.0")
        {
            return Err(LbError::Validation(format!(
                "backend {}:{} cannot match the LB listen port — that would loop",
                backend.host, backend.port
            )));
        }
        let key = format!("{}:{}", backend.host.trim().to_ascii_lowercase(), backend.port);
        if !seen.insert(key) {
            return Err(LbError::Validation(format!(
                "duplicate backend {}:{}",
                backend.host, backend.port
            )));
        }
    }
    Ok(())
}

async fn ensure_listen_port_available(
    connection: &SshConnection,
    listen_port: u16,
    exclude_slug: Option<&str>,
) -> Result<(), LbError> {
    let files = list_lb_files(connection).await?;
    for (path, content) in files {
        let filename = path.rsplit('/').next().unwrap_or("");
        let Some(slug) = filename
            .strip_prefix(LB_FILE_PREFIX)
            .and_then(|rest| rest.strip_suffix(".conf"))
        else {
            continue;
        };
        if exclude_slug.is_some_and(|excluded| excluded == slug) {
            continue;
        }
        let pool = parse_lb_config(slug, &path, &content);
        if pool.listen_port == listen_port {
            return Err(LbError::Validation(format!(
                "listen port {listen_port} is already used by load balancer \"{}\"",
                pool.name
            )));
        }
    }
    Ok(())
}

// ── Tests ──────────────────────────────────────────────────────────────────
#[cfg(test)]
mod tests {
    use super::*;

    fn backend(port: u16) -> LbBackend {
        LbBackend {
            host: "127.0.0.1".to_string(),
            port,
            weight: 1,
            backup: false,
            max_fails: 2,
            fail_timeout_secs: 10,
        }
    }

    fn base_input(algorithm: &str, port: u16, backends: Vec<LbBackend>) -> CreateLbInput {
        CreateLbInput {
            name: "my-app".to_string(),
            listen_port: port,
            algorithm: algorithm.to_string(),
            backends,
            keepalive: 64,
            websocket_enabled: true,
        }
    }

    #[test]
    fn generate_round_robin_config() {
        let input = CreateLbInput {
            name: "my-app".to_string(),
            listen_port: 9000,
            algorithm: "round_robin".to_string(),
            backends: vec![
                LbBackend { weight: 1, ..backend(3000) },
                LbBackend { weight: 2, ..backend(3001) },
            ],
            keepalive: 64,
            websocket_enabled: true,
        };
        let config = generate_lb_config("my-app", &input).unwrap();
        assert!(config.contains("upstream mesh_lb_my_app"));
        assert!(config.contains("listen 9000;"));
        assert!(config.contains("listen [::]:9000;"));
        assert!(config.contains("server 127.0.0.1:3000 weight=1"));
        assert!(config.contains("server 127.0.0.1:3001 weight=2"));
        assert!(config.contains("proxy_next_upstream"));
        assert!(config.contains("/__mesh_health"));
        assert!(config.contains("http_upgrade"));
        assert!(config.contains("access_log /var/log/nginx/mesh-lb-my-app.access.log"));
        assert!(!config.contains("least_conn"));
        assert!(!config.contains("ip_hash"));
    }

    #[test]
    fn generate_least_conn_config() {
        let input = base_input("least_conn", 8080, vec![LbBackend {
            max_fails: 2,
            fail_timeout_secs: 20,
            ..backend(4000)
        }]);
        let config = generate_lb_config("api", &input).unwrap();
        assert!(config.contains("least_conn;"));
        assert!(config.contains("listen 8080;"));
        assert!(config.contains("proxy_next_upstream_tries 3"));
    }

    #[test]
    fn config_never_touches_proxy_files() {
        let input = base_input("ip_hash", 9999, vec![backend(5000)]);
        let config = generate_lb_config("safe", &input).unwrap();
        // Comment may mention Proxy isolation; generated directives must not target those paths.
        assert!(!config.contains("include /etc/nginx/sites-available"));
        assert!(!config.contains("sites-enabled"));
        assert!(config.contains("mesh_lb_safe"));
        assert!(config.contains("listen 9999;"));
    }

    #[test]
    fn websocket_disabled_uses_empty_connection() {
        let mut input = base_input("round_robin", 9000, vec![backend(3000)]);
        input.websocket_enabled = false;
        let config = generate_lb_config("plain", &input).unwrap();
        assert!(config.contains("Connection \"\""));
        assert!(!config.contains("map $http_upgrade"));
    }

    #[test]
    fn slugify_sanitises_names() {
        assert_eq!(slugify("My App!"), "my-app");
        assert_eq!(slugify("  hello world  "), "hello-world");
        assert_eq!(slugify("api-v2"), "api-v2");
        assert_eq!(slugify("!!!"), "lb");
    }

    #[test]
    fn upstream_ident_replaces_hyphens() {
        assert_eq!(upstream_ident("my-app"), "my_app");
    }

    #[test]
    fn parse_backend_line_round_trip() {
        let line = "server 127.0.0.1:3000 weight=2 max_fails=5 fail_timeout=45s;";
        let b = parse_backend_line(line).unwrap();
        assert_eq!(b.host, "127.0.0.1");
        assert_eq!(b.port, 3000);
        assert_eq!(b.weight, 2);
        assert_eq!(b.max_fails, 5);
        assert_eq!(b.fail_timeout_secs, 45);
        assert!(!b.backup);
    }

    #[test]
    fn parse_backend_backup_flag() {
        let line = "server 10.0.0.1:5000 weight=1 max_fails=1 fail_timeout=10s backup;";
        let b = parse_backend_line(line).unwrap();
        assert!(b.backup);
        assert_eq!(b.host, "10.0.0.1");
        assert_eq!(b.port, 5000);
    }

    #[test]
    fn validate_rejects_privileged_port() {
        let backends = vec![backend(3000)];
        let err = validate_input("lb", 80, &backends).unwrap_err();
        assert!(err.to_string().contains("1024") || err.to_string().contains("reserved"));
    }

    #[test]
    fn validate_rejects_listen_backend_loop() {
        let err = validate_input("lb", 9000, &[backend(9000)]).unwrap_err();
        assert!(err.to_string().contains("loop"));
    }

    #[test]
    fn validate_rejects_duplicate_backends() {
        let err = validate_input("lb", 9000, &[backend(3000), backend(3000)]).unwrap_err();
        assert!(err.to_string().contains("duplicate"));
    }

    #[test]
    fn validate_rejects_all_backup() {
        let err = validate_input(
            "lb",
            9000,
            &[LbBackend {
                backup: true,
                ..backend(3000)
            }],
        )
        .unwrap_err();
        assert!(err.to_string().contains("non-backup"));
    }

    #[test]
    fn validate_rejects_empty_name() {
        let err = validate_input("", 8080, &[backend(3000)]).unwrap_err();
        assert!(err.to_string().contains("name"));
    }

    #[test]
    fn count_port_hits_counts_either_side() {
        let rows = vec![
            ("127.0.0.1".into(), 9000u16, "203.0.113.1".into(), 55555u16),
            ("127.0.0.1".into(), 41234u16, "127.0.0.1".into(), 3000u16),
        ];
        assert_eq!(count_port_hits(&rows, 9000), 1);
        assert_eq!(count_backend_hits(&rows, "127.0.0.1", 3000), 1);
        assert_eq!(count_backend_hits(&rows, "127.0.0.1", 3001), 0);
    }
}
