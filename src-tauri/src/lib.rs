mod ssh;
mod env_loader;
mod ota;
mod store;
mod window_ops;
use std::sync::Arc;

use ssh::SshService;
use store::AppStore;
use tauri::Manager;

#[tauri::command]
fn get_ssh_status(service: tauri::State<'_, Arc<SshService>>) -> ssh::types::SshSnapshot {
    service.snapshot()
}

#[tauri::command]
async fn list_remote_directory(
    path: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<Vec<ssh::types::RemoteEntry>, String> {
    service
        .list_directory(&path)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_remote_home(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<String, String> {
    service
        .resolve_remote_home()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_remote_directory(
    path: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<(), String> {
    service
        .create_remote_directory(&path)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_remote_file(
    path: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<(), String> {
    service
        .create_remote_file(&path)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn restart_pm2_process(
    name: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<String, String> {
    let path_export = r#"export PATH="$HOME/.local/share/fnm/aliases/default/bin:$HOME/.nvm/versions/node/$(ls $HOME/.nvm/versions/node 2>/dev/null | sort -V | tail -1)/bin:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin:$PATH";"#;
    let safe_name = name.replace('\\', "\\\\").replace('"', "\\\"");
    let body = format!(
        r#"{path_export}
PM2=$(command -v pm2)
"$PM2" restart "{safe_name}""#
    );
    let cmd = ssh::script::wrap_bash(&body);

    service
        .session
        .with_connection(|connection| async move {
            connection.exec(&cmd).await.map_err(ssh::session::SessionError::Command)
        })
        .await
        .map_err(|err| err.to_string())
}
#[tauri::command]
async fn list_nginx_proxies(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::NginxProxyOverview, String> {
    service
        .list_nginx_proxies()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn stage_nginx_proxy(
    domain: String,
    port: u16,
    websocket_enabled: bool,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::StageProxyResult, String> {
    service
        .stage_nginx_proxy(&domain, port, websocket_enabled)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_nginx_proxy(
    domain: String,
    port: u16,
    websocket_enabled: bool,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::CreateProxyResult, String> {
    service
        .create_nginx_proxy(&domain, port, websocket_enabled)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn check_dns_resolution(
    domain: String,
    expected_ip: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::DnsCheckResult, String> {
    service
        .check_dns_resolution(&domain, &expected_ip)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn reload_nginx(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::NginxReloadResult, String> {
    service
        .reload_nginx()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn list_deployments(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::deploy::DeployOverview, String> {
    service
        .list_deployments()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn run_deploy(
    repo_url: String,
    install_command: Option<String>,
    build_command: Option<String>,
    start_command: String,
    app_name: Option<String>,
    project_root: Option<String>,
    workspace_project_id: Option<String>,
    env_content: Option<String>,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::deploy::DeployResult, String> {
    service
        .run_deploy(
            &app,
            &store,
            &repo_url,
            install_command.as_deref(),
            build_command.as_deref(),
            &start_command,
            app_name.as_deref(),
            project_root.as_deref(),
            workspace_project_id.as_deref(),
            env_content.as_deref(),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn run_deploy_from_local(
    local_path: String,
    source_type: String,
    install_command: Option<String>,
    build_command: Option<String>,
    start_command: String,
    app_name: Option<String>,
    project_root: Option<String>,
    workspace_project_id: Option<String>,
    env_content: Option<String>,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::deploy::DeployResult, String> {
    service
        .run_deploy_from_local(
            &app,
            &store,
            &local_path,
            &source_type,
            install_command.as_deref(),
            build_command.as_deref(),
            &start_command,
            app_name.as_deref(),
            project_root.as_deref(),
            workspace_project_id.as_deref(),
            env_content.as_deref(),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn run_deploy_from_server_path(
    server_path: String,
    install_command: Option<String>,
    build_command: Option<String>,
    start_command: String,
    app_name: Option<String>,
    project_root: Option<String>,
    workspace_project_id: Option<String>,
    env_content: Option<String>,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::deploy::DeployResult, String> {
    service
        .run_deploy_from_server_path(
            &app,
            &store,
            &server_path,
            install_command.as_deref(),
            build_command.as_deref(),
            &start_command,
            app_name.as_deref(),
            project_root.as_deref(),
            workspace_project_id.as_deref(),
            env_content.as_deref(),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn detect_deploy_stack(path: String) -> Result<ssh::stack_detect::DeployStackDetection, String> {
    ssh::stack_detect::detect_deploy_stack(&path)
}

#[tauri::command]
fn get_workspace_db_direct_urls(
    workspace_project_id: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::WorkspaceDbDirectUrls, String> {
    service.workspace_db_direct_urls(&store, &workspace_project_id)
}

#[tauri::command]
async fn read_deploy_commands(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<[String; 3], String> {
    service
        .read_deploy_commands(&app_name)
        .await
        .map(|(install, build, start)| [install, build, start])
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn save_deploy_commands(
    app_name: String,
    install_command: Option<String>,
    build_command: Option<String>,
    start_command: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<(), String> {
    service
        .save_deploy_commands(
            &app_name,
            install_command.as_deref(),
            build_command.as_deref(),
            &start_command,
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn read_deploy_env(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<String, String> {
    service
        .read_deploy_env(&app_name)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn pull_deploy(
    app_name: String,
    workspace_project_id: Option<String>,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::deploy::DeployResult, String> {
    service
        .pull_deploy(
            &app,
            &store,
            &app_name,
            workspace_project_id.as_deref(),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn remove_deployment(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::deploy::RemoveDeployResult, String> {
    service
        .remove_deployment(&app_name)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn scan_server_databases(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::database::DatabaseOverview, String> {
    service
        .scan_server_databases()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_database_inventory(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::database::DatabaseInventory, String> {
    service
        .fetch_database_inventory()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_postgres_project(
    database: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::database::PostgresProjectDetail, String> {
    service
        .fetch_postgres_project(&store, &database)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_postgres_table_preview(
    database: String,
    table: String,
    limit: Option<u32>,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::database::PostgresTablePreview, String> {
    service
        .fetch_postgres_table_preview(&store, &database, &table, limit)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_redis_project(
    db_index: u32,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::database::RedisProject, String> {
    service
        .fetch_redis_project(db_index)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn fetch_service_logs(
    service_id: String,
    lines: Option<u32>,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::database::ServiceLogs, String> {
    service
        .fetch_service_logs(&service_id, lines)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn load_db_projects_workspace(
    workspace_project_id: Option<String>,
    canvas_db_project_ids: Option<Vec<String>>,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DbProjectsWorkspace, String> {
    service
        .load_db_projects_workspace(
            &store,
            workspace_project_id.as_deref(),
            canvas_db_project_ids.as_deref(),
        )
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
fn claim_db_projects_for_workspace(
    input: ssh::db_projects::ClaimDbProjectsInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<u32, String> {
    service.claim_db_projects_for_workspace(&store, input)
}

#[tauri::command]
async fn get_db_project(
    id: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DbProjectDetail, String> {
    service.get_db_project(&store, &id)
}

#[tauri::command]
async fn update_db_project_layout(
    input: ssh::db_projects::UpdateDbProjectLayoutInput,
    store: tauri::State<'_, AppStore>,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<(), String> {
    service.update_db_project_layout(&store, input)
}

#[tauri::command]
async fn create_db_project(
    input: ssh::db_projects::CreateDbProjectInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DbProjectDetail, String> {
    service
        .create_db_project(&store, input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn discover_mesh_db_resources(
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DiscoverMeshDbResourcesResult, String> {
    service
        .discover_mesh_db_resources(&store)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn import_db_project(
    input: ssh::db_projects::ImportDbProjectInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DbProjectDetail, String> {
    service
        .import_db_project(&store, input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn delete_db_project(
    input: ssh::db_projects::DeleteDbProjectInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::db_projects::DeleteDbProjectResult, String> {
    service
        .delete_db_project(&store, input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn configure_db_remote_access(
    sudo_password: Option<String>,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::db_projects::ConfigureRemoteAccessResult, String> {
    service
        .configure_db_remote_access(sudo_password.as_deref())
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn list_db_backups(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::backup::BackupListResult, String> {
    service
        .list_db_backups()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_db_backup(
    input: ssh::backup::CreateDbBackupInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::backup::BackupOperationResult, String> {
    service
        .create_db_backup(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn restore_db_backup(
    input: ssh::backup::RestoreDbBackupInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::backup::BackupOperationResult, String> {
    service
        .restore_db_backup(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn migrate_postgresql(
    input: ssh::backup::MigratePostgresInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::backup::BackupOperationResult, String> {
    service
        .migrate_postgresql(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn migrate_postgresql_from_url(
    input: ssh::backup::MigratePostgresFromUrlInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::backup::BackupOperationResult, String> {
    service
        .migrate_postgresql_from_url(&store, input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn remove_nginx_proxy(
    domain: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::proxy::RemoveProxyResult, String> {
    service
        .remove_nginx_proxy(&domain)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn export_server_manifest(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::provision::ServerManifest, String> {
    service
        .export_server_manifest()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn full_config_server(
    replay_manifest: bool,
    manifest: Option<ssh::provision::ServerManifest>,
    sudo_password: Option<String>,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::provision::ProvisionResult, String> {
    service
        .full_config_server(manifest, replay_manifest, sudo_password)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn scan_server_apps(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::apps::ServerAppsOverview, String> {
    service
        .scan_server_apps()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn install_server_app(
    input: ssh::apps::InstallServerAppInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::apps::InstallServerAppResult, String> {
    service
        .install_server_app(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn upload_to_server(
    input: ssh::transfer::TransferUploadInput,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::transfer::TransferResult, String> {
    service
        .upload_to_server(&app, input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn download_from_server(
    input: ssh::transfer::TransferDownloadInput,
    app: tauri::AppHandle,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::transfer::TransferResult, String> {
    service
        .download_from_server(&app, input)
        .await
        .map_err(|error| error.to_string())
}

// ── Load Balancer commands ─────────────────────────────────────────────────

#[tauri::command]
async fn list_load_balancers(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::load_balancer::LbOverview, String> {
    service
        .list_load_balancers()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_load_balancer_stats(
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::load_balancer::LbLiveStats, String> {
    service
        .get_load_balancer_stats()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn create_load_balancer(
    input: ssh::load_balancer::CreateLbInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::load_balancer::LbApplyResult, String> {
    service
        .create_load_balancer(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn update_load_balancer(
    input: ssh::load_balancer::UpdateLbInput,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::load_balancer::LbApplyResult, String> {
    service
        .update_load_balancer(input)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn delete_load_balancer(
    slug: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::load_balancer::LbDeleteResult, String> {
    service
        .delete_load_balancer(slug)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn check_github_for_app(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
) -> Result<ssh::deploy::GithubCheckResult, String> {
    service
        .check_github_for_app(&app_name)
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn get_auto_pull_setup(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::auto_pull::AutoPullSetup, String> {
    service.get_auto_pull_setup(&store, &app_name).await
}

#[tauri::command]
async fn save_auto_pull_config(
    input: ssh::auto_pull::SaveAutoPullInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::auto_pull::AutoPullConfig, String> {
    service.save_auto_pull_config(&store, input).await
}

#[tauri::command]
async fn delete_auto_pull_config(
    app_name: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<(), String> {
    service.delete_auto_pull_config(&store, &app_name).await
}

#[tauri::command]
async fn list_ssh_profiles(
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<Vec<ssh::profiles::SshProfileListItem>, String> {
    service.list_ssh_profiles(&store).await
}

#[tauri::command]
async fn get_ssh_profile(
    id: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
) -> Result<ssh::profiles::SshProfileRecord, String> {
    let mut profile = service.get_ssh_profile(&store, &id).await?;
    profile.password = None;
    profile.key_passphrase = None;
    Ok(profile)
}

#[tauri::command]
async fn save_ssh_profile(
    input: ssh::profiles::SaveSshProfileInput,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
    app: tauri::AppHandle,
) -> Result<ssh::profiles::SshProfileRecord, String> {
    service.save_ssh_profile(&store, input, &app).await
}

#[tauri::command]
async fn delete_ssh_profile(
    id: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
    app: tauri::AppHandle,
) -> Result<(), String> {
    service.delete_ssh_profile(&store, &id, &app).await
}

#[tauri::command]
async fn set_active_ssh_profile(
    profile_id: String,
    service: tauri::State<'_, Arc<SshService>>,
    store: tauri::State<'_, AppStore>,
    app: tauri::AppHandle,
) -> Result<ssh::types::SshSnapshot, String> {
    service
        .set_active_ssh_profile(&store, &profile_id, &app)
        .await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    env_loader::prepare_runtime_env();

    let ssh_service = Arc::new(SshService::new());

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(ssh_service.clone())
        .manage(std::sync::Arc::new(ssh::terminal::TerminalRegistry::default()))
        .setup(move |app| {
            let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or("info"))
                .format_timestamp_millis()
                .try_init();

            let store = AppStore::new(&app.handle()).map_err(std::io::Error::other)?;
            ssh::profiles::init(&store).map_err(std::io::Error::other)?;
            ssh::db_projects::ensure_schema(&store).map_err(std::io::Error::other)?;
            ssh_service.initialize_from_store(&store);
            app.manage(store);

            let handle = app.handle().clone();
            let monitor = ssh_service.clone();
            let ota_handle = handle.clone();
            let auto_pull_handle = handle.clone();
            let auto_pull_ssh = ssh_service.clone();

            tauri::async_runtime::spawn(async move {
                monitor.run_monitor(handle).await;
            });

            ota::spawn_ota_loop(ota_handle);
            ssh::auto_pull::spawn_auto_pull_loop(auto_pull_handle, auto_pull_ssh);

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_ssh_status,
            list_remote_directory,
            get_remote_home,
            create_remote_directory,
            create_remote_file,
            restart_pm2_process,
            list_nginx_proxies,
            stage_nginx_proxy,
            create_nginx_proxy,
            check_dns_resolution,
            reload_nginx,
            list_deployments,
            run_deploy,
            run_deploy_from_local,
            run_deploy_from_server_path,
            detect_deploy_stack,
            read_deploy_env,
            read_deploy_commands,
            save_deploy_commands,
            pull_deploy,
            check_github_for_app,
            get_auto_pull_setup,
            save_auto_pull_config,
            delete_auto_pull_config,
            remove_deployment,
            remove_nginx_proxy,
            get_workspace_db_direct_urls,
            scan_server_databases,
            fetch_database_inventory,
            fetch_postgres_project,
            fetch_postgres_table_preview,
            fetch_redis_project,
            fetch_service_logs,
            load_db_projects_workspace,
            claim_db_projects_for_workspace,
            get_db_project,
            update_db_project_layout,
            create_db_project,
            discover_mesh_db_resources,
            import_db_project,
            delete_db_project,
            configure_db_remote_access,
            list_db_backups,
            create_db_backup,
            restore_db_backup,
            migrate_postgresql,
            migrate_postgresql_from_url,
            export_server_manifest,
            full_config_server,
            scan_server_apps,
            install_server_app,
            upload_to_server,
            download_from_server,
            list_load_balancers,
            get_load_balancer_stats,
            create_load_balancer,
            update_load_balancer,
            delete_load_balancer,
            list_ssh_profiles,
            get_ssh_profile,
            save_ssh_profile,
            delete_ssh_profile,
            set_active_ssh_profile,
            window_ops::quit_mesh,
            window_ops::mark_app_ready,
            store::mesh_store_get,
            store::mesh_store_set,
            store::mesh_store_delete,
            ssh::terminal::create_terminal_session,
            ssh::terminal::write_terminal_input,
            ssh::terminal::resize_terminal_session,
            ssh::terminal::close_terminal_session,
            ssh::terminal::list_terminal_sessions,
            ssh::terminal::sync_terminal_sessions,
            ssh::editor::read_remote_file,
            ssh::editor::write_remote_file,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, _event| {});
}
