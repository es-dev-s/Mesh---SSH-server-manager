use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::store::AppStore;

use super::config::{self, ConfigError, SshConfig};

const ACTIVE_PROFILE_KEY: &str = "ssh:active_profile_id";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshProfileRecord {
    pub id: String,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub password: Option<String>,
    pub key_path: Option<String>,
    pub key_passphrase: Option<String>,
    pub dns_ip: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshProfileListItem {
    pub id: String,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub is_active: bool,
    pub has_password: bool,
    pub has_key: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveSshProfileInput {
    pub id: Option<String>,
    pub name: String,
    pub user: String,
    pub host: String,
    pub port: u16,
    pub password: Option<String>,
    pub key_path: Option<String>,
    pub key_passphrase: Option<String>,
    pub dns_ip: Option<String>,
    pub set_active: Option<bool>,
}

pub fn init(store: &AppStore) -> Result<(), String> {
    migrate_from_env_if_empty(store)
}

pub fn list_profiles(store: &AppStore) -> Result<Vec<SshProfileListItem>, String> {
    let active_id = active_profile_id(store)?;
    store.with_conn(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id, name, user, host, port, password, key_path
                 FROM ssh_profiles
                 ORDER BY sort_order ASC, created_at ASC",
            )
            .map_err(|error| error.to_string())?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, u16>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            })
            .map_err(|error| error.to_string())?;

        let mut profiles = Vec::new();
        for row in rows {
            let (id, name, user, host, port, password, key_path) =
                row.map_err(|error| error.to_string())?;
            profiles.push(SshProfileListItem {
                is_active: active_id.as_deref() == Some(id.as_str()),
                has_password: password.filter(|value| !value.is_empty()).is_some(),
                has_key: key_path.filter(|value| !value.is_empty()).is_some(),
                id,
                name,
                user,
                host,
                port,
            });
        }
        Ok(profiles)
    })
}

pub fn get_profile(store: &AppStore, id: &str) -> Result<SshProfileRecord, String> {
    store.with_conn(|conn| {
        conn.query_row(
            "SELECT id, name, user, host, port, password, key_path, key_passphrase, dns_ip
             FROM ssh_profiles WHERE id = ?1",
            [id],
            |row| {
                Ok(SshProfileRecord {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    user: row.get(2)?,
                    host: row.get(3)?,
                    port: row.get(4)?,
                    password: row.get(5)?,
                    key_path: row.get(6)?,
                    key_passphrase: row.get(7)?,
                    dns_ip: row.get(8)?,
                })
            },
        )
        .map_err(|error| error.to_string())
    })
}

pub fn save_profile(store: &AppStore, input: SaveSshProfileInput) -> Result<SshProfileRecord, String> {
    let name = input.name.trim();
    let user = input.user.trim();
    let host = input.host.trim();
    if name.is_empty() || user.is_empty() || host.is_empty() {
        return Err("Name, user, and host are required.".into());
    }
    if input.port == 0 {
        return Err("Port must be greater than zero.".into());
    }

    let id = input
        .id
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(new_profile_id);

    let existing = get_profile(store, &id).ok();
    let password = merge_secret(input.password, existing.as_ref().and_then(|p| p.password.clone()));
    let key_passphrase = merge_secret(
        input.key_passphrase,
        existing
            .as_ref()
            .and_then(|profile| profile.key_passphrase.clone()),
    );
    let key_path = input
        .key_path
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    if password.is_none() && key_path.is_none() {
        return Err("Set a password or SSH key path for authentication.".into());
    }

    let dns_ip = input
        .dns_ip
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO ssh_profiles (
                id, name, user, host, port, password, key_path, key_passphrase, dns_ip, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, strftime('%s','now'))
             ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                user = excluded.user,
                host = excluded.host,
                port = excluded.port,
                password = excluded.password,
                key_path = excluded.key_path,
                key_passphrase = excluded.key_passphrase,
                dns_ip = excluded.dns_ip,
                updated_at = excluded.updated_at",
            rusqlite::params![
                id,
                name,
                user,
                host,
                input.port,
                password,
                key_path,
                key_passphrase,
                dns_ip,
            ],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })?;

    if input.set_active.unwrap_or(false) || active_profile_id(store)?.is_none() {
        set_active_profile(store, &id)?;
    }

    get_profile(store, &id)
}

pub fn delete_profile(store: &AppStore, id: &str) -> Result<(), String> {
    let active = active_profile_id(store)?;
    store.with_conn(|conn| {
        conn.execute("DELETE FROM ssh_profiles WHERE id = ?1", [id])
            .map_err(|error| error.to_string())?;
        Ok(())
    })?;

    if active.as_deref() == Some(id) {
        store.delete(ACTIVE_PROFILE_KEY)?;
        if let Ok(profiles) = list_profiles(store) {
            if let Some(first) = profiles.first() {
                set_active_profile(store, &first.id)?;
            }
        }
    }

    Ok(())
}

pub fn set_active_profile(store: &AppStore, id: &str) -> Result<(), String> {
    get_profile(store, id)?;
    store.set(ACTIVE_PROFILE_KEY, id)
}

pub fn active_profile_id(store: &AppStore) -> Result<Option<String>, String> {
    store.get(ACTIVE_PROFILE_KEY)
}

pub fn active_ssh_config(store: &AppStore) -> Result<SshConfig, String> {
    let active_id = active_profile_id(store)?
        .ok_or_else(|| "No active SSH profile — add one in Settings.".to_string())?;
    let profile = get_profile(store, &active_id)?;
    profile_to_ssh_config(&profile).map_err(|error| error.to_string())
}

pub fn migrate_from_env_if_empty(store: &AppStore) -> Result<(), String> {
    let count: i64 = store.with_conn(|conn| {
        conn.query_row("SELECT COUNT(*) FROM ssh_profiles", [], |row| row.get(0))
            .map_err(|error| error.to_string())
    })?;

    if count > 0 {
        if active_profile_id(store)?.is_none() {
            let profiles = list_profiles(store)?;
            if let Some(first) = profiles.first() {
                set_active_profile(store, &first.id)?;
            }
        }
        return Ok(());
    }

    let env_config = match config::load_ssh_config() {
        Ok(config) => config,
        Err(_) => return Ok(()),
    };

    let profile = SshProfileRecord {
        id: new_profile_id(),
        name: env_config.name.clone(),
        user: env_config.user.clone(),
        host: env_config.host.clone(),
        port: env_config.port,
        password: env_config.password.clone(),
        key_path: env_config
            .key_path
            .as_ref()
            .map(|path| path.display().to_string()),
        key_passphrase: env_config.key_passphrase.clone(),
        dns_ip: Some(env_config.dns_ip.clone()),
    };

    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO ssh_profiles (
                id, name, user, host, port, password, key_path, key_passphrase, dns_ip
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                profile.id,
                profile.name,
                profile.user,
                profile.host,
                profile.port,
                profile.password,
                profile.key_path,
                profile.key_passphrase,
                profile.dns_ip,
            ],
        )
        .map_err(|error| error.to_string())?;
        Ok(())
    })?;

    set_active_profile(store, &profile.id)
}

fn profile_to_ssh_config(profile: &SshProfileRecord) -> Result<SshConfig, ConfigError> {
    let password = profile.password.clone().filter(|value| !value.is_empty());
    let key_path = profile
        .key_path
        .as_ref()
        .filter(|value| !value.is_empty())
        .map(PathBuf::from);

    if password.is_none() && key_path.is_none() {
        return Err(ConfigError::MissingAuth);
    }

    if let Some(ref path) = key_path {
        if !path.exists() {
            return Err(ConfigError::KeyNotFound(path.display().to_string()));
        }
    }

    let dns_ip = profile
        .dns_ip
        .clone()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| profile.host.clone());

    Ok(SshConfig {
        name: profile.name.clone(),
        user: profile.user.clone(),
        host: profile.host.clone(),
        port: profile.port,
        password,
        key_path,
        key_passphrase: profile.key_passphrase.clone(),
        dns_ip,
        ..config::default_timing()
    })
}

fn merge_secret(incoming: Option<String>, existing: Option<String>) -> Option<String> {
    match incoming {
        Some(value) if value.trim().is_empty() => existing,
        Some(value) => Some(value),
        None => existing,
    }
}

fn new_profile_id() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    format!("p{nanos:x}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_secret_keeps_existing_when_blank() {
        assert_eq!(
            merge_secret(Some("".into()), Some("secret".into())),
            Some("secret".into())
        );
    }
}
