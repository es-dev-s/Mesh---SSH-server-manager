use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use parking_lot::RwLock;
use tauri::{AppHandle, Emitter};
use tokio::time::sleep;

use crate::store::AppStore;

use super::collector::collect_metrics;
use super::config::{ConfigError, SshConfig};
use super::connection::SshConnection;
use super::explorer;
use super::pm2::collect_pm2;
use super::profiles::{self, SaveSshProfileInput, SshProfileListItem, SshProfileRecord};
use super::proxy::{self, ProxyError};
use super::deploy::{self, DeployError, PullDeployOptions};
use super::auto_pull::{self, AutoPullConfig, AutoPullSetup, SaveAutoPullInput};
use super::backup::{self, BackupError};
use super::apps::{self, AppsError};
use super::load_balancer::{self, LbError};
use super::transfer::{self, TransferError};
use super::provision::{self, ProvisionError};
use super::database::{self, DatabaseScanError};
use super::db_projects::{self, DbProjectError};
use super::session::{SessionController, SessionError};
use super::types::{ConnectionState, RemoteEntry, SshSnapshot};

pub struct SshService {
    config: Arc<RwLock<Option<SshConfig>>>,
    config_epoch: Arc<AtomicU64>,
    snapshot: Arc<RwLock<SshSnapshot>>,
    pub session: Arc<SessionController>,
}

impl SshService {
    pub fn new() -> Self {
        Self {
            config: Arc::new(RwLock::new(None)),
            config_epoch: Arc::new(AtomicU64::new(0)),
            snapshot: Arc::new(RwLock::new(SshSnapshot::misconfigured(
                "SSH service is initializing".into(),
            ))),
            session: Arc::new(SessionController::new()),
        }
    }

    pub fn snapshot(&self) -> SshSnapshot {
        self.snapshot.read().clone()
    }

    fn current_config(&self) -> Option<SshConfig> {
        self.config.read().clone()
    }

    fn config_changed(&self, epoch: u64) -> bool {
        self.config_epoch.load(Ordering::SeqCst) != epoch
    }

    fn dns_ip(&self) -> Result<String, ProxyError> {
        self.current_config()
            .map(|config| config.dns_ip.clone())
            .ok_or_else(|| ProxyError::Operation("SSH is not configured".into()))
    }

    fn proxy_settings(&self) -> Result<(String, String, String), ProxyError> {
        let config = self
            .current_config()
            .ok_or_else(|| ProxyError::Operation("SSH is not configured".into()))?;
        Ok((
            config.dns_ip.clone(),
            config.host.clone(),
            config.proxy_base_domain.clone(),
        ))
    }

    pub async fn list_directory(&self, path: &str) -> Result<Vec<RemoteEntry>, SessionError> {
        let result = self
            .session
            .with_connection(|connection| async move {
                explorer::list_directory(&connection, path)
                    .await
                    .map_err(SessionError::Explorer)
            })
            .await;
        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn resolve_remote_home(&self) -> Result<String, SessionError> {
        let result = self
            .session
            .with_connection(|connection| async move {
                explorer::resolve_home(&connection)
                    .await
                    .map_err(SessionError::Explorer)
            })
            .await;
        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn create_remote_directory(&self, path: &str) -> Result<(), SessionError> {
        let path = path.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                explorer::create_directory(&connection, &path)
                    .await
                    .map_err(SessionError::Explorer)
            })
            .await;
        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn create_remote_file(&self, path: &str) -> Result<(), SessionError> {
        let path = path.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                explorer::create_file(&connection, &path)
                    .await
                    .map_err(SessionError::Explorer)
            })
            .await;
        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn list_nginx_proxies(
        &self,
    ) -> Result<proxy::NginxProxyOverview, ProxyError> {
        let (dns_ip, server_host, base_domain) = self.proxy_settings()?;
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::collect_overview(&connection, &dns_ip, &server_host, &base_domain)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn stage_nginx_proxy(
        &self,
        domain: &str,
        port: u16,
        websocket_enabled: bool,
    ) -> Result<proxy::StageProxyResult, ProxyError> {
        let (dns_ip, server_host, base_domain) = self.proxy_settings()?;
        let domain = domain.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::stage_proxy(
                    &connection,
                    &dns_ip,
                    &server_host,
                    &base_domain,
                    &domain,
                    port,
                    websocket_enabled,
                )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn create_nginx_proxy(
        &self,
        domain: &str,
        port: u16,
        websocket_enabled: bool,
    ) -> Result<proxy::CreateProxyResult, ProxyError> {
        let (dns_ip, server_host, base_domain) = self.proxy_settings()?;
        let domain = domain.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::create_proxy(
                    &connection,
                    &dns_ip,
                    &server_host,
                    &base_domain,
                    &domain,
                    port,
                    websocket_enabled,
                )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn check_dns_resolution(
        &self,
        domain: &str,
        expected_ip: &str,
    ) -> Result<proxy::DnsCheckResult, ProxyError> {
        let domain = domain.to_string();
        let expected_ip = expected_ip.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::check_dns(&connection, &domain, &expected_ip)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn reload_nginx(&self) -> Result<proxy::NginxReloadResult, ProxyError> {
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::reload_nginx(&connection)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    fn server_host(&self) -> Result<String, DeployError> {
        self.current_config()
            .map(|config| config.host.clone())
            .ok_or_else(|| DeployError::Operation("SSH is not configured".into()))
    }

    fn server_host_for_provision(&self) -> Result<String, ProvisionError> {
        self.current_config()
            .map(|config| config.host.clone())
            .ok_or_else(|| ProvisionError::Operation("SSH is not configured".into()))
    }

    fn dns_ip_for_provision(&self) -> Result<String, ProvisionError> {
        self.current_config()
            .map(|config| config.dns_ip.clone())
            .ok_or_else(|| ProvisionError::Operation("SSH is not configured".into()))
    }

    pub async fn list_deployments(&self) -> Result<deploy::DeployOverview, DeployError> {
        let server_host = self.server_host()?;
        let result = self
            .session
            .with_connection(|connection| async move {
                deploy::list_deployments(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn run_deploy(
        &self,
        app: &AppHandle,
        store: &AppStore,
        repo_url: &str,
        install_command: Option<&str>,
        build_command: Option<&str>,
        start_command: &str,
        app_name: Option<&str>,
        project_root: Option<&str>,
        workspace_project_id: Option<&str>,
        env_content: Option<&str>,
    ) -> Result<deploy::DeployResult, DeployError> {
        let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
            chunk: "— Deploy started —".into(),
            stderr: false,
        });
        let raw_env = env_content
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let resolved_env = db_projects::resolve_deploy_env_content(
            store,
            workspace_project_id,
            raw_env.as_deref(),
        )
        .map_err(DeployError::Operation)?;
        let server_host = self.server_host()?;
        let repo_url = repo_url.to_string();
        let start_command = start_command.to_string();
        let app_name = app_name.map(str::to_string);
        let install_command = install_command.map(str::to_string);
        let build_command = build_command.map(str::to_string);
        let project_root = project_root.map(str::to_string);
        let app = app.clone();

        let result = self
            .session
            .with_connection(|connection| {
                let app = app.clone();
                async move {
                    let emitter = Arc::new(Mutex::new(DeployLogEmitter::new(app)));
                    let on_log = {
                        let emitter = emitter.clone();
                        Arc::new(move |chunk: String, stderr: bool| {
                            if let Ok(mut guard) = emitter.lock() {
                                guard.push(&chunk, stderr);
                            }
                        }) as Arc<dyn Fn(String, bool) + Send + Sync>
                    };
                    deploy::run_deploy(
                        &connection,
                        &server_host,
                        &repo_url,
                        install_command.as_deref(),
                        build_command.as_deref(),
                        &start_command,
                        app_name.as_deref(),
                        project_root.as_deref(),
                        raw_env.as_deref(),
                        resolved_env.as_deref(),
                        Some(on_log),
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
                }
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn run_deploy_from_local(
        &self,
        app: &AppHandle,
        store: &AppStore,
        local_path: &str,
        source_type: &str,
        install_command: Option<&str>,
        build_command: Option<&str>,
        start_command: &str,
        app_name: Option<&str>,
        project_root: Option<&str>,
        workspace_project_id: Option<&str>,
        env_content: Option<&str>,
    ) -> Result<deploy::DeployResult, DeployError> {
        use super::upload;

        let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
            chunk: "— Packaging local codebase —".into(),
            stderr: false,
        });

        let raw_env = env_content
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let resolved_env = db_projects::resolve_deploy_env_content(
            store,
            workspace_project_id,
            raw_env.as_deref(),
        )
        .map_err(DeployError::Operation)?;

        let local_dir = upload::validate_local_directory(local_path)
            .map_err(|error| DeployError::Operation(error.to_string()))?;
        let archive = upload::pack_directory(&local_dir)
            .map_err(|error| DeployError::Operation(error.to_string()))?;

        let server_host = self.server_host()?;
        let local_label = local_path.to_string();
        let source_type = source_type.to_string();
        let start_command = start_command.to_string();
        let app_name = app_name.map(str::to_string);
        let install_command = install_command.map(str::to_string);
        let build_command = build_command.map(str::to_string);
        let project_root = project_root.map(str::to_string);
        let app = app.clone();

        let result = self
            .session
            .with_connection(|connection| {
                let app = app.clone();
                let archive = archive.clone();
                async move {
                    let remote_archive = format!(
                        "/tmp/mesh-upload-{}.tar.gz",
                        uuid::Uuid::new_v4()
                    );

                    let upload_progress = {
                        let app = app.clone();
                        Arc::new(move |progress: upload::DeployUploadProgress| {
                            let _ = app.emit(upload::DEPLOY_UPLOAD_PROGRESS_EVENT, progress);
                        }) as Arc<dyn Fn(upload::DeployUploadProgress) + Send + Sync>
                    };

                    if let Err(error) = upload::upload_file_with_progress(
                        &connection,
                        &archive,
                        &remote_archive,
                        Some(upload_progress),
                    )
                    .await
                    {
                        upload::cleanup_archive(&archive);
                        return Err(SessionError::Operation(error.to_string()));
                    }
                    upload::cleanup_archive(&archive);

                    let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
                        chunk: "— Upload complete — starting build —".into(),
                        stderr: false,
                    });

                    let emitter = Arc::new(Mutex::new(DeployLogEmitter::new(app.clone())));
                    let on_log = {
                        let emitter = emitter.clone();
                        Arc::new(move |chunk: String, stderr: bool| {
                            if let Ok(mut guard) = emitter.lock() {
                                guard.push(&chunk, stderr);
                            }
                        }) as Arc<dyn Fn(String, bool) + Send + Sync>
                    };

                    deploy::run_deploy_from_upload(
                        &connection,
                        &server_host,
                        &remote_archive,
                        &local_label,
                        &source_type,
                        install_command.as_deref(),
                        build_command.as_deref(),
                        &start_command,
                        app_name.as_deref(),
                        project_root.as_deref(),
                        raw_env.as_deref(),
                        resolved_env.as_deref(),
                        Some(on_log),
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
                }
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn run_deploy_from_server_path(
        &self,
        app: &AppHandle,
        store: &AppStore,
        server_path: &str,
        install_command: Option<&str>,
        build_command: Option<&str>,
        start_command: &str,
        app_name: Option<&str>,
        project_root: Option<&str>,
        workspace_project_id: Option<&str>,
        env_content: Option<&str>,
    ) -> Result<deploy::DeployResult, DeployError> {
        let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
            chunk: "— Deploy from server folder —".into(),
            stderr: false,
        });
        let raw_env = env_content
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string);
        let resolved_env = db_projects::resolve_deploy_env_content(
            store,
            workspace_project_id,
            raw_env.as_deref(),
        )
        .map_err(DeployError::Operation)?;
        let server_host = self.server_host()?;
        let server_path = server_path.to_string();
        let start_command = start_command.to_string();
        let app_name = app_name.map(str::to_string);
        let install_command = install_command.map(str::to_string);
        let build_command = build_command.map(str::to_string);
        let project_root = project_root.map(str::to_string);
        let app = app.clone();

        let result = self
            .session
            .with_connection(|connection| {
                let app = app.clone();
                async move {
                    let emitter = Arc::new(Mutex::new(DeployLogEmitter::new(app)));
                    let on_log = {
                        let emitter = emitter.clone();
                        Arc::new(move |chunk: String, stderr: bool| {
                            if let Ok(mut guard) = emitter.lock() {
                                guard.push(&chunk, stderr);
                            }
                        }) as Arc<dyn Fn(String, bool) + Send + Sync>
                    };
                    deploy::run_deploy_from_server_path(
                        &connection,
                        &server_host,
                        &server_path,
                        install_command.as_deref(),
                        build_command.as_deref(),
                        &start_command,
                        app_name.as_deref(),
                        project_root.as_deref(),
                        raw_env.as_deref(),
                        resolved_env.as_deref(),
                        Some(on_log),
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
                }
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn read_deploy_env(&self, app_name: &str) -> Result<String, DeployError> {
        let app_name = app_name.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                deploy::read_deploy_env(&connection, &app_name)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn pull_deploy(
        &self,
        app: &AppHandle,
        store: &AppStore,
        app_name: &str,
        workspace_project_id: Option<&str>,
    ) -> Result<deploy::DeployResult, DeployError> {
        let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
            chunk: "— Pull & redeploy started —".into(),
            stderr: false,
        });
        let server_host = self.server_host()?;
        let app_name = app_name.to_string();
        let workspace_project_id = workspace_project_id.map(str::to_string);
        let app = app.clone();
        let store = store;

        let result = self
            .session
            .with_connection(|connection| {
                let app = app.clone();
                let workspace_project_id = workspace_project_id.clone();
                async move {
                    deploy::sync_deploy_env_for_pull(
                        &connection,
                        store,
                        workspace_project_id.as_deref(),
                        &app_name,
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))?;

                    let (install, build, start) = deploy::read_deploy_commands(&connection, &app_name)
                        .await
                        .map_err(|error| SessionError::Operation(error.to_string()))?;
                    let run_install = !install.trim().is_empty();
                    let pull_options = deploy::PullDeployOptions {
                        install_command: if run_install {
                            Some(install)
                        } else {
                            None
                        },
                        build_command: if build.trim().is_empty() {
                            None
                        } else {
                            Some(build)
                        },
                        start_command: if start.trim().is_empty() {
                            None
                        } else {
                            Some(start)
                        },
                        run_install,
                        run_build: true,
                    };

                    let emitter = Arc::new(Mutex::new(DeployLogEmitter::new(app)));
                    let on_log = {
                        let emitter = emitter.clone();
                        Arc::new(move |chunk: String, stderr: bool| {
                            if let Ok(mut guard) = emitter.lock() {
                                guard.push(&chunk, stderr);
                            }
                        }) as Arc<dyn Fn(String, bool) + Send + Sync>
                    };
                    deploy::pull_deploy(
                        &connection,
                        &server_host,
                        &app_name,
                        Some(on_log),
                        Some(pull_options),
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
                }
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn check_github_for_app(
        &self,
        app_name: &str,
    ) -> Result<deploy::GithubCheckResult, DeployError> {
        let app_name = app_name.to_string();
        self.session
            .with_connection(|connection| async move {
                deploy::check_github_for_app(&connection, &app_name)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error)
    }

    pub async fn check_remote_update(
        &self,
        app_name: &str,
    ) -> Result<deploy::RemoteUpdateCheck, DeployError> {
        let app_name = app_name.to_string();
        self.session
            .with_connection(|connection| async move {
                deploy::check_remote_update(&connection, &app_name)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error)
    }

    pub async fn read_deploy_commands(
        &self,
        app_name: &str,
    ) -> Result<(String, String, String), DeployError> {
        let app_name = app_name.to_string();
        self.session
            .with_connection(|connection| async move {
                deploy::read_deploy_commands(&connection, &app_name)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error)
    }

    pub async fn save_deploy_commands(
        &self,
        app_name: &str,
        install_command: Option<&str>,
        build_command: Option<&str>,
        start_command: &str,
    ) -> Result<(), DeployError> {
        let app_name = app_name.to_string();
        let install = install_command.map(str::to_string);
        let build = build_command.map(str::to_string);
        let start = start_command.to_string();
        self.session
            .with_connection(|connection| async move {
                deploy::save_deploy_commands(
                    &connection,
                    &app_name,
                    install.as_deref(),
                    build.as_deref(),
                    &start,
                )
                .await
                .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error)
    }

    pub async fn pull_deploy_with_options(
        &self,
        app: &AppHandle,
        app_name: &str,
        options: PullDeployOptions,
    ) -> Result<deploy::DeployResult, DeployError> {
        let _ = app.emit(deploy::DEPLOY_LOG_EVENT, deploy::DeployLogLine {
            chunk: format!("— Auto-pull for {app_name} —"),
            stderr: false,
        });
        let server_host = self.server_host()?;
        let app_name = app_name.to_string();
        let app = app.clone();

        let result = self
            .session
            .with_connection(|connection| {
                let app = app.clone();
                let options = options.clone();
                async move {
                    let emitter = Arc::new(Mutex::new(DeployLogEmitter::new(app)));
                    let on_log = {
                        let emitter = emitter.clone();
                        Arc::new(move |chunk: String, stderr: bool| {
                            if let Ok(mut guard) = emitter.lock() {
                                guard.push(&chunk, stderr);
                            }
                        }) as Arc<dyn Fn(String, bool) + Send + Sync>
                    };
                    deploy::pull_deploy(
                        &connection,
                        &server_host,
                        &app_name,
                        Some(on_log),
                        Some(options),
                    )
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
                }
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn get_auto_pull_setup(
        &self,
        store: &AppStore,
        app_name: &str,
    ) -> Result<AutoPullSetup, String> {
        let profile_id = profiles::active_profile_id(store)?
            .ok_or_else(|| "Select an SSH profile first".to_string())?;
        let saved = auto_pull::get_config(store, &profile_id, app_name)?;
        let github = self
            .check_github_for_app(app_name)
            .await
            .map_err(|error| error.to_string())?;
        let (server_install, server_build, server_start) = self
            .read_deploy_commands(app_name)
            .await
            .map_err(|error| error.to_string())?;
        Ok(AutoPullSetup {
            config: saved,
            github,
            server_install_command: server_install,
            server_build_command: server_build,
            server_start_command: server_start,
        })
    }

    pub async fn save_auto_pull_config(
        &self,
        store: &AppStore,
        input: SaveAutoPullInput,
    ) -> Result<AutoPullConfig, String> {
        let profile_id = profiles::active_profile_id(store)?
            .ok_or_else(|| "Select an SSH profile first".to_string())?;
        let start = input.start_command.trim();
        if start.is_empty() {
            return Err("Start command is required".into());
        }

        self.save_deploy_commands(
            &input.app_name,
            input.install_command.as_deref(),
            input.build_command.as_deref(),
            start,
        )
        .await
        .map_err(|error| error.to_string())?;

        let existing = auto_pull::get_config(store, &profile_id, &input.app_name)?;
        let config = AutoPullConfig {
            profile_id: profile_id.clone(),
            app_name: input.app_name,
            pm2_name: input.pm2_name,
            install_command: input.install_command.filter(|value| !value.trim().is_empty()),
            build_command: input.build_command.filter(|value| !value.trim().is_empty()),
            start_command: start.to_string(),
            run_install: input.run_install,
            run_build: input.run_build,
            enabled: input.enabled,
            last_remote_sha: existing.and_then(|value| value.last_remote_sha),
        };
        auto_pull::save_config(store, &config)?;
        Ok(config)
    }

    pub async fn delete_auto_pull_config(
        &self,
        store: &AppStore,
        app_name: &str,
    ) -> Result<(), String> {
        let profile_id = profiles::active_profile_id(store)?
            .ok_or_else(|| "Select an SSH profile first".to_string())?;
        auto_pull::delete_config(store, &profile_id, app_name)
    }

    pub async fn scan_server_databases(
        &self,
    ) -> Result<database::DatabaseOverview, DatabaseScanError> {
        let server_host = self
            .server_host()
            .map_err(|error| DatabaseScanError::Operation(error.to_string()))?;
        self.session
            .with_connection(|connection| async move {
                database::scan_databases(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn scan_server_apps(&self) -> Result<apps::ServerAppsOverview, AppsError> {
        let server_host = self
            .server_host()
            .map_err(|error| AppsError::Operation(error.to_string()))?;
        self.session
            .with_connection(|connection| async move {
                apps::scan_server_apps(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_apps_session_error)
    }

    pub async fn install_server_app(
        &self,
        input: apps::InstallServerAppInput,
    ) -> Result<apps::InstallServerAppResult, AppsError> {
        self.session
            .with_connection(|connection| async move {
                apps::install_server_app(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_apps_session_error)
    }

    pub async fn fetch_database_inventory(
        &self,
    ) -> Result<database::DatabaseInventory, DatabaseScanError> {
        let server_host = self
            .server_host()
            .map_err(|error| DatabaseScanError::Operation(error.to_string()))?;
        self.session
            .with_connection(|connection| async move {
                database::fetch_inventory(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn fetch_postgres_project(
        &self,
        store: &AppStore,
        database: &str,
    ) -> Result<database::PostgresProjectDetail, DatabaseScanError> {
        let database = database.to_string();
        let mesh_creds = profiles::active_profile_id(store)
            .map_err(|error| DatabaseScanError::Operation(error.to_string()))?
            .and_then(|profile_id| {
                db_projects::find_by_resource_name(store, &profile_id, &database)
                    .ok()
                    .flatten()
            });
        self.session
            .with_connection(|connection| async move {
                database::fetch_postgres_project(
                    &connection,
                    &database,
                    mesh_creds.as_ref().map(|(user, _)| user.as_str()),
                    mesh_creds.as_ref().map(|(_, pass)| pass.as_str()),
                )
                .await
                .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn fetch_postgres_table_preview(
        &self,
        store: &AppStore,
        database: &str,
        table: &str,
        limit: Option<u32>,
    ) -> Result<database::PostgresTablePreview, DatabaseScanError> {
        let database = database.to_string();
        let table = table.to_string();
        let limit = limit.unwrap_or(20);
        let mesh_creds = profiles::active_profile_id(store)
            .map_err(|error| DatabaseScanError::Operation(error.to_string()))?
            .and_then(|profile_id| {
                db_projects::find_by_resource_name(store, &profile_id, &database)
                    .ok()
                    .flatten()
            });
        self.session
            .with_connection(|connection| async move {
                database::fetch_postgres_table_preview(
                    &connection,
                    &database,
                    &table,
                    limit,
                    mesh_creds.as_ref().map(|(user, _)| user.as_str()),
                    mesh_creds.as_ref().map(|(_, pass)| pass.as_str()),
                )
                .await
                .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn fetch_redis_project(
        &self,
        db_index: u32,
    ) -> Result<database::RedisProject, DatabaseScanError> {
        self.session
            .with_connection(|connection| async move {
                database::fetch_redis_project(&connection, db_index)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn fetch_service_logs(
        &self,
        service_id: &str,
        lines: Option<u32>,
    ) -> Result<database::ServiceLogs, DatabaseScanError> {
        let service_id = service_id.to_string();
        let lines = lines.unwrap_or(80);
        self.session
            .with_connection(|connection| async move {
                database::fetch_service_logs(&connection, &service_id, lines)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_database_session_error)
    }

    pub async fn load_db_projects_workspace(
        &self,
        store: &AppStore,
        workspace_project_id: Option<&str>,
        canvas_db_project_ids: Option<&[String]>,
    ) -> Result<db_projects::DbProjectsWorkspace, DbProjectError> {
        let server_host = self
            .server_host()
            .map_err(|error| DbProjectError::Operation(error.to_string()))?;
        let store = store.clone();
        let workspace_project_id = workspace_project_id.map(str::to_string);
        let canvas_db_project_ids = canvas_db_project_ids.map(|ids| ids.to_vec());
        self.session
            .with_connection(|connection| async move {
                db_projects::load_workspace(
                    &store,
                    &connection,
                    &server_host,
                    workspace_project_id.as_deref(),
                    canvas_db_project_ids.as_deref(),
                )
                .await
                .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub fn claim_db_projects_for_workspace(
        &self,
        store: &AppStore,
        input: db_projects::ClaimDbProjectsInput,
    ) -> Result<u32, String> {
        db_projects::claim_projects_for_workspace(store, &input)
    }

    pub fn get_db_project(
        &self,
        store: &AppStore,
        id: &str,
    ) -> Result<db_projects::DbProjectDetail, String> {
        db_projects::get_detail(store, id)
    }

    pub fn update_db_project_layout(
        &self,
        store: &AppStore,
        input: db_projects::UpdateDbProjectLayoutInput,
    ) -> Result<(), String> {
        db_projects::update_layout(store, input)
    }

    pub async fn create_db_project(
        &self,
        store: &AppStore,
        input: db_projects::CreateDbProjectInput,
    ) -> Result<db_projects::DbProjectDetail, DbProjectError> {
        let server_host = self
            .server_host()
            .map_err(|error| DbProjectError::Operation(error.to_string()))?;
        let store = store.clone();
        self.session
            .with_connection(|connection| async move {
                db_projects::create_project(&store, &connection, &server_host, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub async fn discover_mesh_db_resources(
        &self,
        store: &AppStore,
    ) -> Result<db_projects::DiscoverMeshDbResourcesResult, DbProjectError> {
        let server_host = self
            .server_host()
            .map_err(|error| DbProjectError::Operation(error.to_string()))?;
        let store = store.clone();
        self.session
            .with_connection(|connection| async move {
                db_projects::discover_mesh_resources(&store, &connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub async fn import_db_project(
        &self,
        store: &AppStore,
        input: db_projects::ImportDbProjectInput,
    ) -> Result<db_projects::DbProjectDetail, DbProjectError> {
        let server_host = self
            .server_host()
            .map_err(|error| DbProjectError::Operation(error.to_string()))?;
        let store = store.clone();
        self.session
            .with_connection(|connection| async move {
                db_projects::import_existing_project(&store, &connection, &server_host, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub async fn delete_db_project(
        &self,
        store: &AppStore,
        input: db_projects::DeleteDbProjectInput,
    ) -> Result<db_projects::DeleteDbProjectResult, DbProjectError> {
        let store = store.clone();
        self.session
            .with_connection(|connection| async move {
                db_projects::delete_project(&store, &connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub fn workspace_db_direct_urls(
        &self,
        store: &AppStore,
        workspace_project_id: &str,
    ) -> Result<db_projects::WorkspaceDbDirectUrls, String> {
        db_projects::workspace_db_direct_urls(store, workspace_project_id)
    }

    pub async fn configure_db_remote_access(
        &self,
        sudo_password: Option<&str>,
    ) -> Result<db_projects::ConfigureRemoteAccessResult, DbProjectError> {
        let sudo_password = sudo_password.map(str::to_string);
        self.session
            .with_connection(|connection| async move {
                db_projects::configure_remote_access(&connection, sudo_password.as_deref())
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_db_project_session_error)
    }

    pub async fn list_db_backups(&self) -> Result<backup::BackupListResult, BackupError> {
        let server_host = self
            .server_host()
            .map_err(|error| BackupError::Operation(error.to_string()))?;
        self.session
            .with_connection(|connection| async move {
                backup::list_backups(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_backup_session_error)
    }

    pub async fn create_db_backup(
        &self,
        input: backup::CreateDbBackupInput,
    ) -> Result<backup::BackupOperationResult, BackupError> {
        self.session
            .with_connection(|connection| async move {
                backup::create_backup(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_backup_session_error)
    }

    pub async fn restore_db_backup(
        &self,
        input: backup::RestoreDbBackupInput,
    ) -> Result<backup::BackupOperationResult, BackupError> {
        self.session
            .with_connection(|connection| async move {
                backup::restore_backup(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_backup_session_error)
    }

    pub async fn migrate_postgresql(
        &self,
        input: backup::MigratePostgresInput,
    ) -> Result<backup::BackupOperationResult, BackupError> {
        self.session
            .with_connection(|connection| async move {
                backup::migrate_postgresql(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_backup_session_error)
    }

    pub async fn migrate_postgresql_from_url(
        &self,
        store: &AppStore,
        input: backup::MigratePostgresFromUrlInput,
    ) -> Result<backup::BackupOperationResult, BackupError> {
        let store = store.clone();
        self.session
            .with_connection(|connection| async move {
                backup::migrate_postgresql_from_url(&store, &connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_backup_session_error)
    }

    pub async fn remove_deployment(
        &self,
        app_name: &str,
    ) -> Result<deploy::RemoveDeployResult, DeployError> {
        let app_name = app_name.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                deploy::remove_deployment(&connection, &app_name)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_deploy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn remove_nginx_proxy(
        &self,
        domain: &str,
    ) -> Result<proxy::RemoveProxyResult, ProxyError> {
        let domain = domain.to_string();
        let result = self
            .session
            .with_connection(|connection| async move {
                proxy::remove_proxy(&connection, &domain)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_proxy_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn export_server_manifest(
        &self,
    ) -> Result<provision::ServerManifest, ProvisionError> {
        let server_host = self.server_host_for_provision()?;
        let dns_ip = self.dns_ip_for_provision()?;
        let result = self
            .session
            .with_connection(|connection| async move {
                provision::export_server_manifest(&connection, &server_host, &dns_ip)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_provision_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub async fn full_config_server(
        &self,
        manifest: Option<provision::ServerManifest>,
        replay_manifest: bool,
        sudo_password: Option<String>,
    ) -> Result<provision::ProvisionResult, ProvisionError> {
        let server_host = self.server_host_for_provision()?;
        let dns_ip = self.dns_ip_for_provision()?;
        let sudo_password = sudo_password
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let result = self
            .session
            .with_connection(|connection| async move {
                provision::full_config_server(
                    &connection,
                    &server_host,
                    &dns_ip,
                    manifest.as_ref(),
                    replay_manifest,
                    sudo_password.as_deref(),
                )
                .await
                .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_provision_session_error);

        if result.is_ok() {
            self.session.reset_probe_failure_streak();
        }
        result
    }

    pub fn initialize_from_store(&self, store: &AppStore) {
        match profiles::active_ssh_config(store) {
            Ok(config) => {
                *self.config.write() = Some(config.clone());
                let snapshot = SshSnapshot::disconnected(&config, None);
                *self.snapshot.write() = snapshot;
            }
            Err(error) => {
                *self.config.write() = None;
                *self.snapshot.write() = SshSnapshot::misconfigured(error);
            }
        }
    }

    pub async fn list_ssh_profiles(&self, store: &AppStore) -> Result<Vec<SshProfileListItem>, String> {
        profiles::list_profiles(store)
    }

    pub async fn get_ssh_profile(&self, store: &AppStore, id: &str) -> Result<SshProfileRecord, String> {
        profiles::get_profile(store, id)
    }

    pub async fn save_ssh_profile(
        &self,
        store: &AppStore,
        input: SaveSshProfileInput,
        app: &AppHandle,
    ) -> Result<SshProfileRecord, String> {
        let was_active = profiles::active_profile_id(store)?
            .as_deref()
            == input.id.as_deref();
        let set_active = input.set_active.unwrap_or(false);
        let profile = profiles::save_profile(store, input)?;
        if set_active || was_active {
            self.apply_config_from_store(store, app).await?;
        }
        Ok(profile)
    }

    pub async fn delete_ssh_profile(
        &self,
        store: &AppStore,
        id: &str,
        app: &AppHandle,
    ) -> Result<(), String> {
        profiles::delete_profile(store, id)?;
        self.apply_config_from_store(store, app).await
    }

    pub async fn set_active_ssh_profile(
        &self,
        store: &AppStore,
        profile_id: &str,
        app: &AppHandle,
    ) -> Result<SshSnapshot, String> {
        profiles::set_active_profile(store, profile_id)?;
        self.apply_config_from_store(store, app).await?;
        Ok(self.snapshot())
    }

    async fn apply_config_from_store(&self, store: &AppStore, app: &AppHandle) -> Result<(), String> {
        match profiles::active_ssh_config(store) {
            Ok(config) => {
                *self.config.write() = Some(config.clone());
                self.config_epoch.fetch_add(1, Ordering::SeqCst);
                self.session.teardown("profile_switch").await;
                let snapshot = SshSnapshot::disconnected(&config, None);
                *self.snapshot.write() = snapshot.clone();
                self.session.publish(&self.snapshot, app, snapshot);
                Ok(())
            }
            Err(error) => {
                *self.config.write() = None;
                self.config_epoch.fetch_add(1, Ordering::SeqCst);
                self.session.teardown("profile_removed").await;
                let snapshot = SshSnapshot::misconfigured(error);
                *self.snapshot.write() = snapshot.clone();
                self.session.publish(&self.snapshot, app, snapshot);
                Ok(())
            }
        }
    }

    pub async fn open_session_channel(
        &self,
    ) -> Result<russh::Channel<russh::client::Msg>, SessionError> {
        self.session
            .with_connection(|connection| async move {
                connection
                    .open_channel()
                    .await
                    .map_err(SessionError::Command)
            })
            .await
    }

    /// Connection lifecycle:
    /// 1. Connect + authenticate (new TCP session)
    /// 2. Collect metrics (command failures do NOT tear down the session)
    /// 3. Monitor loop — russh keepalive is primary transport liveness; metrics probes
    ///    use a consecutive-failure threshold before teardown (transient channel-open
    ///    failures must not kill long-lived PTY tabs).
    pub async fn run_monitor(self: Arc<Self>, app: AppHandle) {
        loop {
            let config = self.current_config();
            let Some(config) = config else {
                self.session.publish(&self.snapshot, &app, self.snapshot());
                sleep(Duration::from_secs(2)).await;
                continue;
            };

            let epoch = self.config_epoch.load(Ordering::SeqCst);
            let mut retry_delay = config.initial_retry_ms;
            let mut reconnect_attempts = 0u32;

            'connect: loop {
                if self.config_changed(epoch) {
                    self.session.teardown("profile_switch").await;
                    break 'connect;
                }

            self.publish_state(
                &app,
                ConnectionState::Connecting,
                None,
                Some("Opening secure channel to remote device…".into()),
                reconnect_attempts,
            );

            match SshConnection::connect(&config).await {
                Ok(connection) => {
                    self.session.reset_probe_failure_streak();
                    self.session.next_session_id();
                    self.session.register(Arc::new(connection)).await;

                    reconnect_attempts = 0;
                    retry_delay = config.initial_retry_ms;

                    self.publish_state(
                        &app,
                        ConnectionState::Connecting,
                        None,
                        Some("Session established — collecting device metrics…".into()),
                        0,
                    );

                    match self.refresh_metrics(&config, &app).await {
                        Ok(()) => {
                            self.session.reset_probe_failure_streak();
                        }
                        Err(error) if error.is_fatal_transport_error() => {
                            self.session
                                .teardown(&format!("initial_metrics_refresh_fatal: {error}"))
                                .await;
                            reconnect_attempts = reconnect_attempts.saturating_add(1);
                            self.publish_state(
                                &app,
                                ConnectionState::Reconnecting,
                                Some(error.to_string()),
                                Some(format!(
                                    "Connection lost — retrying in {}s",
                                    retry_delay / 1000
                                )),
                                reconnect_attempts,
                            );
                            sleep(Duration::from_millis(retry_delay)).await;
                            retry_delay = next_retry_delay(retry_delay, config.max_retry_ms);
                            continue;
                        }
                        Err(error) if error.is_probe_channel_failure() => {
                            let streak = self.session.record_probe_failure();
                            log::warn!(
                                "initial metrics probe channel failure {streak}/{}: {error} — session kept alive",
                                config.probe_failure_threshold
                            );
                            if streak >= 2 {
                                self.session.signal_transport_recover();
                            }
                            self.session.publish_mut(&self.snapshot, &app, |snapshot| {
                                snapshot.state = ConnectionState::Connected;
                                snapshot.last_error = None;
                                snapshot.status_message =
                                    Some("Live session — connected".into());
                                snapshot.last_updated_at = Some(unix_timestamp());
                            });
                        }
                        Err(error) if error.is_transport_error() => {
                            self.session
                                .teardown(&format!("initial_metrics_refresh: {error}"))
                                .await;
                            reconnect_attempts = reconnect_attempts.saturating_add(1);
                            self.publish_state(
                                &app,
                                ConnectionState::Reconnecting,
                                Some(error.to_string()),
                                Some(format!(
                                    "Connection lost — retrying in {}s",
                                    retry_delay / 1000
                                )),
                                reconnect_attempts,
                            );
                            sleep(Duration::from_millis(retry_delay)).await;
                            retry_delay = next_retry_delay(retry_delay, config.max_retry_ms);
                            continue;
                        }
                        Err(error) => {
                            // Command/parse failures: stay connected, surface the error in snapshot.
                            self.publish_state(
                                &app,
                                ConnectionState::Connected,
                                Some(error.to_string()),
                                Some(
                                    "Live session — metrics temporarily unavailable".into(),
                                ),
                                0,
                            );
                        }
                    }

                    if !self.session.is_active().await {
                        sleep(Duration::from_millis(retry_delay)).await;
                        retry_delay = next_retry_delay(retry_delay, config.max_retry_ms);
                        continue;
                    }

                    self.publish_state(
                        &app,
                        ConnectionState::Connected,
                        None,
                        Some("Live session — monitoring device health".into()),
                        0,
                    );

                    let stats_every_ticks =
                        (config.stats_interval_secs / config.health_interval_secs).max(1);
                    let mut ticks_since_stats = 0u64;
                    let probe_threshold = config.probe_failure_threshold;

                    loop {
                        // Primary transport liveness: russh keepalive (15s interval, max 5 misses).
                        // No exec-based health probe — it opens an extra channel every tick and
                        // was tearing down live sessions on transient ConnectFailed under load.
                        sleep(Duration::from_secs(config.health_interval_secs)).await;

                        if self.config_changed(epoch) {
                            self.session.teardown("profile_switch").await;
                            break;
                        }

                        if !self.session.is_active().await {
                            break;
                        }

                        if self.session.take_transport_recover() {
                            let pty_count = self.session.list_pty_ids().await.len();
                            if pty_count == 0 {
                                log::warn!(
                                    "ssh session recover — recycling transport to clear stale channels"
                                );
                                self.session
                                    .teardown("channel_pool_recover")
                                    .await;
                                break;
                            }
                            log::debug!(
                                "transport recover deferred — {pty_count} active PTY channel(s)"
                            );
                        }

                        ticks_since_stats = ticks_since_stats.saturating_add(1);
                        if ticks_since_stats >= stats_every_ticks {
                            ticks_since_stats = 0;

                            let pty_count = self.session.list_pty_ids().await.len();
                            let free_slots = self.session.available_exec_slots();
                            // Under load, skip metrics so terminals/deploys keep channel budget.
                            if pty_count > 0 || free_slots == 0 {
                                log::debug!(
                                    "metrics refresh skipped — pty={pty_count} free_exec_slots={free_slots}"
                                );
                                self.session.publish_mut(&self.snapshot, &app, |snapshot| {
                                    if snapshot.state == ConnectionState::Connected {
                                        snapshot.last_error = None;
                                        snapshot.status_message = if pty_count > 0 {
                                            Some(format!(
                                                "Live session — {pty_count} terminal(s) active"
                                            ))
                                        } else {
                                            Some("Live session — channel pool busy".into())
                                        };
                                        snapshot.last_updated_at = Some(unix_timestamp());
                                    }
                                });
                                continue;
                            }

                            match self.refresh_metrics(&config, &app).await {
                                Ok(()) => {
                                    self.session.reset_probe_failure_streak();
                                }
                                Err(error) if error.is_fatal_transport_error() => {
                                    reconnect_attempts = reconnect_attempts.saturating_add(1);
                                    self.publish_state(
                                        &app,
                                        ConnectionState::Reconnecting,
                                        Some(error.to_string()),
                                        Some("Connection dropped — re-establishing session…".into()),
                                        reconnect_attempts,
                                    );
                                    self.session
                                        .teardown(&format!("metrics_refresh_fatal: {error}"))
                                        .await;
                                    break;
                                }
                                Err(error) if error.is_probe_channel_failure() => {
                                    let streak = self.session.record_probe_failure();
                                    log::warn!(
                                        "metrics probe channel failure {streak}/{probe_threshold}: {error}"
                                    );
                                    if streak >= 2 {
                                        self.session.signal_transport_recover();
                                    }
                                    publish_metrics_degraded(
                                        &self.session,
                                        &self.snapshot,
                                        &app,
                                    )
                                    .await;

                                    if streak >= probe_threshold {
                                        reconnect_attempts =
                                            reconnect_attempts.saturating_add(1);
                                        self.publish_state(
                                            &app,
                                            ConnectionState::Reconnecting,
                                            Some(format!(
                                                "Metrics probe failed {streak} times: {error}"
                                            )),
                                            Some(
                                                "Connection dropped — re-establishing session…"
                                                    .into(),
                                            ),
                                            reconnect_attempts,
                                        );
                                        self.session.teardown(&format!(
                                            "metrics_probe_streak_{streak}: {error}"
                                        )).await;
                                        break;
                                    }
                                }
                                Err(error) if error.is_transport_error() => {
                                    let streak = self.session.record_probe_failure();
                                    log::warn!(
                                        "metrics transport error {streak}/{probe_threshold}: {error}"
                                    );
                                    if streak >= 2 {
                                        self.session.signal_transport_recover();
                                    }
                                    if streak >= probe_threshold {
                                        reconnect_attempts =
                                            reconnect_attempts.saturating_add(1);
                                        self.publish_state(
                                            &app,
                                            ConnectionState::Reconnecting,
                                            Some(error.to_string()),
                                            Some(
                                                "Connection dropped — re-establishing session…"
                                                    .into(),
                                            ),
                                            reconnect_attempts,
                                        );
                                        self.session
                                            .teardown(&format!(
                                                "metrics_transport_streak_{streak}: {error}"
                                            ))
                                            .await;
                                        break;
                                    }

                                    publish_metrics_degraded(
                                        &self.session,
                                        &self.snapshot,
                                        &app,
                                    )
                                    .await;
                                }
                                Err(error) => {
                                    self.session.publish_mut(&self.snapshot, &app, |snapshot| {
                                        snapshot.last_error =
                                            Some(format!("Metrics refresh warning: {error}"));
                                        snapshot.last_updated_at = Some(unix_timestamp());
                                    });
                                }
                            }
                        }
                    }
                }
                Err(error) => {
                    reconnect_attempts = reconnect_attempts.saturating_add(1);
                    self.publish_state(
                        &app,
                        ConnectionState::Reconnecting,
                        Some(error.to_string()),
                        Some(format!(
                            "Connection failed — retrying in {}s (attempt {})",
                            retry_delay / 1000,
                            reconnect_attempts
                        )),
                        reconnect_attempts,
                    );
                }
            }

            if self.config_changed(epoch) {
                self.session.teardown("profile_switch").await;
                break 'connect;
            }

            sleep(Duration::from_millis(retry_delay)).await;
            retry_delay = next_retry_delay(retry_delay, config.max_retry_ms);
            }
        }
    }

    async fn refresh_metrics(
        &self,
        config: &SshConfig,
        app: &AppHandle,
    ) -> Result<(), SessionError> {
        let snapshot_store = self.snapshot.clone();
        let session = self.session.clone();
        let config = config.clone();
        let app = app.clone();

        self.session
            .with_connection(|connection| async move {
                let (specs, storage) = collect_metrics(&connection)
                    .await
                    .map_err(|error| match error {
                        super::collector::CollectError::Ssh(ssh) => SessionError::Command(ssh),
                        super::collector::CollectError::Parse(message) => {
                            SessionError::Operation(message)
                        }
                    })?;
                let pm2 = collect_pm2(&connection)
                    .await
                    .map_err(|error| match error {
                        super::pm2::Pm2CollectError::Ssh(ssh) => SessionError::Command(ssh),
                        super::pm2::Pm2CollectError::Parse(message) => {
                            SessionError::Operation(message)
                        }
                    })?;
                let now = unix_timestamp();

                let mut snapshot = snapshot_store.read().clone();
                snapshot.state = ConnectionState::Connected;
                snapshot.name = config.name;
                snapshot.user = config.user;
                snapshot.host = config.host;
                snapshot.port = config.port;
                snapshot.last_connected_at = Some(now.clone());
                snapshot.last_updated_at = Some(now);
                snapshot.last_error = None;
                snapshot.status_message =
                    Some("Live session — monitoring device health".into());
                snapshot.reconnect_attempts = 0;
                snapshot.specs = Some(specs);
                snapshot.storage = Some(storage);
                snapshot.pm2 = Some(pm2);

                session.publish(&snapshot_store, &app, snapshot);
                Ok(())
            })
            .await
    }

    fn publish_state(
        &self,
        app: &AppHandle,
        state: ConnectionState,
        error: Option<String>,
        status_message: Option<String>,
        reconnect_attempts: u32,
    ) {
        let mut snapshot = self.snapshot.read().clone();
        snapshot.state = state;
        snapshot.last_error = error;
        snapshot.status_message = status_message;
        snapshot.reconnect_attempts = reconnect_attempts;
        snapshot.last_updated_at = Some(unix_timestamp());

        if matches!(state, ConnectionState::Disconnected | ConnectionState::Misconfigured) {
            snapshot.specs = None;
            snapshot.storage = None;
            snapshot.pm2 = None;
        }

        self.session.publish(&self.snapshot, app, snapshot);
    }

    // ── Load balancer ──────────────────────────────────────────────────────

    pub async fn list_load_balancers(&self) -> Result<load_balancer::LbOverview, LbError> {
        let server_host = self
            .server_host()
            .map_err(|error| LbError::Operation(error.to_string()))?;
        self.session
            .with_connection(|connection| async move {
                load_balancer::list_load_balancers(&connection, &server_host)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_lb_session_error)
    }

    pub async fn get_load_balancer_stats(&self) -> Result<load_balancer::LbLiveStats, LbError> {
        self.session
            .with_connection(|connection| async move {
                load_balancer::get_load_balancer_stats(&connection)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_lb_session_error)
    }

    pub async fn create_load_balancer(
        &self,
        input: load_balancer::CreateLbInput,
    ) -> Result<load_balancer::LbApplyResult, LbError> {
        self.session
            .with_connection(|connection| async move {
                load_balancer::create_load_balancer(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_lb_session_error)
    }

    pub async fn update_load_balancer(
        &self,
        input: load_balancer::UpdateLbInput,
    ) -> Result<load_balancer::LbApplyResult, LbError> {
        self.session
            .with_connection(|connection| async move {
                load_balancer::update_load_balancer(&connection, input)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_lb_session_error)
    }

    pub async fn delete_load_balancer(
        &self,
        slug: String,
    ) -> Result<load_balancer::LbDeleteResult, LbError> {
        self.session
            .with_connection(|connection| async move {
                load_balancer::delete_load_balancer(&connection, &slug)
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_lb_session_error)
    }

    // ── Import / file transfer ─────────────────────────────────────────────

    pub async fn upload_to_server(
        &self,
        app: &AppHandle,
        input: transfer::TransferUploadInput,
    ) -> Result<transfer::TransferResult, TransferError> {
        let app = app.clone();
        self.session
            .with_connection(|connection| async move {
                let progress = {
                    let app = app.clone();
                    Arc::new(move |payload: transfer::TransferProgress| {
                        let _ = app.emit(transfer::TRANSFER_PROGRESS_EVENT, payload);
                    }) as Arc<dyn Fn(transfer::TransferProgress) + Send + Sync>
                };
                transfer::upload_to_server_with_progress(&connection, input, Some(progress))
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_transfer_session_error)
    }

    pub async fn download_from_server(
        &self,
        app: &AppHandle,
        input: transfer::TransferDownloadInput,
    ) -> Result<transfer::TransferResult, TransferError> {
        let app = app.clone();
        self.session
            .with_connection(|connection| async move {
                let progress = {
                    let app = app.clone();
                    Arc::new(move |payload: transfer::TransferProgress| {
                        let _ = app.emit(transfer::TRANSFER_PROGRESS_EVENT, payload);
                    }) as Arc<dyn Fn(transfer::TransferProgress) + Send + Sync>
                };
                transfer::download_from_server_with_progress(&connection, input, Some(progress))
                    .await
                    .map_err(|error| SessionError::Operation(error.to_string()))
            })
            .await
            .map_err(map_transfer_session_error)
    }
}

pub fn config_error_message(error: ConfigError) -> String {
    error.to_string()
}

fn map_proxy_session_error(error: SessionError) -> ProxyError {
    match error {
        SessionError::NotConnected => {
            ProxyError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => {
            ProxyError::Operation("SSH session expired — try again".into())
        }
        SessionError::Command(ssh) => ProxyError::Ssh(ssh),
        SessionError::Explorer(explorer) => ProxyError::Operation(explorer.to_string()),
        SessionError::Operation(message) => ProxyError::Operation(message),
    }
}

fn map_deploy_session_error(error: SessionError) -> DeployError {
    match error {
        SessionError::NotConnected => {
            DeployError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => DeployError::Operation("SSH session expired — try again".into()),
        SessionError::Command(ssh) => DeployError::Ssh(ssh),
        SessionError::Explorer(explorer) => DeployError::Operation(explorer.to_string()),
        SessionError::Operation(message) => DeployError::Operation(message),
    }
}

fn map_provision_session_error(error: SessionError) -> ProvisionError {
    match error {
        SessionError::NotConnected => {
            ProvisionError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => {
            ProvisionError::Operation("SSH session expired — try again".into())
        }
        SessionError::Command(ssh) => ProvisionError::Ssh(ssh),
        SessionError::Explorer(explorer) => ProvisionError::Operation(explorer.to_string()),
        SessionError::Operation(message) => ProvisionError::Operation(message),
    }
}

fn map_database_session_error(error: SessionError) -> DatabaseScanError {
    match error {
        SessionError::NotConnected => {
            DatabaseScanError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => {
            DatabaseScanError::Operation("SSH session expired — try again".into())
        }
        SessionError::Command(ssh) => DatabaseScanError::Ssh(ssh),
        SessionError::Explorer(explorer) => DatabaseScanError::Operation(explorer.to_string()),
        SessionError::Operation(message) => DatabaseScanError::Operation(message),
    }
}

fn map_apps_session_error(error: SessionError) -> AppsError {
    match error {
        SessionError::NotConnected => AppsError::Operation("SSH session is not connected".into()),
        SessionError::Expired => AppsError::Operation("SSH session expired — try again".into()),
        SessionError::Command(ssh) => AppsError::Ssh(ssh),
        SessionError::Explorer(explorer) => AppsError::Operation(explorer.to_string()),
        SessionError::Operation(message) => AppsError::Operation(message),
    }
}

fn map_db_project_session_error(error: SessionError) -> DbProjectError {
    match error {
        SessionError::NotConnected => {
            DbProjectError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => {
            DbProjectError::Operation("SSH session expired — try again".into())
        }
        SessionError::Command(ssh) => DbProjectError::Database(DatabaseScanError::Ssh(ssh)),
        SessionError::Explorer(explorer) => DbProjectError::Operation(explorer.to_string()),
        SessionError::Operation(message) => DbProjectError::Operation(message),
    }
}

fn map_backup_session_error(error: SessionError) -> BackupError {
    match error {
        SessionError::NotConnected => {
            BackupError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => {
            BackupError::Operation("SSH session expired — try again".into())
        }
        SessionError::Command(ssh) => BackupError::Ssh(ssh),
        SessionError::Explorer(explorer) => BackupError::Operation(explorer.to_string()),
        SessionError::Operation(message) => BackupError::Operation(message),
    }
}

fn map_lb_session_error(error: SessionError) -> LbError {
    match error {
        SessionError::NotConnected => LbError::Operation("SSH session is not connected".into()),
        SessionError::Expired => LbError::Operation("SSH session expired — try again".into()),
        SessionError::Command(ssh) => LbError::Ssh(ssh),
        SessionError::Explorer(explorer) => LbError::Operation(explorer.to_string()),
        SessionError::Operation(message) => LbError::Operation(message),
    }
}

fn map_transfer_session_error(error: SessionError) -> TransferError {
    match error {
        SessionError::NotConnected => {
            TransferError::Operation("SSH session is not connected".into())
        }
        SessionError::Expired => TransferError::Operation("SSH session expired — try again".into()),
        SessionError::Command(ssh) => TransferError::Ssh(ssh),
        SessionError::Explorer(explorer) => TransferError::Operation(explorer.to_string()),
        SessionError::Operation(message) => TransferError::Operation(message),
    }
}

struct DeployLogEmitter {
    app: AppHandle,
    buffer: String,
}

impl DeployLogEmitter {
    fn new(app: AppHandle) -> Self {
        Self {
            app,
            buffer: String::new(),
        }
    }

    fn push(&mut self, chunk: &str, stderr: bool) {
        self.buffer.push_str(chunk);
        while let Some(pos) = self.buffer.find('\n') {
            let line = self.buffer[..pos]
                .trim_end_matches('\r')
                .trim()
                .to_string();
            self.buffer = self.buffer[pos + 1..].to_string();
            if line.is_empty() {
                continue;
            }
            let display = if let Some(rest) = line.strip_prefix("MESH_STEP|") {
                let parts: Vec<&str> = rest.splitn(3, '|').collect();
                if parts.len() >= 2 && parts[1] != "start" {
                    format!(
                        "[{}] {} — {}",
                        if parts[1] == "ok" { "ok" } else { "fail" },
                        parts[0],
                        parts.get(2).unwrap_or(&"")
                    )
                } else {
                    continue;
                }
            } else if line.starts_with("MESH_PORT|") {
                continue;
            } else {
                line
            };
            let _ = self.app.emit(
                deploy::DEPLOY_LOG_EVENT,
                deploy::DeployLogLine {
                    chunk: display,
                    stderr,
                },
            );
        }
    }
}

fn next_retry_delay(current: u64, max: u64) -> u64 {
    (current.saturating_mul(2)).min(max)
}

fn unix_timestamp() -> String {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs().to_string())
        .unwrap_or_else(|_| "0".into())
}

async fn publish_metrics_degraded(
    session: &SessionController,
    snapshot_store: &RwLock<SshSnapshot>,
    app: &AppHandle,
) {
    let pty_count = session.list_pty_ids().await.len();
    session.publish_mut(snapshot_store, app, |snapshot| {
        snapshot.last_updated_at = Some(unix_timestamp());
        snapshot.last_error = None;
        snapshot.status_message = if pty_count > 0 {
            Some(format!("Live session — {pty_count} terminal(s) active"))
        } else {
            Some("Live session — connected".into())
        };
    });
}
