use std::sync::Arc;
use std::time::Duration;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tokio::time::sleep;

use crate::store::AppStore;

use super::deploy::{self, PullDeployOptions};
use super::manager::SshService;
use super::profiles;
use super::types::ConnectionState;

pub const AUTO_PULL_EVENT: &str = "auto-pull://event";
const POLL_INTERVAL: Duration = Duration::from_secs(5 * 60);
const STARTUP_DELAY: Duration = Duration::from_secs(45);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoPullConfig {
    pub profile_id: String,
    pub app_name: String,
    pub pm2_name: String,
    pub install_command: Option<String>,
    pub build_command: Option<String>,
    pub start_command: String,
    pub run_install: bool,
    pub run_build: bool,
    pub enabled: bool,
    pub last_remote_sha: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAutoPullInput {
    pub app_name: String,
    pub pm2_name: String,
    pub install_command: Option<String>,
    pub build_command: Option<String>,
    pub start_command: String,
    pub run_install: bool,
    pub run_build: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoPullSetup {
    pub config: Option<AutoPullConfig>,
    pub github: deploy::GithubCheckResult,
    pub server_install_command: String,
    pub server_build_command: String,
    pub server_start_command: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoPullEvent {
    pub app_name: String,
    pub pm2_name: String,
    pub phase: String,
    pub success: bool,
    pub message: String,
}

pub fn get_config(
    store: &AppStore,
    profile_id: &str,
    app_name: &str,
) -> Result<Option<AutoPullConfig>, String> {
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT profile_id, app_name, pm2_name, install_command, build_command, start_command,
                        run_install, run_build, enabled, last_remote_sha
                 FROM auto_pull_apps
                 WHERE profile_id = ?1 AND app_name = ?2",
            )
            .map_err(|error| error.to_string())?;
        let mut rows = stmt
            .query(params![profile_id, app_name])
            .map_err(|error| error.to_string())?;
        let Some(row) = rows.next().map_err(|error| error.to_string())? else {
            return Ok(None);
        };
        Ok(Some(row_to_config(&row).map_err(|error| error.to_string())?))
    })
}

pub fn list_enabled(store: &AppStore, profile_id: &str) -> Result<Vec<AutoPullConfig>, String> {
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT profile_id, app_name, pm2_name, install_command, build_command, start_command,
                        run_install, run_build, enabled, last_remote_sha
                 FROM auto_pull_apps
                 WHERE profile_id = ?1 AND enabled = 1
                 ORDER BY app_name ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map(params![profile_id], |row| row_to_config(row))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    })
}

pub fn save_config(store: &AppStore, config: &AutoPullConfig) -> Result<(), String> {
    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO auto_pull_apps (
                profile_id, app_name, pm2_name, install_command, build_command, start_command,
                run_install, run_build, enabled, last_remote_sha, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, strftime('%s','now'))
             ON CONFLICT(profile_id, app_name) DO UPDATE SET
                pm2_name = excluded.pm2_name,
                install_command = excluded.install_command,
                build_command = excluded.build_command,
                start_command = excluded.start_command,
                run_install = excluded.run_install,
                run_build = excluded.run_build,
                enabled = excluded.enabled,
                last_remote_sha = excluded.last_remote_sha,
                updated_at = excluded.updated_at",
            params![
                config.profile_id,
                config.app_name,
                config.pm2_name,
                config.install_command,
                config.build_command,
                config.start_command,
                config.run_install as i32,
                config.run_build as i32,
                config.enabled as i32,
                config.last_remote_sha,
            ],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })
}

pub fn delete_config(store: &AppStore, profile_id: &str, app_name: &str) -> Result<(), String> {
    store.with_conn(|conn| {
        conn.execute(
            "DELETE FROM auto_pull_apps WHERE profile_id = ?1 AND app_name = ?2",
            params![profile_id, app_name],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })
}

pub fn update_last_remote_sha(
    store: &AppStore,
    profile_id: &str,
    app_name: &str,
    sha: &str,
) -> Result<(), String> {
    store.with_conn(|conn| {
        conn.execute(
            "UPDATE auto_pull_apps SET last_remote_sha = ?3, updated_at = strftime('%s','now')
             WHERE profile_id = ?1 AND app_name = ?2",
            params![profile_id, app_name, sha],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })
}

fn row_to_config(row: &rusqlite::Row<'_>) -> Result<AutoPullConfig, rusqlite::Error> {
    Ok(AutoPullConfig {
        profile_id: row.get(0)?,
        app_name: row.get(1)?,
        pm2_name: row.get(2)?,
        install_command: row.get(3)?,
        build_command: row.get(4)?,
        start_command: row.get(5)?,
        run_install: row.get::<_, i32>(6)? != 0,
        run_build: row.get::<_, i32>(7)? != 0,
        enabled: row.get::<_, i32>(8)? != 0,
        last_remote_sha: row.get(9)?,
    })
}

fn emit_event(app: &AppHandle, event: AutoPullEvent) {
    let _ = app.emit(AUTO_PULL_EVENT, event);
}

pub fn spawn_auto_pull_loop(app: AppHandle, ssh: Arc<SshService>) {
    tauri::async_runtime::spawn(async move {
        sleep(STARTUP_DELAY).await;
        loop {
            sleep(POLL_INTERVAL).await;
            if let Err(error) = run_tick(&app, &ssh).await {
                log::debug!("auto-pull tick: {error}");
            }
        }
    });
}

async fn run_tick(app: &AppHandle, ssh: &SshService) -> Result<(), String> {
    if ssh.snapshot().state != ConnectionState::Connected {
        return Ok(());
    }

    let store = app.state::<AppStore>();
    let profile_id = profiles::active_profile_id(&store)?
        .ok_or_else(|| "No active SSH profile".to_string())?;

    let configs = list_enabled(&store, &profile_id)?;
    if configs.is_empty() {
        return Ok(());
    }

    for config in configs {
        if let Err(error) = process_app(app, ssh, &store, &profile_id, &config).await {
            log::warn!(
                "auto-pull {} ({}): {error}",
                config.app_name,
                config.pm2_name
            );
            emit_event(
                app,
                AutoPullEvent {
                    app_name: config.app_name.clone(),
                    pm2_name: config.pm2_name.clone(),
                    phase: "check".into(),
                    success: false,
                    message: error,
                },
            );
        }
    }

    Ok(())
}

async fn process_app(
    app: &AppHandle,
    ssh: &SshService,
    store: &AppStore,
    profile_id: &str,
    config: &AutoPullConfig,
) -> Result<(), String> {
    let app_name = config.app_name.clone();
    let remote = ssh
        .check_remote_update(&app_name)
        .await
        .map_err(|error| error.to_string())?;

    if !remote.changed {
        return Ok(());
    }

    if let Some(last) = config.last_remote_sha.as_deref() {
        if last == remote.remote_sha {
            return Ok(());
        }
    }

    emit_event(
        app,
        AutoPullEvent {
            app_name: config.app_name.clone(),
            pm2_name: config.pm2_name.clone(),
            phase: "pull".into(),
            success: true,
            message: format!(
                "New commits on {} — pulling and restarting {}",
                remote.branch, config.pm2_name
            ),
        },
    );

    let options = PullDeployOptions {
        install_command: config.install_command.clone(),
        build_command: config.build_command.clone(),
        start_command: Some(config.start_command.clone()),
        run_install: config.run_install,
        run_build: config.run_build,
    };

    let result = ssh
        .pull_deploy_with_options(app, &app_name, options)
        .await
        .map_err(|error| error.to_string())?;

    if result.success {
        if !remote.remote_sha.is_empty() {
            update_last_remote_sha(store, profile_id, &app_name, &remote.remote_sha)?;
        }
        emit_event(
            app,
            AutoPullEvent {
                app_name: config.app_name.clone(),
                pm2_name: config.pm2_name.clone(),
                phase: "done".into(),
                success: true,
                message: result.message,
            },
        );
    } else {
        emit_event(
            app,
            AutoPullEvent {
                app_name: config.app_name.clone(),
                pm2_name: config.pm2_name.clone(),
                phase: "done".into(),
                success: false,
                message: result.message,
            },
        );
    }

    Ok(())
}
