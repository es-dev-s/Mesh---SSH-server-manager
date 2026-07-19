use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde::Serialize;

const SKIP_DIR_NAMES: &[&str] = &[
    "node_modules",
    ".git",
    "vendor",
    "target",
    "dist",
    ".next",
    ".turbo",
    "__pycache__",
];

const MAX_SCAN_DEPTH: usize = 6;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeployStackDetection {
    pub detected: bool,
    pub stack: String,
    pub project_root: String,
    pub main_path: Option<String>,
    pub install_command: String,
    pub build_command: String,
    pub start_command: String,
    pub summary: String,
}

pub fn detect_deploy_stack(path: &str) -> Result<DeployStackDetection, String> {
    let base = Path::new(path.trim());
    if !base.exists() {
        return Err(format!("Path not found: {}", base.display()));
    }
    if !base.is_dir() {
        return Err(format!("Not a directory: {}", base.display()));
    }

    let project_root = find_project_root(base);
    let app_dir = base.join(&project_root);
    detect_in_directory(base, &app_dir, &project_root)
}

fn find_project_root(base: &Path) -> String {
    if is_project_marker_dir(base) {
        return ".".to_string();
    }

    let mut candidates: Vec<(usize, PathBuf)> = Vec::new();
    collect_project_markers(base, base, 0, &mut candidates);

    candidates.sort_by_key(|(depth, path)| (*depth, path.components().count()));

    for (_, marker_path) in candidates {
        if let Ok(relative) = marker_path.strip_prefix(base) {
            let root = relative
                .parent()
                .map(|parent| normalize_relative_root(parent))
                .unwrap_or_else(|| ".".to_string());
            return root;
        }
    }

    ".".to_string()
}

fn collect_project_markers(
    base: &Path,
    current: &Path,
    depth: usize,
    out: &mut Vec<(usize, PathBuf)>,
) {
    if depth > MAX_SCAN_DEPTH {
        return;
    }

    let entries = match fs::read_dir(current) {
        Ok(entries) => entries,
        Err(_) => return,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => continue,
        };

        if file_type.is_dir() {
            let name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
            if SKIP_DIR_NAMES.contains(&name) || name.starts_with('.') && name != "." {
                if name != ".github" {
                    continue;
                }
            }
            collect_project_markers(base, &path, depth + 1, out);
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        let file_name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
        if file_name == "go.mod" || file_name == "package.json" {
            out.push((depth, path));
        }
    }
}

fn is_project_marker_dir(dir: &Path) -> bool {
    dir.join("go.mod").is_file()
        || dir.join("package.json").is_file()
        || has_root_go_main(dir)
}

fn has_root_go_main(dir: &Path) -> bool {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return false,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|value| value.to_str()) != Some("go") {
            continue;
        }
        if file_contains_package_main(&path) {
            return true;
        }
    }

    false
}

fn go_binary_name(pkg: &str) -> String {
    let name = pkg.trim_end_matches('/').rsplit('/').next().unwrap_or("app");
    match name {
        "." | "..." | "cmd" => "app".into(),
        other => other.into(),
    }
}

fn detect_in_directory(
    base: &Path,
    app_dir: &Path,
    project_root: &str,
) -> Result<DeployStackDetection, String> {
    if app_dir.join("go.mod").is_file() || has_root_go_main(app_dir) || has_any_go_files(app_dir) {
        let main_path = find_go_build_package(app_dir);
        let binary_name = go_binary_name(&main_path);
        let build_command =
            format!(r#"go build -ldflags="-w -s" -o out {main_path}"#);
        let start_command = "./out".into();
        let summary = if project_root == "." {
            format!("Go — building {binary_name} ({main_path}) → ./out")
        } else {
            format!("Go — root `{project_root}`, building {binary_name} ({main_path}) → ./out")
        };

        return Ok(DeployStackDetection {
            detected: true,
            stack: "go".into(),
            project_root: project_root.to_string(),
            main_path: Some(main_path),
            install_command: "go mod download".into(),
            build_command,
            start_command,
            summary,
        });
    }

    if app_dir.join("package.json").is_file() {
        let raw = fs::read_to_string(app_dir.join("package.json"))
            .map_err(|error| format!("Failed to read package.json: {error}"))?;
        let node = detect_node_stack(app_dir, &raw);
        let parsed = parse_package_json(&raw);
        let summary = if project_root == "." {
            format!("{} — auto-detected", node.stack_label)
        } else {
            format!("{} — root `{project_root}`", node.stack_label)
        };

        let main_path = parsed
            .name
            .filter(|value| !value.trim().is_empty())
            .or_else(|| {
                app_dir
                    .file_name()
                    .and_then(|value| value.to_str())
                    .map(str::to_string)
            });

        return Ok(DeployStackDetection {
            detected: true,
            stack: node.stack_id,
            project_root: project_root.to_string(),
            main_path,
            install_command: node.install_command,
            build_command: node.build_command,
            start_command: node.start_command,
            summary,
        });
    }

    Ok(DeployStackDetection {
        detected: false,
        stack: "unknown".into(),
        project_root: project_root.to_string(),
        main_path: None,
        install_command: String::new(),
        build_command: String::new(),
        start_command: String::new(),
        summary: if project_root == "." {
            "No Go or Node.js project found — set build/start commands manually".into()
        } else {
            format!(
                "No Go or Node.js project found in `{project_root}` — set commands manually"
            )
        },
    })
}

#[derive(Debug, Default, Deserialize)]
struct PackageJson {
    name: Option<String>,
    #[serde(default)]
    scripts: HashMap<String, String>,
}

struct NodeStack {
    stack_id: String,
    stack_label: String,
    install_command: String,
    build_command: String,
    start_command: String,
}

enum PackageManager {
    Npm,
    Yarn,
    Pnpm,
}

impl PackageManager {
    fn detect(app_dir: &Path) -> Self {
        if app_dir.join("pnpm-lock.yaml").is_file() {
            Self::Pnpm
        } else if app_dir.join("yarn.lock").is_file() {
            Self::Yarn
        } else {
            Self::Npm
        }
    }

    fn label(&self) -> &'static str {
        match self {
            Self::Npm => "npm",
            Self::Yarn => "yarn",
            Self::Pnpm => "pnpm",
        }
    }

    fn install_command(&self, app_dir: &Path) -> String {
        match self {
            Self::Pnpm => "pnpm install --frozen-lockfile".into(),
            Self::Yarn => "yarn install --frozen-lockfile".into(),
            Self::Npm if app_dir.join("package-lock.json").is_file() => "npm ci".into(),
            Self::Npm => "npm install".into(),
        }
    }

    fn run_script(&self, script: &str) -> String {
        match self {
            Self::Pnpm => format!("pnpm run {script}"),
            Self::Yarn if script == "start" => "yarn start".into(),
            Self::Yarn => format!("yarn {script}"),
            Self::Npm if script == "start" => "npm start".into(),
            Self::Npm => format!("npm run {script}"),
        }
    }
}

fn parse_package_json(raw: &str) -> PackageJson {
    serde_json::from_str(raw).unwrap_or_default()
}

fn has_script(scripts: &HashMap<String, String>, name: &str) -> bool {
    scripts.contains_key(name)
}

fn detect_node_stack(app_dir: &Path, package_json: &str) -> NodeStack {
    let parsed = parse_package_json(package_json);
    let pm = PackageManager::detect(app_dir);
    let pm_label = pm.label();
    let install_command = pm.install_command(app_dir);

    let is_next = package_json.contains("\"next\"")
        || app_dir.join("next.config.js").is_file()
        || app_dir.join("next.config.mjs").is_file()
        || app_dir.join("next.config.ts").is_file();
    let is_vite = package_json.contains("\"vite\"")
        || app_dir.join("vite.config.js").is_file()
        || app_dir.join("vite.config.ts").is_file();
    let has_build = has_script(&parsed.scripts, "build") || package_json.contains("\"build\"");

    if is_next {
        let build_command = pm.run_script("build");
        let start_command = if has_script(&parsed.scripts, "start") {
            pm.run_script("start")
        } else {
            pm.run_script("start")
        };
        return NodeStack {
            stack_id: "next".into(),
            stack_label: format!("Next.js ({pm_label})"),
            install_command,
            build_command,
            start_command,
        };
    }

    if is_vite {
        let build_command = pm.run_script("build");
        let start_command = match pm {
            PackageManager::Pnpm => {
                "pnpm run preview -- --host 0.0.0.0 --port ${PORT:-4173}".into()
            }
            PackageManager::Yarn => {
                "yarn preview --host 0.0.0.0 --port ${PORT:-4173}".into()
            }
            PackageManager::Npm => {
                "npm run preview -- --host 0.0.0.0 --port ${PORT:-4173}".into()
            }
        };
        return NodeStack {
            stack_id: "vite".into(),
            stack_label: format!("Vite ({pm_label})"),
            install_command,
            build_command,
            start_command,
        };
    }

    if has_build {
        return NodeStack {
            stack_id: "node".into(),
            stack_label: format!("Node.js ({pm_label})"),
            install_command,
            build_command: pm.run_script("build"),
            start_command: if has_script(&parsed.scripts, "start") {
                pm.run_script("start")
            } else {
                pm.run_script("start")
            },
        };
    }

    NodeStack {
        stack_id: "node".into(),
        stack_label: format!("Node.js ({pm_label})"),
        install_command,
        build_command: String::new(),
        start_command: pm.run_script("start"),
    }
}

fn find_go_build_package(dir: &Path) -> String {
    if has_root_go_main(dir) {
        return ".".into();
    }

    if dir.join("cmd/main.go").is_file() {
        return "./cmd".into();
    }

    if dir.join("cmd").is_dir() {
        if has_package_main_in_dir(&dir.join("cmd")) {
            return "./cmd".into();
        }

        let mut cmd_mains = Vec::new();
        if let Ok(entries) = fs::read_dir(dir.join("cmd")) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() && path.join("main.go").is_file() {
                    cmd_mains.push(format!(
                        "./cmd/{}",
                        path.file_name()
                            .and_then(|value| value.to_str())
                            .unwrap_or("")
                    ));
                }
            }
        }

        match cmd_mains.len() {
            0 => {}
            1 => return cmd_mains[0].clone(),
            _ => return "./cmd/...".into(),
        }
    }

    if let Some(main_go) = find_main_go_recursive(dir) {
        let parent = main_go
            .parent()
            .map(|value| value.strip_prefix(dir).unwrap_or(value))
            .unwrap_or(Path::new("."));
        return format!("./{}", normalize_relative_root(parent));
    }

    "./...".into()
}

fn find_main_go_recursive(dir: &Path) -> Option<PathBuf> {
    walk_for_main_go(dir, 0)
}

fn walk_for_main_go(current: &Path, depth: usize) -> Option<PathBuf> {
    if depth > MAX_SCAN_DEPTH {
        return None;
    }

    let entries = fs::read_dir(current).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let file_type = entry.file_type().ok()?;

        if file_type.is_dir() {
            let name = path.file_name().and_then(|value| value.to_str()).unwrap_or("");
            if SKIP_DIR_NAMES.contains(&name) || name == "vendor" {
                continue;
            }
            if let Some(found) = walk_for_main_go(&path, depth + 1) {
                return Some(found);
            }
            continue;
        }

        if !file_type.is_file() {
            continue;
        }

        if path.extension().and_then(|value| value.to_str()) != Some("go") {
            continue;
        }
        if path
            .file_name()
            .and_then(|value| value.to_str())
            .is_some_and(|name| name.ends_with("_test.go"))
        {
            continue;
        }
        if file_contains_package_main(&path) {
            return Some(path);
        }
    }

    None
}

fn has_any_go_files(dir: &Path) -> bool {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return false,
    };

    entries.flatten().any(|entry| {
        entry
            .path()
            .extension()
            .and_then(|value| value.to_str())
            == Some("go")
    })
}

fn has_package_main_in_dir(dir: &Path) -> bool {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return false,
    };

    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|value| value.to_str()) != Some("go") {
            continue;
        }
        if file_contains_package_main(&path) {
            return true;
        }
    }

    false
}

fn file_contains_package_main(path: &Path) -> bool {
    let content = match fs::read_to_string(path) {
        Ok(content) => content,
        Err(_) => return false,
    };

    content
        .lines()
        .any(|line| line.trim() == "package main" || line.starts_with("package main "))
}

fn normalize_relative_root(path: &Path) -> String {
    let mut parts = Vec::new();
    for component in path.components() {
        if let std::path::Component::Normal(name) = component {
            parts.push(name.to_string_lossy().to_string());
        }
    }

    if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn detects_cmd_signaling_layout_like_railway() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("target")
            .join("mesh-stack-detect-fixture");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("cmd/signaling")).unwrap();
        std::fs::write(root.join("go.mod"), "module example.com/test\n\ngo 1.23\n").unwrap();
        std::fs::write(root.join("cmd/signaling/main.go"), "package main\nfunc main() {}\n").unwrap();

        let detection = detect_deploy_stack(root.to_str().unwrap()).unwrap();
        assert!(detection.detected);
        assert_eq!(detection.main_path.as_deref(), Some("./cmd/signaling"));
        assert_eq!(detection.install_command, "go mod download");
        assert!(detection.build_command.contains("./cmd/signaling"));
        assert_eq!(detection.start_command, "./out");
    }

    #[test]
    fn detects_nextjs_layout() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("target")
            .join("mesh-stack-detect-next-fixture");
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"my-web","scripts":{"build":"next build","start":"next start"},"dependencies":{"next":"14.0.0"}}"#,
        )
        .unwrap();
        std::fs::write(root.join("package-lock.json"), "{}\n").unwrap();

        let detection = detect_deploy_stack(root.to_str().unwrap()).unwrap();
        assert!(detection.detected);
        assert_eq!(detection.stack, "next");
        assert_eq!(detection.install_command, "npm ci");
        assert_eq!(detection.build_command, "npm run build");
        assert_eq!(detection.start_command, "npm start");
    }
}
