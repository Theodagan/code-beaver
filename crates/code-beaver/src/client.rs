//! A blocking client for the CLI. Starts the daemon on demand when nothing is listening.

use crate::paths;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

pub struct Client {
    stream: UnixStream,
    reader: BufReader<UnixStream>,
    next: u64,
}

fn spawn_daemon() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let dir = paths::data_dir();
    paths::ensure_private_dir(&dir).map_err(|e| e.to_string())?;
    let log = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("daemon.log"))
        .map_err(|e| e.to_string())?;
    let mut command = Command::new(exe);
    command
        .arg("daemon")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log);
    // Detach from the caller's session so the daemon outlives it.
    unsafe {
        command.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    command.spawn().map_err(|e| format!("Could not start the Code Beaver daemon: {e}"))?;
    Ok(())
}

impl Client {
    pub fn connect(start: bool) -> Result<Client, String> {
        let socket = paths::socket_path();
        let open = |s: &std::path::Path| UnixStream::connect(s);
        let stream = match open(&socket) {
            Ok(stream) => stream,
            Err(_) if start => {
                spawn_daemon()?;
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    match open(&socket) {
                        Ok(stream) => break stream,
                        Err(e) if Instant::now() > deadline => {
                            return Err(format!("Code Beaver daemon did not start ({}): {e}", socket.display()))
                        }
                        Err(_) => std::thread::sleep(Duration::from_millis(25)),
                    }
                }
            }
            Err(e) => return Err(format!("Code Beaver daemon is not running ({}): {e}", socket.display())),
        };
        let reader = BufReader::new(stream.try_clone().map_err(|e| e.to_string())?);
        Ok(Client { stream, reader, next: 1 })
    }

    pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.next;
        self.next += 1;
        let line = format!("{}\n", json!({ "id": id, "method": method, "params": params }));
        self.stream.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
        loop {
            let mut reply = String::new();
            if self.reader.read_line(&mut reply).map_err(|e| e.to_string())? == 0 {
                return Err("The Code Beaver daemon closed the connection".into());
            }
            let value: Value = serde_json::from_str(reply.trim()).map_err(|e| e.to_string())?;
            if value.get("id") != Some(&json!(id)) {
                continue; // an event or a stale reply
            }
            if let Some(error) = value.get("error") {
                return Err(error.get("message").and_then(Value::as_str).unwrap_or("Unknown error").to_string());
            }
            return Ok(value.get("result").cloned().unwrap_or(Value::Null));
        }
    }
}
