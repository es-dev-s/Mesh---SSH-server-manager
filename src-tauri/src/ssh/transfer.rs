use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use thiserror::Error;

use super::connection::{SshConnection, SshError};
use super::explorer;

pub const TRANSFER_PROGRESS_EVENT: &str = "import://transfer-progress";

const TRANSFER_TIMEOUT: Duration = Duration::from_secs(30 * 60);

#[derive(Debug, Error)]
pub enum TransferError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error(transparent)]
    Explorer(#[from] explorer::ExplorerError),
    #[error("{0}")]
    Local(String),
    #[error("{0}")]
    Operation(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferUploadInput {
    pub local_paths: Vec<String>,
    pub remote_directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferDownloadInput {
    pub remote_paths: Vec<String>,
    pub local_directory: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferProgress {
    pub direction: String,
    pub phase: String,
    pub bytes_transferred: u64,
    pub bytes_total: u64,
    pub percent: u32,
    pub current_item: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferResult {
    pub success: bool,
    pub direction: String,
    pub items_succeeded: u32,
    pub items_failed: u32,
    pub remote_paths: Vec<String>,
    pub local_paths: Vec<String>,
    pub message: String,
}

type ProgressCallback = Option<Arc<dyn Fn(TransferProgress) + Send + Sync>>;

pub async fn upload_to_server(
    connection: &SshConnection,
    input: TransferUploadInput,
) -> Result<TransferResult, TransferError> {
    upload_to_server_with_progress(connection, input, None).await
}

pub async fn download_from_server(
    connection: &SshConnection,
    input: TransferDownloadInput,
) -> Result<TransferResult, TransferError> {
    download_from_server_with_progress(connection, input, None).await
}

pub async fn upload_to_server_with_progress(
    connection: &SshConnection,
    input: TransferUploadInput,
    on_progress: ProgressCallback,
) -> Result<TransferResult, TransferError> {
    if input.local_paths.is_empty() {
        return Err(TransferError::Operation(
            "Select at least one local file or folder".into(),
        ));
    }

    let remote_directory = normalize_remote_directory(&input.remote_directory)?;
    explorer::create_directory(connection, &remote_directory).await?;

    let local_items = resolve_local_items(&input.local_paths)?;
    let mut remote_paths = Vec::new();

    if local_items.len() == 1 && local_items[0].is_file() {
        let item = &local_items[0];
        let name = file_name(item)?;
        let remote_path = join_remote(&remote_directory, &name);
        emit(
            &on_progress,
            progress("upload", "uploading", 0, 0, &name, "Starting upload…"),
        );
        upload_file(connection, item, &remote_path, &on_progress, "upload").await?;
        remote_paths.push(remote_path);
    } else {
        emit(
            &on_progress,
            progress(
                "upload",
                "packing",
                0,
                0,
                &remote_directory,
                "Creating local archive…",
            ),
        );
        let archive = pack_local_items(&local_items)?;
        let remote_archive = format!("/tmp/mesh-import-{}.tar.gz", uuid_stamp());
        emit(
            &on_progress,
            progress(
                "upload",
                "uploading",
                0,
                0,
                &remote_directory,
                "Uploading archive…",
            ),
        );
        upload_file(
            connection,
            &archive,
            &remote_archive,
            &on_progress,
            "upload",
        )
        .await?;
        emit(
            &on_progress,
            progress(
                "upload",
                "extracting",
                0,
                0,
                &remote_directory,
                "Extracting on server…",
            ),
        );
        extract_remote_archive(connection, &remote_archive, &remote_directory).await?;
        cleanup_remote_file(connection, &remote_archive).await;
        cleanup_local_file(&archive);

        for item in &local_items {
            let name = file_name(item)?;
            remote_paths.push(join_remote(&remote_directory, &name));
        }
    }

    emit(
        &on_progress,
        TransferProgress {
            direction: "upload".into(),
            phase: "complete".into(),
            bytes_transferred: 0,
            bytes_total: 0,
            percent: 100,
            current_item: remote_directory.clone(),
            message: "Upload complete".into(),
        },
    );

    Ok(TransferResult {
        success: true,
        direction: "upload".into(),
        items_succeeded: local_items.len() as u32,
        items_failed: 0,
        remote_paths,
        local_paths: input.local_paths,
        message: format!(
            "Uploaded {} item(s) to {}",
            local_items.len(),
            remote_directory
        ),
    })
}

pub async fn download_from_server_with_progress(
    connection: &SshConnection,
    input: TransferDownloadInput,
    on_progress: ProgressCallback,
) -> Result<TransferResult, TransferError> {
    if input.remote_paths.is_empty() {
        return Err(TransferError::Operation(
            "Select at least one remote file or folder".into(),
        ));
    }

    let local_directory = PathBuf::from(input.local_directory.trim());
    if !local_directory.is_dir() {
        std::fs::create_dir_all(&local_directory).map_err(local_io_error)?;
    }

    let remote_items = normalize_remote_items(&input.remote_paths)?;
    let mut local_paths = Vec::new();

    if remote_items.len() == 1 {
        let remote_path = &remote_items[0];
        if remote_is_file(connection, remote_path).await? {
            let name = remote_path.rsplit('/').next().unwrap_or("download");
            let local_path = local_directory.join(name);
            emit(
                &on_progress,
                progress("download", "downloading", 0, 0, remote_path, "Downloading…"),
            );
            download_file(connection, remote_path, &local_path, &on_progress).await?;
            local_paths.push(local_path.to_string_lossy().to_string());
        } else {
            let paths = download_remote_folder(
                connection,
                remote_path,
                &local_directory,
                &on_progress,
            )
            .await?;
            local_paths.extend(paths);
        }
    } else {
        let remote_archive = format!("/tmp/mesh-export-{}.tar.gz", uuid_stamp());
        emit(
            &on_progress,
            progress(
                "download",
                "packing",
                0,
                0,
                &remote_items.join(", "),
                "Archiving on server…",
            ),
        );
        create_remote_archive(connection, &remote_items, &remote_archive).await?;
        let local_archive = std::env::temp_dir().join(format!("mesh-export-{}.tar.gz", uuid_stamp()));
        emit(
            &on_progress,
            progress(
                "download",
                "downloading",
                0,
                0,
                &remote_archive,
                "Downloading archive…",
            ),
        );
        download_file(connection, &remote_archive, &local_archive, &on_progress).await?;
        emit(
            &on_progress,
            progress(
                "download",
                "extracting",
                0,
                0,
                &local_directory.to_string_lossy(),
                "Extracting locally…",
            ),
        );
        extract_local_archive(&local_archive, &local_directory)?;
        cleanup_remote_file(connection, &remote_archive).await;
        cleanup_local_file(&local_archive);

        for remote_path in &remote_items {
            let name = remote_path.rsplit('/').next().unwrap_or("item");
            local_paths.push(
                local_directory
                    .join(name)
                    .to_string_lossy()
                    .to_string(),
            );
        }
    }

    emit(
        &on_progress,
        TransferProgress {
            direction: "download".into(),
            phase: "complete".into(),
            bytes_transferred: 0,
            bytes_total: 0,
            percent: 100,
            current_item: local_directory.to_string_lossy().to_string(),
            message: "Download complete".into(),
        },
    );

    Ok(TransferResult {
        success: true,
        direction: "download".into(),
        items_succeeded: remote_items.len() as u32,
        items_failed: 0,
        remote_paths: input.remote_paths,
        local_paths,
        message: format!(
            "Downloaded {} item(s) to {}",
            remote_items.len(),
            local_directory.display()
        ),
    })
}

async fn download_remote_folder(
    connection: &SshConnection,
    remote_path: &str,
    local_parent: &Path,
    on_progress: &ProgressCallback,
) -> Result<Vec<String>, TransferError> {
    std::fs::create_dir_all(local_parent).map_err(local_io_error)?;
    let remote_archive = format!("/tmp/mesh-export-{}.tar.gz", uuid_stamp());
    create_remote_archive(connection, &[remote_path.to_string()], &remote_archive).await?;
    let local_archive = std::env::temp_dir().join(format!("mesh-export-{}.tar.gz", uuid_stamp()));
    download_file(connection, &remote_archive, &local_archive, on_progress).await?;
    // Archive contains top-level folder name — extract into parent so it lands beside peers.
    extract_local_archive(&local_archive, local_parent)?;
    cleanup_remote_file(connection, &remote_archive).await;
    cleanup_local_file(&local_archive);
    let name = remote_path.rsplit('/').next().unwrap_or("folder");
    Ok(vec![local_parent.join(name).to_string_lossy().to_string()])
}

async fn upload_file(
    connection: &SshConnection,
    local_file: &Path,
    remote_path: &str,
    on_progress: &ProgressCallback,
    direction: &str,
) -> Result<(), TransferError> {
    let bytes = std::fs::read(local_file).map_err(local_io_error)?;
    let total = bytes.len() as u64;
    let parent = remote_path
        .rfind('/')
        .map(|index| &remote_path[..index])
        .unwrap_or("/");
    explorer::create_directory(connection, parent).await?;

    emit(
        on_progress,
        progress(direction, "uploading", 0, total, remote_path, "Uploading…"),
    );

    let progress_cb = on_progress.clone();
    let remote_owned = remote_path.to_string();
    let mut progress_fn = move |sent: u64, total: u64| {
        emit(
            &progress_cb,
            progress(
                direction,
                "uploading",
                sent,
                total,
                &remote_owned,
                &format!("Uploaded {sent}/{total} bytes"),
            )
            .with_percent(percent_of(sent, total)),
        );
    };

    connection
        .write_remote_file_bytes(
            remote_path,
            &bytes,
            TRANSFER_TIMEOUT,
            Some(&mut progress_fn),
        )
        .await?;
    Ok(())
}

async fn download_file(
    connection: &SshConnection,
    remote_path: &str,
    local_path: &Path,
    on_progress: &ProgressCallback,
) -> Result<(), TransferError> {
    validate_remote_path(remote_path)?;
    let total = remote_file_size(connection, remote_path).await.unwrap_or(0);

    emit(
        on_progress,
        progress(
            "download",
            "downloading",
            0,
            total,
            remote_path,
            "Downloading…",
        ),
    );

    let progress_cb = on_progress.clone();
    let remote_owned = remote_path.to_string();
    let mut progress_fn = move |received: u64, total: u64| {
        emit(
            &progress_cb,
            progress(
                "download",
                "downloading",
                received,
                total,
                &remote_owned,
                &format!("Downloaded {received}/{total} bytes"),
            )
            .with_percent(percent_of(received, total)),
        );
    };

    connection
        .download_remote_file_to_path(
            remote_path,
            local_path,
            if total > 0 { Some(total) } else { None },
            TRANSFER_TIMEOUT,
            Some(&mut progress_fn),
        )
        .await?;
    Ok(())
}

async fn remote_file_size(connection: &SshConnection, remote_path: &str) -> Result<u64, TransferError> {
    let quoted = shell_single_quote(remote_path);
    let payload = connection
        .exec(&format!(
            "sh -lc 'test -f {quoted} && stat -c%s {quoted} 2>/dev/null || wc -c < {quoted}'"
        ))
        .await?;
    payload
        .trim()
        .parse::<u64>()
        .map_err(|_| TransferError::Operation(format!("Could not read size of {remote_path}")))
}

async fn remote_is_file(connection: &SshConnection, remote_path: &str) -> Result<bool, TransferError> {
    let quoted = shell_single_quote(remote_path);
    let payload = connection
        .exec(&format!("sh -lc 'test -f {quoted} && echo file || echo dir'"))
        .await?;
    Ok(payload.trim() == "file")
}

async fn create_remote_archive(
    connection: &SshConnection,
    remote_paths: &[String],
    archive_path: &str,
) -> Result<(), TransferError> {
    validate_remote_path(archive_path)?;
    let mut args = vec!["tar".to_string(), "czf".to_string(), archive_path.to_string()];
    for path in remote_paths {
        validate_remote_path(path)?;
        let parent = path
            .rfind('/')
            .map(|index| path[..index].to_string())
            .unwrap_or_else(|| "/".into());
        let name = path.rsplit('/').next().unwrap_or("").to_string();
        if name.is_empty() {
            return Err(TransferError::Operation(format!("Invalid path: {path}")));
        }
        args.push("-C".into());
        args.push(parent);
        args.push(name);
    }
    let inner = args
        .into_iter()
        .map(|part| shell_single_quote(&part))
        .collect::<Vec<_>>()
        .join(" ");
    connection
        .exec(&format!("sh -lc {}", shell_single_quote(&inner)))
        .await?;
    Ok(())
}

async fn extract_remote_archive(
    connection: &SshConnection,
    archive_path: &str,
    destination: &str,
) -> Result<(), TransferError> {
    let archive = shell_single_quote(archive_path);
    let dest = shell_single_quote(destination);
    connection
        .exec(&format!(
            "sh -lc 'mkdir -p {dest} && tar xzf {archive} -C {dest}'"
        ))
        .await?;
    Ok(())
}

fn extract_local_archive(archive: &Path, destination: &Path) -> Result<(), TransferError> {
    std::fs::create_dir_all(destination).map_err(local_io_error)?;
    let mut command = Command::new("tar");
    command.args([
        "-xzf",
        archive
            .to_str()
            .ok_or_else(|| TransferError::Local("Invalid archive path".into()))?,
        "-C",
        destination
            .to_str()
            .ok_or_else(|| TransferError::Local("Invalid destination path".into()))?,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = command
        .output()
        .map_err(|error| TransferError::Local(format!("Failed to run tar: {error}")))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(TransferError::Local(format!(
            "Failed to extract archive locally — ensure tar is available: {}",
            detail.trim()
        )));
    }
    Ok(())
}

fn pack_local_items(items: &[PathBuf]) -> Result<PathBuf, TransferError> {
    let archive = std::env::temp_dir().join(format!("mesh-import-{}.tar.gz", uuid_stamp()));
    let archive_str = archive
        .to_str()
        .ok_or_else(|| TransferError::Local("Invalid temp archive path".into()))?
        .to_string();

    // Windows bsdtar is more reliable with one -C root when all items share a parent.
    // Otherwise pack each item with its own -C (GNU/bsdtar both support this).
    let mut command = Command::new("tar");
    command.arg("-czf").arg(&archive_str);
    for item in items {
        let parent = item
            .parent()
            .ok_or_else(|| TransferError::Local("Invalid local path".into()))?;
        let name = file_name(item)?;
        let parent_str = parent
            .to_str()
            .ok_or_else(|| TransferError::Local("Invalid local path encoding".into()))?;
        command.arg("-C").arg(parent_str).arg(name);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let output = command
        .output()
        .map_err(|error| TransferError::Local(format!("Failed to run tar: {error}")))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr);
        return Err(TransferError::Local(format!(
            "Failed to create local archive — ensure tar is available: {}",
            detail.trim()
        )));
    }
    if !archive.exists() || archive.metadata().map(|m| m.len()).unwrap_or(0) == 0 {
        return Err(TransferError::Local(
            "Local archive was not created (empty or missing)".into(),
        ));
    }
    Ok(archive)
}

fn resolve_local_items(paths: &[String]) -> Result<Vec<PathBuf>, TransferError> {
    let mut out = Vec::new();
    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }
        let item = PathBuf::from(trimmed);
        if !item.exists() {
            return Err(TransferError::Local(format!("Path not found: {trimmed}")));
        }
        out.push(item);
    }
    if out.is_empty() {
        return Err(TransferError::Operation(
            "No valid local paths provided".into(),
        ));
    }
    Ok(out)
}

fn normalize_remote_items(paths: &[String]) -> Result<Vec<String>, TransferError> {
    let mut out = Vec::new();
    for path in paths {
        let trimmed = path.trim();
        if trimmed.is_empty() {
            continue;
        }
        validate_remote_path(trimmed)?;
        out.push(trimmed.to_string());
    }
    if out.is_empty() {
        return Err(TransferError::Operation(
            "No valid remote paths provided".into(),
        ));
    }
    Ok(out)
}

fn normalize_remote_directory(path: &str) -> Result<String, TransferError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(TransferError::Operation(
            "Remote destination path is required".into(),
        ));
    }
    validate_remote_path(trimmed)?;
    Ok(trimmed.trim_end_matches('/').to_string())
}

fn join_remote(base: &str, name: &str) -> String {
    if base == "/" {
        format!("/{name}")
    } else {
        format!("{base}/{name}")
    }
}

fn file_name(path: &Path) -> Result<String, TransferError> {
    path.file_name()
        .and_then(|value| value.to_str())
        .map(str::to_string)
        .ok_or_else(|| TransferError::Local("Invalid file name".into()))
}

async fn cleanup_remote_file(connection: &SshConnection, path: &str) {
    let quoted = shell_single_quote(path);
    let _ = connection
        .exec(&format!("sh -lc 'rm -f {quoted}'"))
        .await;
}

fn cleanup_local_file(path: &Path) {
    let _ = std::fs::remove_file(path);
}

fn validate_remote_path(path: &str) -> Result<(), TransferError> {
    if !path.starts_with('/') {
        return Err(TransferError::Operation(
            "Remote path must be absolute (start with /)".into(),
        ));
    }
    if path.contains("..") {
        return Err(TransferError::Operation(
            "Path traversal is not allowed".into(),
        ));
    }
    if path.len() > 4096 {
        return Err(TransferError::Operation("Remote path is too long".into()));
    }
    Ok(())
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn local_io_error(error: std::io::Error) -> TransferError {
    TransferError::Local(error.to_string())
}

fn uuid_stamp() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0)
}

fn percent_of(done: u64, total: u64) -> u32 {
    if total == 0 {
        100
    } else {
        ((done.saturating_mul(100)) / total) as u32
    }
}

fn progress(
    direction: &str,
    phase: &str,
    bytes_transferred: u64,
    bytes_total: u64,
    current_item: &str,
    message: &str,
) -> TransferProgress {
    TransferProgress {
        direction: direction.into(),
        phase: phase.into(),
        bytes_transferred,
        bytes_total,
        percent: percent_of(bytes_transferred, bytes_total),
        current_item: current_item.into(),
        message: message.into(),
    }
}

impl TransferProgress {
    fn with_percent(mut self, percent: u32) -> Self {
        self.percent = percent;
        self
    }
}

fn emit(callback: &ProgressCallback, progress: TransferProgress) {
    if let Some(callback) = callback {
        callback(progress);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal() {
        assert!(validate_remote_path("/home/../etc").is_err());
    }

    #[test]
    fn join_remote_path() {
        assert_eq!(join_remote("/home/user", "file.txt"), "/home/user/file.txt");
    }
}
