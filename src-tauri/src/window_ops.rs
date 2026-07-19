use tauri::{AppHandle, Manager};

#[tauri::command]
pub async fn mark_app_ready(app: AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
}

#[tauri::command]
pub async fn quit_mesh(app: AppHandle) {
    app.exit(0);
}
