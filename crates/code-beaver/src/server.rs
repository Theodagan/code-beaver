//! The daemon: newline-delimited JSON-RPC over a Unix socket.
//!
//! Requests: `{"id": 1, "method": "state.get", "params": {...}}`
//! Replies:  `{"id": 1, "result": ...}` or `{"id": 1, "error": {"message": "..."}}`
//! Events (after `subscribe`): `{"method": "state.changed", "params": {checkoutId, open, ...}}`,
//! `hosts.changed` (the host registry) and `review.queued` (a review waits for a companion).
//!
//! Host plugins announce themselves with `host.register` / `host.update`; the registry lives
//! in memory, per connection, and an entry disappears with its connection.
//!
//! One thread runs the event loop; calls into the engine run one at a time on a blocking
//! thread, so the engine is the single writer. The daemon exits after `idle` with no client.

use crate::db::Db;
use crate::engine::{now, Engine, PROTOCOL, VERSION};
use crate::paths;
use serde_json::{json, Value};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::sync::broadcast;

const MAX_LINE: usize = 64 * 1024 * 1024;

pub struct Options {
    pub idle: Duration,
    pub sweep_every: Duration,
}

impl Default for Options {
    fn default() -> Self {
        let idle = std::env::var("CODE_BEAVER_IDLE_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(30 * 60);
        Options { idle: Duration::from_secs(idle), sweep_every: Duration::from_secs(60 * 60) }
    }
}

struct Shared {
    engine: Mutex<Engine>,
    events: broadcast::Sender<Value>,
    clients: AtomicUsize,
    last_seen: Mutex<Instant>,
    uid: u32,
    /// Connected host plugins, by connection id.
    hosts: Mutex<BTreeMap<u64, Value>>,
    next_connection: AtomicU64,
}

impl Shared {
    fn hosts_list(&self) -> Value {
        Value::Array(self.hosts.lock().unwrap().values().cloned().collect())
    }
    fn hosts_changed(&self) {
        let _ = self.events.send(json!({ "method": "hosts.changed", "params": { "hosts": self.hosts_list() } }));
    }
    /// A connected host of this kind that runs reviews for `directory`.
    fn serves(&self, host: &str, directory: &str) -> bool {
        self.hosts.lock().unwrap().values().any(|entry| {
            entry["host"] == host
                && entry["companion"] == true
                && entry["directories"].as_array().is_some_and(|dirs| {
                    dirs.iter().filter_map(Value::as_str).any(|d| d == "*" || directory == d || directory.starts_with(&format!("{d}/")))
                })
        })
    }
}

/// Holds an exclusive lock on the data directory for the daemon's lifetime.
fn lock_instance(dir: &std::path::Path) -> std::io::Result<std::fs::File> {
    let file = std::fs::OpenOptions::new().create(true).write(true).truncate(false).open(dir.join("daemon.lock"))?;
    let locked = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0;
    if !locked {
        return Err(std::io::Error::new(std::io::ErrorKind::AddrInUse, "another Code Beaver daemon is running"));
    }
    Ok(file)
}

pub fn run(options: Options) -> Result<(), String> {
    let dir = paths::data_dir();
    paths::ensure_private_dir(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
    let socket = paths::socket_path();
    if let Some(parent) = socket.parent().filter(|p| !p.as_os_str().is_empty()) {
        paths::ensure_private_dir(parent).map_err(|e| format!("Cannot create {}: {e}", parent.display()))?;
    }
    let _lock = match lock_instance(&dir) {
        Ok(lock) => lock,
        Err(e) if e.kind() == std::io::ErrorKind::AddrInUse => {
            eprintln!("code-beaver: a daemon is already running ({})", socket.display());
            return Ok(());
        }
        Err(e) => return Err(format!("Cannot lock {}: {e}", dir.display())),
    };
    let db = Db::open(&paths::database_path()).map_err(|e| e.0)?;
    let binary = std::env::current_exe()
        .ok()
        .and_then(|p| std::fs::canonicalize(p).ok())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "code-beaver".into());
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .max_blocking_threads(2)
        .build()
        .map_err(|e| e.to_string())?;
    runtime.block_on(serve(Engine::new(db, binary), socket, options))
}

async fn serve(engine: Engine, socket: std::path::PathBuf, options: Options) -> Result<(), String> {
    let _ = std::fs::remove_file(&socket);
    let listener = UnixListener::bind(&socket).map_err(|e| format!("Cannot listen on {}: {e}", socket.display()))?;
    let _ = std::fs::set_permissions(&socket, std::fs::Permissions::from_mode(0o600));
    let (events, _) = broadcast::channel(256);
    let shared = Arc::new(Shared {
        engine: Mutex::new(engine),
        events,
        clients: AtomicUsize::new(0),
        last_seen: Mutex::new(Instant::now()),
        uid: unsafe { libc::getuid() },
        hosts: Mutex::new(BTreeMap::new()),
        next_connection: AtomicU64::new(1),
    });
    eprintln!("code-beaver {VERSION}: listening on {}", socket.display());

    // Retention sweep now and then periodically.
    {
        let shared = shared.clone();
        tokio::spawn(async move {
            loop {
                let worker = shared.clone();
                let changed = tokio::task::spawn_blocking(move || worker.engine.lock().map(|e| e.sweep()).unwrap_or_default())
                    .await
                    .unwrap_or_default();
                for summary in changed {
                    let _ = shared.events.send(json!({ "method": "state.changed", "params": summary }));
                }
                tokio::time::sleep(options.sweep_every).await;
            }
        });
    }

    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).map_err(|e| e.to_string())?;
    let mut interrupt = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt()).map_err(|e| e.to_string())?;
    // Coarse on purpose: each tick wakes the CPU. Exit happens within a minute of going idle.
    let mut idle_check = tokio::time::interval(Duration::from_secs(60).min(options.idle));
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let Ok((stream, _)) = accepted else { continue };
                let same_user = stream.peer_cred().map(|c| c.uid() == shared.uid).unwrap_or(false);
                if !same_user { continue }
                shared.clients.fetch_add(1, Ordering::SeqCst);
                let shared = shared.clone();
                tokio::spawn(async move {
                    let _ = connection(stream, shared.clone()).await;
                    shared.clients.fetch_sub(1, Ordering::SeqCst);
                    *shared.last_seen.lock().unwrap() = Instant::now();
                });
            }
            _ = idle_check.tick() => {
                let idle_for = shared.last_seen.lock().unwrap().elapsed();
                if shared.clients.load(Ordering::SeqCst) == 0 && idle_for >= options.idle {
                    eprintln!("code-beaver: idle for {}s, exiting", idle_for.as_secs());
                    break;
                }
            }
            _ = terminate.recv() => break,
            _ = interrupt.recv() => break,
        }
    }
    let _ = std::fs::remove_file(&socket);
    Ok(())
}

/// Answers the registry methods; None when `method` is an engine method.
fn registry(shared: &Shared, connection: u64, method: &str, params: &Value) -> Option<Result<Value, String>> {
    let tag = format!("conn-{connection}");
    match method {
        "host.register" | "host.update" => {
            let Some(fields) = params.as_object() else { return Some(Err("Invalid host registration".into())) };
            let mut hosts = shared.hosts.lock().unwrap();
            if method == "host.update" && !hosts.contains_key(&connection) {
                return Some(Err("Register this host before updating it".into()));
            }
            if method == "host.register" && !fields.get("host").and_then(Value::as_str).is_some_and(|h| !h.trim().is_empty()) {
                return Some(Err("host is required".into()));
            }
            let entry = hosts.entry(connection).or_insert_with(|| json!({}));
            for (key, value) in fields {
                if key != "connection" {
                    entry[key] = value.clone();
                }
            }
            entry["connection"] = json!(tag);
            drop(hosts);
            shared.hosts_changed();
            Some(Ok(json!({ "connection": tag })))
        }
        "hosts.list" => Some(Ok(json!({ "hosts": shared.hosts_list(), "connection": tag }))),
        _ => None,
    }
}

async fn connection(stream: UnixStream, shared: Arc<Shared>) -> std::io::Result<()> {
    let connection_id = shared.next_connection.fetch_add(1, Ordering::SeqCst);
    let (read, mut write) = stream.into_split();
    let mut lines = BufReader::new(read);
    let (out_tx, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    let writer = tokio::spawn(async move {
        while let Some(line) = out_rx.recv().await {
            if write.write_all(line.as_bytes()).await.is_err() {
                break;
            }
        }
    });
    let mut subscription: Option<tokio::task::JoinHandle<()>> = None;
    let mut buffer = String::new();
    loop {
        buffer.clear();
        let read = lines.read_line(&mut buffer).await?;
        if read == 0 {
            break;
        }
        if buffer.len() > MAX_LINE {
            break;
        }
        *shared.last_seen.lock().unwrap() = Instant::now();
        let message: Value = match serde_json::from_str(buffer.trim()) {
            Ok(value) => value,
            Err(e) => {
                let _ = out_tx.send(format!("{}\n", json!({ "id": null, "error": { "message": format!("Invalid JSON: {e}") } })));
                continue;
            }
        };
        let id = message.get("id").cloned().unwrap_or(Value::Null);
        let method = message.get("method").and_then(Value::as_str).unwrap_or("").to_string();
        let params = message.get("params").cloned().unwrap_or(json!({}));
        if method == "subscribe" {
            if subscription.is_none() {
                let mut events = shared.events.subscribe();
                let out = out_tx.clone();
                subscription = Some(tokio::spawn(async move {
                    while let Ok(event) = events.recv().await {
                        if out.send(format!("{event}\n")).is_err() {
                            break;
                        }
                    }
                }));
            }
            let _ = out_tx.send(format!("{}\n", json!({ "id": id, "result": { "subscribed": true, "protocol": PROTOCOL } })));
            continue;
        }
        if method == "shutdown" {
            let _ = out_tx.send(format!("{}\n", json!({ "id": id, "result": { "ok": true } })));
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _ = std::fs::remove_file(paths::socket_path());
            std::process::exit(0);
        }
        if let Some(answer) = registry(&shared, connection_id, &method, &params) {
            let reply = match answer {
                Ok(result) => json!({ "id": id, "result": result }),
                Err(message) => json!({ "id": id, "error": { "message": message } }),
            };
            if out_tx.send(format!("{reply}\n")).is_err() {
                break;
            }
            continue;
        }
        let mut params = params;
        let queued_for = if method == "review.start" { params.get("host").and_then(Value::as_str).map(str::to_string) } else { None };
        if let Some(host) = &queued_for {
            let directory = params.get("directory").and_then(Value::as_str).unwrap_or_default();
            let canonical = std::fs::canonicalize(directory).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
            if !shared.serves(host, &canonical) {
                let reply = json!({ "id": id, "error": { "message": format!("No {host} companion serves this checkout. Open it in {host} with the Code Beaver plugin to run reviews.") } });
                if out_tx.send(format!("{reply}\n")).is_err() {
                    break;
                }
                continue;
            }
        }
        if method == "review.claim" {
            // The claimant is this connection, so a claim dies visibly with its host.
            params["claimant"] = json!(format!("conn-{connection_id}"));
        }
        let worker = shared.clone();
        let started = now();
        let call = method.clone();
        let call_params = params.clone();
        let outcome = tokio::task::spawn_blocking(move || {
            let engine = worker.engine.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            engine.handle(&call, &call_params)
        })
        .await;
        if let (Some(host), Ok(Ok(outcome))) = (&queued_for, &outcome) {
            let request = &outcome.result["request"];
            if request["status"] == "queued" {
                let _ = shared.events.send(json!({ "method": "review.queued", "params": {
                    "requestId": request["id"], "host": host, "directory": params.get("directory"),
                    "checkoutId": outcome.changed.as_ref().and_then(|c| c.get("checkoutId")).cloned(),
                }}));
            }
        }
        let reply = match outcome {
            Ok(Ok(outcome)) => {
                if let Some(summary) = outcome.changed {
                    let _ = shared.events.send(json!({ "method": "state.changed", "params": summary }));
                }
                json!({ "id": id, "result": outcome.result })
            }
            Ok(Err(error)) => json!({ "id": id, "error": { "message": error.0 } }),
            Err(_) => json!({ "id": id, "error": { "message": "Internal error" } }),
        };
        let _ = started;
        if out_tx.send(format!("{reply}\n")).is_err() {
            break;
        }
    }
    if let Some(task) = subscription {
        task.abort();
    }
    if shared.hosts.lock().unwrap().remove(&connection_id).is_some() {
        shared.hosts_changed();
    }
    drop(out_tx);
    let _ = writer.await;
    Ok(())
}
