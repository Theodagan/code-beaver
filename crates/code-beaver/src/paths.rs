//! Where the daemon keeps its socket and database.
//!
//! macOS: `~/Library/Application Support/code-beaver/`. Linux: `$XDG_DATA_HOME/code-beaver/`
//! for data and `$XDG_RUNTIME_DIR/code-beaver/` for the socket. `CODE_BEAVER_HOME` overrides
//! both (tests, portable installs). Unix socket paths are limited to ~104 bytes.

use std::path::PathBuf;

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/tmp"))
}

pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("CODE_BEAVER_HOME") {
        return PathBuf::from(dir);
    }
    if cfg!(target_os = "macos") {
        return home().join("Library/Application Support/code-beaver");
    }
    match std::env::var_os("XDG_DATA_HOME") {
        Some(dir) if !dir.is_empty() => PathBuf::from(dir).join("code-beaver"),
        _ => home().join(".local/share/code-beaver"),
    }
}

/// Unix socket paths must fit `sun_path` (104 bytes on macOS, 108 on Linux, NUL included).
const MAX_SOCKET_PATH: usize = 100;

pub fn socket_path() -> PathBuf {
    if let Some(path) = std::env::var_os("CODE_BEAVER_SOCKET") {
        return PathBuf::from(path);
    }
    if std::env::var_os("CODE_BEAVER_HOME").is_none() && !cfg!(target_os = "macos") {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR").filter(|d| !d.is_empty()) {
            let path = PathBuf::from(runtime).join("code-beaver/daemon.sock");
            if path.as_os_str().len() <= MAX_SOCKET_PATH {
                return path;
            }
        }
    }
    let path = data_dir().join("daemon.sock");
    if path.as_os_str().len() <= MAX_SOCKET_PATH {
        return path;
    }
    // Too long for a socket: a short private directory, distinct per user and data directory.
    let uid = unsafe { libc::getuid() };
    let tag = &cb_core::service::sha256_hex(data_dir().as_os_str().as_encoded_bytes())[..12];
    PathBuf::from(format!("/tmp/code-beaver-{uid}-{tag}/daemon.sock"))
}

pub fn database_path() -> PathBuf {
    data_dir().join("store.sqlite3")
}

/// Creates a directory readable only by this user.
pub fn ensure_private_dir(path: &std::path::Path) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700))
}
