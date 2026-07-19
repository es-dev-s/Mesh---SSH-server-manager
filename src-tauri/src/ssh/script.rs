use base64::{engine::general_purpose::STANDARD, Engine as _};

/// Wrap a bash script body so it is never passed through nested `sh -lc '...'` quoting.
/// Pipes, single quotes, and `$()` in the body are safe inside the base64 payload.
pub fn wrap_bash(body: &str) -> String {
    let encoded = STANDARD.encode(body.as_bytes());
    format!("sh -lc \"echo '{encoded}' | base64 -d | bash\"")
}

/// Escape a value for use inside bash double quotes.
pub fn bash_double_quoted(value: &str) -> String {
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wrap_bash_preserves_pipes_in_body() {
        let body = "echo MESH_PM2_PORT|mesh-my-app|8080";
        let wrapped = wrap_bash(body);
        assert!(wrapped.contains("base64 -d | bash"));
        assert!(!wrapped.contains("MESH_PM2_PORT|mesh-my-app"));
    }
}
