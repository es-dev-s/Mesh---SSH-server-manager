use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;
use russh::client::{self, Handler, KeyboardInteractiveAuthResponse};
use russh::{ChannelMsg, Disconnect};
use russh_keys::key::KeyPair;
use thiserror::Error;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Mutex;
use tokio::time::timeout;

use super::config::SshConfig;

#[derive(Debug, Error)]
pub enum SshError {
    #[error("SSH connection failed: {0}")]
    Connect(String),
    #[error("SSH authentication failed: {0}")]
    Auth(String),
    /// Remote command returned non-zero, timed out, or produced unexpected output.
    /// The transport session remains usable.
    #[error("SSH command failed: {0}")]
    Command(String),
    /// TCP/session/channel failure — the shared connection should be re-established.
    #[error("SSH transport error: {0}")]
    Transport(String),
    #[error("SSH key error: {0}")]
    Key(String),
}

impl SshError {
    /// True when the shared SSH session is no longer usable and must reconnect.
    pub fn is_transport_error(&self) -> bool {
        matches!(self, SshError::Connect(_) | SshError::Transport(_))
    }

    /// Transient failure opening a new channel (server MaxSessions, momentary load).
    /// Does not mean the existing TCP/keepalive transport is dead.
    pub fn is_ephemeral_channel_open_failure(&self) -> bool {
        match self {
            SshError::Transport(message) => {
                let lower = message.to_lowercase();
                lower.contains("connectfailed")
                    || lower.contains("failed to open channel")
                    || lower.contains("maximum")
                    || lower.contains("too many")
                    || lower.contains("resource shortage")
                    || lower.contains("channel failure")
                    || lower.contains("open refused")
            }
            _ => false,
        }
    }

    /// Confirmed transport death — not a transient probe channel-open failure.
    pub fn is_fatal_transport_error(&self) -> bool {
        match self {
            SshError::Connect(_) => true,
            SshError::Transport(_) => {
                self.is_transport_error() && !self.is_ephemeral_channel_open_failure()
            }
            _ => false,
        }
    }
}

pub struct ClientHandler;

#[async_trait]
impl Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh_keys::key::PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

pub struct SshConnection {
    session: Arc<Mutex<client::Handle<ClientHandler>>>,
    exec_timeout: Duration,
}

impl SshConnection {
    pub async fn connect(config: &SshConfig) -> Result<Self, SshError> {
        let mut client_config = client::Config::default();
        // Keep the TCP session warm through NAT/firewall idle timeouts.
        client_config.keepalive_interval = Some(Duration::from_secs(15));
        client_config.keepalive_max = 5;
        let client_config = Arc::new(client_config);
        let handler = ClientHandler;

        let connect_future = client::connect(
            client_config,
            (config.host.as_str(), config.port),
            handler,
        );

        let mut session = timeout(
            Duration::from_secs(config.connect_timeout_secs),
            connect_future,
        )
        .await
        .map_err(|_| {
            SshError::Connect(format!(
                "timed out after {}s connecting to {}:{}",
                config.connect_timeout_secs, config.host, config.port
            ))
        })?
        .map_err(|error| SshError::Connect(error.to_string()))?;

        let auth_result = authenticate(config, &mut session).await?;

        if auth_result {
            Ok(Self {
                session: Arc::new(Mutex::new(session)),
                exec_timeout: Duration::from_secs(config.exec_timeout_secs),
            })
        } else {
            Err(SshError::Auth(format!(
                "all authentication methods failed for {}@{}",
                config.user, config.host
            )))
        }
    }

    pub async fn exec(&self, command: &str) -> Result<String, SshError> {
        self.exec_with_timeout(command, self.exec_timeout).await
    }

    pub async fn exec_with_timeout(
        &self,
        command: &str,
        exec_timeout: Duration,
    ) -> Result<String, SshError> {
        timeout(exec_timeout, self.exec_inner(command, None))
            .await
            .map_err(|_| {
                SshError::Command(format!(
                    "command timed out after {}s",
                    exec_timeout.as_secs()
                ))
            })?
    }

    pub async fn exec_with_timeout_stream(
        &self,
        command: &str,
        exec_timeout: Duration,
        on_chunk: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
    ) -> Result<String, SshError> {
        timeout(
            exec_timeout,
            self.exec_inner(command, on_chunk),
        )
        .await
        .map_err(|_| {
            SshError::Command(format!(
                "command timed out after {}s",
                exec_timeout.as_secs()
            ))
        })?
    }

    async fn exec_inner(
        &self,
        command: &str,
        on_chunk: Option<Arc<dyn Fn(String, bool) + Send + Sync>>,
    ) -> Result<String, SshError> {
        // Open with retry — session mutex is held only during open, not during I/O.
        let mut channel = self.open_channel().await?;

        channel
            .exec(true, command.as_bytes())
            .await
            .map_err(|error| SshError::Transport(error.to_string()))?;

        let mut stdout = String::new();
        let mut stderr = String::new();
        let mut exit_code = 0u32;

        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { data }) => {
                    let chunk = String::from_utf8_lossy(&data).to_string();
                    if let Some(callback) = &on_chunk {
                        callback(chunk.clone(), false);
                    }
                    stdout.push_str(&chunk);
                }
                Some(ChannelMsg::ExtendedData { data, .. }) => {
                    let chunk = String::from_utf8_lossy(&data).to_string();
                    if let Some(callback) = &on_chunk {
                        callback(chunk.clone(), true);
                    }
                    stderr.push_str(&chunk);
                }
                Some(ChannelMsg::ExitStatus { exit_status }) => {
                    exit_code = exit_status;
                }
                Some(ChannelMsg::Eof) => break,
                Some(ChannelMsg::Close) => {
                    return Err(SshError::Transport(
                        "exec channel closed before completion".into(),
                    ));
                }
                None => {
                    return Err(SshError::Transport(
                        "exec channel closed unexpectedly".into(),
                    ));
                }
                _ => {}
            }
        }

        if exit_code != 0 {
            let detail = if stderr.is_empty() {
                stdout.trim().to_string()
            } else {
                stderr.trim().to_string()
            };

            return Err(SshError::Command(format!(
                "command exited with status {exit_code}: {detail}"
            )));
        }

        Ok(stdout.trim().to_string())
    }

    pub async fn disconnect(&self) {
        let session = self.session.lock().await;
        let _ = session
            .disconnect(Disconnect::ByApplication, "", "English")
            .await;
    }

    /// Stream bytes to a remote file via SSH channel stdin (no base64 / exec ARG_MAX).
    pub async fn write_remote_file_bytes(
        &self,
        remote_path: &str,
        bytes: &[u8],
        transfer_timeout: Duration,
        mut on_progress: Option<&mut (dyn FnMut(u64, u64) + Send)>,
    ) -> Result<(), SshError> {
        let remote_partial = format!("{remote_path}.partial");
        let cmd = format!(
            "sh -lc 'rm -f {partial} && cat > {partial} && mv {partial} {final}'",
            partial = shell_quote_single(&remote_partial),
            final = shell_quote_single(remote_path),
        );

        timeout(transfer_timeout, async {
            let channel = self.open_channel().await?;
            channel
                .exec(true, cmd.as_bytes())
                .await
                .map_err(|error| SshError::Transport(error.to_string()))?;

            let mut stream = channel.into_stream();
            let total = bytes.len() as u64;
            let mut sent = 0u64;
            const CHUNK: usize = 64 * 1024;

            if let Some(callback) = on_progress.as_mut() {
                callback(0, total);
            }

            for chunk in bytes.chunks(CHUNK) {
                stream
                    .write_all(chunk)
                    .await
                    .map_err(|error| SshError::Transport(format!("upload write failed: {error}")))?;
                sent += chunk.len() as u64;
                if let Some(callback) = on_progress.as_mut() {
                    callback(sent, total);
                }
            }

            stream
                .shutdown()
                .await
                .map_err(|error| SshError::Transport(format!("upload finish failed: {error}")))?;

            // Drain remote stdout/stderr so the channel closes cleanly.
            let mut sink = Vec::new();
            let _ = stream.read_to_end(&mut sink).await;
            Ok(())
        })
        .await
        .map_err(|_| {
            SshError::Command(format!(
                "upload timed out after {}s",
                transfer_timeout.as_secs()
            ))
        })?
    }

    /// Stream a remote file to memory via SSH channel stdout.
    pub async fn read_remote_file_bytes(
        &self,
        remote_path: &str,
        expected_size: Option<u64>,
        transfer_timeout: Duration,
        on_progress: Option<&mut (dyn FnMut(u64, u64) + Send)>,
    ) -> Result<Vec<u8>, SshError> {
        let mut output = if let Some(size) = expected_size {
            Vec::with_capacity(size.min(64 * 1024 * 1024) as usize)
        } else {
            Vec::new()
        };
        self.stream_remote_file_to(
            remote_path,
            expected_size,
            transfer_timeout,
            on_progress,
            &mut |chunk| {
                output.extend_from_slice(chunk);
                Ok(())
            },
        )
        .await?;
        Ok(output)
    }

    /// Stream a remote file directly to a local path (avoids holding the whole file in RAM).
    pub async fn download_remote_file_to_path(
        &self,
        remote_path: &str,
        local_path: &std::path::Path,
        expected_size: Option<u64>,
        transfer_timeout: Duration,
        on_progress: Option<&mut (dyn FnMut(u64, u64) + Send)>,
    ) -> Result<u64, SshError> {
        use std::io::Write;

        if let Some(parent) = local_path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| {
                SshError::Command(format!("create local directory failed: {error}"))
            })?;
        }

        let partial = local_path.with_extension("mesh-partial");
        if partial.exists() {
            let _ = std::fs::remove_file(&partial);
        }

        let mut file = std::fs::File::create(&partial)
            .map_err(|error| SshError::Command(format!("create local file failed: {error}")))?;
        let mut written = 0u64;

        let result = self
            .stream_remote_file_to(
                remote_path,
                expected_size,
                transfer_timeout,
                on_progress,
                &mut |chunk| {
                    file.write_all(chunk).map_err(|error| {
                        SshError::Command(format!("write local file failed: {error}"))
                    })?;
                    written += chunk.len() as u64;
                    Ok(())
                },
            )
            .await;

        drop(file);

        match result {
            Ok(()) => {
                if local_path.exists() {
                    let _ = std::fs::remove_file(local_path);
                }
                std::fs::rename(&partial, local_path).map_err(|error| {
                    SshError::Command(format!("finalize local file failed: {error}"))
                })?;
                Ok(written)
            }
            Err(error) => {
                let _ = std::fs::remove_file(&partial);
                Err(error)
            }
        }
    }

    async fn stream_remote_file_to(
        &self,
        remote_path: &str,
        expected_size: Option<u64>,
        transfer_timeout: Duration,
        mut on_progress: Option<&mut (dyn FnMut(u64, u64) + Send)>,
        on_chunk: &mut (dyn FnMut(&[u8]) -> Result<(), SshError> + Send),
    ) -> Result<(), SshError> {
        let cmd = format!("sh -lc 'cat {}'", shell_quote_single(remote_path));

        timeout(transfer_timeout, async {
            let channel = self.open_channel().await?;
            channel
                .exec(true, cmd.as_bytes())
                .await
                .map_err(|error| SshError::Transport(error.to_string()))?;

            let mut stream = channel.into_stream();
            let mut buf = vec![0u8; 64 * 1024];
            let total = expected_size.unwrap_or(0);
            let mut received = 0u64;

            if let Some(callback) = on_progress.as_mut() {
                callback(0, total);
            }

            loop {
                let n = stream
                    .read(&mut buf)
                    .await
                    .map_err(|error| SshError::Transport(format!("download read failed: {error}")))?;
                if n == 0 {
                    break;
                }
                on_chunk(&buf[..n])?;
                received += n as u64;
                if let Some(callback) = on_progress.as_mut() {
                    callback(received, total.max(received));
                }
            }

            Ok(())
        })
        .await
        .map_err(|_| {
            SshError::Command(format!(
                "download timed out after {}s",
                transfer_timeout.as_secs()
            ))
        })?
    }

    pub async fn open_channel(&self) -> Result<russh::Channel<russh::client::Msg>, SshError> {
        const MAX_ATTEMPTS: u32 = 4;
        let mut attempt = 0u32;
        loop {
            attempt += 1;
            log::debug!("channel_open_session: attempt {attempt}/{MAX_ATTEMPTS}");
            let open_result = {
                let session = self.session.lock().await;
                session.channel_open_session().await
            };

            match open_result {
                Ok(channel) => {
                    log::info!("channel_open_session: success on attempt {attempt}");
                    return Ok(channel);
                }
                Err(error) => {
                    let transport = SshError::Transport(error.to_string());
                    if attempt < MAX_ATTEMPTS && transport.is_ephemeral_channel_open_failure() {
                        let backoff_ms = 150u64 * u64::from(attempt);
                        log::warn!(
                            "channel_open_session: transient failure attempt {attempt}: {transport} — retry in {backoff_ms}ms"
                        );
                        tokio::time::sleep(Duration::from_millis(backoff_ms)).await;
                        continue;
                    }
                    return Err(transport);
                }
            }
        }
    }
}

fn shell_quote_single(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

fn load_key(path: &std::path::Path, passphrase: Option<&str>) -> Result<KeyPair, SshError> {
    russh_keys::load_secret_key(path, passphrase)
        .map_err(|error| SshError::Key(error.to_string()))
}

async fn authenticate(
    config: &SshConfig,
    session: &mut client::Handle<ClientHandler>,
) -> Result<bool, SshError> {
    if let Some(key_path) = &config.key_path {
        let key_pair = load_key(key_path, config.key_passphrase.as_deref())?;
        if session
            .authenticate_publickey(&config.user, Arc::new(key_pair))
            .await
            .map_err(|error| SshError::Auth(error.to_string()))?
        {
            return Ok(true);
        }
    }

    if let Some(password) = &config.password {
        if session
            .authenticate_password(&config.user, password)
            .await
            .map_err(|error| SshError::Auth(error.to_string()))?
        {
            return Ok(true);
        }

        if try_keyboard_interactive(session, &config.user, password).await? {
            return Ok(true);
        }
    }

    if config.key_path.is_none() && config.password.is_none() {
        return Err(SshError::Auth(
            "no SSH_PASSWORD or SSH_KEY_PATH configured".into(),
        ));
    }

    Ok(false)
}

async fn try_keyboard_interactive(
    session: &mut client::Handle<ClientHandler>,
    user: &str,
    password: &str,
) -> Result<bool, SshError> {
    let mut response = session
        .authenticate_keyboard_interactive_start(user, None)
        .await
        .map_err(|error| SshError::Auth(error.to_string()))?;

    loop {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(true),
            KeyboardInteractiveAuthResponse::Failure => return Ok(false),
            KeyboardInteractiveAuthResponse::InfoRequest { prompts, .. } => {
                let answers: Vec<String> = prompts
                    .iter()
                    .map(|prompt| {
                        if prompt.echo {
                            password.to_string()
                        } else {
                            password.to_string()
                        }
                    })
                    .collect();

                response = session
                    .authenticate_keyboard_interactive_respond(answers)
                    .await
                    .map_err(|error| SshError::Auth(error.to_string()))?;
            }
        }
    }
}
