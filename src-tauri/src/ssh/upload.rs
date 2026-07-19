use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Serialize;
use thiserror::Error;

use super::connection::{SshConnection, SshError};

pub const DEPLOY_UPLOAD_PROGRESS_EVENT: &str = "deploy://upload-progress";

const CHUNK_SIZE: usize = 32 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployUploadProgress {
    pub phase: String,
    pub bytes_sent: u64,
    pub bytes_total: u64,
    pub percent: u32,
    pub message: String,
}

#[derive(Debug, Error)]
pub enum UploadError {
    #[error(transparent)]
    Ssh(#[from] SshError),
    #[error("{0}")]
    Local(String),
}

pub fn validate_local_directory(path: &str) -> Result<PathBuf, UploadError> {
    let path = Path::new(path.trim());
    if !path.exists() {
        return Err(UploadError::Local(format!("Path not found: {}", path.display())));
    }
    if !path.is_dir() {
        return Err(UploadError::Local(format!("Not a directory: {}", path.display())));
    }
    Ok(path.to_path_buf())
}

pub fn pack_directory(source: &Path) -> Result<PathBuf, UploadError> {
    let parent = source
        .parent()
        .ok_or_else(|| UploadError::Local("Invalid folder path".into()))?;
    let name = source
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| UploadError::Local("Invalid folder path".into()))?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis())
        .unwrap_or(0);
    let archive = std::env::temp_dir().join(format!("mesh-upload-{stamp}.tar.gz"));

    let status = Command::new("tar")
        .args([
            "-czf",
            archive.to_str().unwrap_or("mesh-upload.tar.gz"),
            "--exclude=node_modules",
            "--exclude=.git",
            "--exclude=target",
            "--exclude=dist",
            "--exclude=.next",
            "--exclude=.turbo",
            "-C",
            parent.to_str().unwrap_or("."),
            name,
        ])
        .status()
        .map_err(|error| UploadError::Local(format!("Failed to run tar: {error}")))?;

    if !status.success() {
        return Err(UploadError::Local(
            "Failed to create archive — ensure tar is available on this device".into(),
        ));
    }

    Ok(archive)
}

fn shell_single_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub async fn upload_file_with_progress(
    connection: &SshConnection,
    local_file: &Path,
    remote_path: &str,
    on_progress: Option<Arc<dyn Fn(DeployUploadProgress) + Send + Sync>>,
) -> Result<(), UploadError> {
    let bytes = std::fs::read(local_file)
        .map_err(|error| UploadError::Local(format!("Read archive failed: {error}")))?;
    let total = bytes.len() as u64;
    let remote_partial = format!("{remote_path}.partial");
    let remote_quoted = shell_single_quote(remote_path);
    let partial_quoted = shell_single_quote(&remote_partial);

    connection
        .exec(&format!("sh -lc 'rm -f {partial_quoted} && : > {partial_quoted}'"))
        .await?;

    if let Some(ref callback) = on_progress {
        callback(DeployUploadProgress {
            phase: "uploading".into(),
            bytes_sent: 0,
            bytes_total: total,
            percent: 0,
            message: format!("Uploading 0/{total} bytes"),
        });
    }

    let mut sent: u64 = 0;
    for chunk in bytes.chunks(CHUNK_SIZE) {
        let encoded = STANDARD.encode(chunk);
        let script = format!(
            "sh -lc 'echo {} | base64 -d >> {}'",
            shell_single_quote(&encoded),
            partial_quoted
        );
        connection.exec(&script).await?;
        sent += chunk.len() as u64;
        let percent = if total == 0 {
            100
        } else {
            ((sent.saturating_mul(100)) / total) as u32
        };
        if let Some(ref callback) = on_progress {
            callback(DeployUploadProgress {
                phase: "uploading".into(),
                bytes_sent: sent,
                bytes_total: total,
                percent,
                message: format!("Uploading {sent}/{total} bytes"),
            });
        }
    }

    connection
        .exec(&format!("sh -lc 'mv {partial_quoted} {remote_quoted}'"))
        .await?;

    if let Some(ref callback) = on_progress {
        callback(DeployUploadProgress {
            phase: "complete".into(),
            bytes_sent: total,
            bytes_total: total,
            percent: 100,
            message: "Upload complete".into(),
        });
    }

    Ok(())
}

pub fn cleanup_archive(path: &Path) {
    let _ = std::fs::remove_file(path);
}
