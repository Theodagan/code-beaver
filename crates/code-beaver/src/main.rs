//! `code-beaver`: the daemon and the command-line tool agents and people use.

mod client;
mod db;
mod engine;
mod explainer;
mod git;
mod issues;
mod paths;
mod patches;
mod prompt;
mod server;

use client::Client;
use serde_json::{json, Value};
use std::io::Read;

const HELP: &str = "code-beaver — retained code reviews and findings for every agent

USAGE
  code-beaver <command> [options]

COMMANDS
  status                      Show the daemon (starts it if needed)
  stop                        Stop the daemon
  daemon                      Run the daemon in the foreground
  findings [--all] [--json]   List this checkout's findings (open by default)
  finding <ID> [--json]       Show one finding in full
  resolve <ID>... [--note T]  Report findings you fixed (as an agent)
  assess <ID> present|absent|unknown [--note T]
                              Record whether a finding's problem is still in the code
  explain brief <ID>          Print the instructions for writing a finding's visual explainer
  explain publish <ID> [--file PATH]
                              Publish a finding's explainer (JSON from --file or stdin)
  review brief --request R    Print a reviewer's full instructions for a request
  review source --request R [--json]
                              Print the captured source a review is bound to
  review publish --request R --fingerprint F [--file PATH]
                              Publish a review report (JSON from --file or stdin)
  call <method> [JSON]        Send a raw protocol call (debugging)
  version                     Print the version

OPTIONS
  --dir PATH   The checkout (default: current directory)

ENVIRONMENT
  CODE_BEAVER_HOME    Data directory (default: ~/Library/Application Support/code-beaver on macOS)
  CODE_BEAVER_ACTOR   Name recorded when an agent resolves findings (default: agent)
";

struct Args {
    rest: Vec<String>,
}

impl Args {
    fn flag(&mut self, name: &str) -> bool {
        match self.rest.iter().position(|a| a == name) {
            Some(i) => {
                self.rest.remove(i);
                true
            }
            None => false,
        }
    }
    fn value(&mut self, name: &str) -> Option<String> {
        let i = self.rest.iter().position(|a| a == name)?;
        self.rest.remove(i);
        (i < self.rest.len()).then(|| self.rest.remove(i))
    }
    fn next(&mut self) -> Option<String> {
        (!self.rest.is_empty()).then(|| self.rest.remove(0))
    }
}

fn fail(message: impl std::fmt::Display) -> ! {
    eprintln!("code-beaver: {message}");
    std::process::exit(1)
}

fn directory(args: &mut Args) -> String {
    let dir = args.value("--dir").unwrap_or_else(|| ".".into());
    std::fs::canonicalize(&dir)
        .unwrap_or_else(|e| fail(format!("{dir}: {e}")))
        .to_string_lossy()
        .into_owned()
}

fn connect() -> Client {
    Client::connect(true).unwrap_or_else(|e| fail(e))
}

/// A finding's line as people write it: `74`, never `74.0`; ranges and text as they are.
fn line_text(line: &Value) -> String {
    match line {
        Value::String(s) => s.clone(),
        Value::Number(n) => match n.as_f64() {
            Some(f) if f.fract() == 0.0 => format!("{}", f as i64),
            _ => n.to_string(),
        },
        other => other.to_string(),
    }
}

fn print_json(value: &Value) {
    println!("{}", serde_json::to_string_pretty(value).unwrap_or_default());
}

fn main() {
    let mut args = Args { rest: std::env::args().skip(1).collect() };
    let command = args.next().unwrap_or_else(|| "help".into());
    match command.as_str() {
        "help" | "--help" | "-h" => print!("{HELP}"),
        "version" | "--version" | "-V" => println!("code-beaver {}", engine::VERSION),
        "daemon" => {
            if let Err(e) = server::run(server::Options::default()) {
                fail(e)
            }
        }
        "status" => print_json(&connect().call("status", json!({})).unwrap_or_else(|e| fail(e))),
        "stop" => match Client::connect(false) {
            Ok(mut client) => {
                let _ = client.call("shutdown", json!({}));
                println!("stopped");
            }
            Err(_) => println!("not running"),
        },
        "call" => {
            let method = args.next().unwrap_or_else(|| fail("call needs a method"));
            let params = match args.next() {
                Some(text) => serde_json::from_str(&text).unwrap_or_else(|e| fail(format!("Invalid JSON: {e}"))),
                None => json!({}),
            };
            print_json(&connect().call(&method, params).unwrap_or_else(|e| fail(e)));
        }
        "findings" => {
            let all = args.flag("--all");
            let as_json = args.flag("--json");
            let dir = directory(&mut args);
            let state = connect().call("state.get", json!({ "directory": dir })).unwrap_or_else(|e| fail(e));
            let findings: Vec<&Value> = state["findings"]
                .as_array()
                .map(|f| f.iter().filter(|f| all || f["state"] == "open").collect())
                .unwrap_or_default();
            if as_json {
                print_json(&json!({ "scope": state["scope"], "epoch": state["epoch"], "findings": findings }));
            } else if findings.is_empty() {
                println!("No {}findings in {}", if all { "" } else { "open " }, state["scope"]["scopeRef"].as_str().unwrap_or("this checkout"));
            } else {
                for f in findings {
                    println!(
                        "{}  {:<6} {:<8} {}:{}  {}",
                        f["id"].as_str().unwrap_or(""),
                        f["severity"].as_str().unwrap_or(""),
                        f["state"].as_str().unwrap_or(""),
                        f["file"].as_str().unwrap_or(""),
                        line_text(&f["line"]),
                        f["title"].as_str().unwrap_or("")
                    );
                }
            }
        }
        "finding" => {
            let id = args.next().unwrap_or_else(|| fail("finding needs an ID"));
            let as_json = args.flag("--json");
            let dir = directory(&mut args);
            let f = connect().call("finding.get", json!({ "directory": dir, "findingId": id })).unwrap_or_else(|e| fail(e));
            if as_json {
                print_json(&f);
            } else {
                let s = |k: &str| f[k].as_str().unwrap_or("").to_string();
                println!("{} [{}] {} ({})", s("id"), s("severity"), s("title"), s("state"));
                println!("{}:{}\n", s("file"), line_text(&f["line"]));
                println!("Context:   {}\nProblem:   {}\nViolation: {}\nFix:       {}", s("context"), s("problem"), s("violation"), s("proposedFix"));
                if let Some(d) = f["directive"]["text"].as_str() {
                    println!("Steering:  {d}");
                }
                if let Some(outcome) = f["assessment"]["outcome"].as_str() {
                    println!("Assessed:  {outcome}{}", f["assessment"]["explanation"].as_str().map(|e| format!(" — {e}")).unwrap_or_default());
                }
            }
        }
        "resolve" => {
            let note = args.value("--note");
            let dir = directory(&mut args);
            let ids: Vec<String> = std::mem::take(&mut args.rest);
            if ids.is_empty() {
                fail("resolve needs at least one finding ID");
            }
            let mut client = connect();
            let state = client.call("state.get", json!({ "directory": dir })).unwrap_or_else(|e| fail(e));
            let items: Vec<Value> = ids
                .iter()
                .map(|id| {
                    let finding = state["findings"].as_array().and_then(|f| f.iter().find(|f| f["id"] == id.as_str()));
                    let version = finding.map(|f| f["version"].clone()).unwrap_or_else(|| fail(format!("{id}: no such finding")));
                    json!({ "findingId": id, "expectedVersion": version })
                })
                .collect();
            let actor = std::env::var("CODE_BEAVER_ACTOR").unwrap_or_else(|_| "agent".into());
            let result = client
                .call(
                    "finding.resolve",
                    json!({
                        "directory": dir,
                        "expectedCheckoutId": state["scope"]["checkoutId"],
                        "expectedEpoch": state["epoch"],
                        "actionId": format!("cli-{}-{}", std::process::id(), engine::now()),
                        "findings": items,
                        "actor": actor,
                        "note": note,
                    }),
                )
                .unwrap_or_else(|e| fail(e));
            let mut failed = false;
            for r in result["results"].as_array().into_iter().flatten() {
                if r["resolved"] == true {
                    println!("{} resolved", r["findingId"].as_str().unwrap_or(""));
                } else {
                    failed = true;
                    eprintln!("{}: {}", r["findingId"].as_str().unwrap_or(""), r["error"].as_str().unwrap_or("not resolved"));
                }
            }
            if failed {
                std::process::exit(1);
            }
        }
        "assess" => {
            let id = args.next().unwrap_or_else(|| fail("assess needs a finding ID"));
            let outcome = args.next().unwrap_or_else(|| fail("assess needs present, absent or unknown"));
            let note = args.value("--note");
            let dir = directory(&mut args);
            let actor = std::env::var("CODE_BEAVER_ACTOR").unwrap_or_else(|_| "agent".into());
            let f = connect()
                .call("finding.assess", json!({ "directory": dir, "findingId": id, "outcome": outcome, "note": note, "actor": actor }))
                .unwrap_or_else(|e| fail(e));
            println!("{} assessed {}", f["id"].as_str().unwrap_or(""), f["assessment"]["outcome"].as_str().unwrap_or(""));
        }
        "explain" => {
            let sub = args.next().unwrap_or_else(|| fail("explain needs brief or publish"));
            let id = args.next().unwrap_or_else(|| fail("explain needs a finding ID"));
            match sub.as_str() {
                "brief" => {
                    let dir = directory(&mut args);
                    let brief = connect().call("finding.explainBrief", json!({ "directory": dir, "findingId": id })).unwrap_or_else(|e| fail(e));
                    println!("{}", brief["brief"].as_str().unwrap_or(""));
                }
                "publish" => {
                    let file = args.value("--file");
                    let dir = directory(&mut args);
                    let mut text = String::new();
                    match &file {
                        Some(path) => text = std::fs::read_to_string(path).unwrap_or_else(|e| fail(format!("{path}: {e}"))),
                        None => {
                            std::io::stdin().read_to_string(&mut text).unwrap_or_else(|e| fail(e));
                        }
                    }
                    let spec: Value = serde_json::from_str(text.trim()).unwrap_or_else(|e| fail(format!("The explainer is not valid JSON: {e}")));
                    let actor = std::env::var("CODE_BEAVER_ACTOR").unwrap_or_else(|_| "agent".into());
                    let result = connect()
                        .call("finding.explainPublish", json!({ "directory": dir, "findingId": id, "spec": spec, "actor": actor }))
                        .unwrap_or_else(|e| fail(format!("Explainer refused: {e}")));
                    println!("Explainer published for {id}");
                    for (format, path) in result["outputs"].as_object().into_iter().flatten() {
                        println!("  {format}: {}", path.as_str().unwrap_or(""));
                    }
                }
                other => fail(format!("unknown explain command: {other}")),
            }
        }
        "review" => {
            let sub = args.next().unwrap_or_else(|| fail("review needs source or publish"));
            let request = args.value("--request").unwrap_or_else(|| fail("--request is required"));
            match sub.as_str() {
                "brief" => {
                    let dir = directory(&mut args);
                    let brief = connect()
                        .call("review.brief", json!({ "directory": dir, "requestId": request }))
                        .unwrap_or_else(|e| fail(e));
                    println!("{}", brief["brief"].as_str().unwrap_or(""));
                }
                "source" => {
                    let as_json = args.flag("--json");
                    let dir = directory(&mut args);
                    let source = connect()
                        .call("review.source", json!({ "directory": dir, "requestId": request }))
                        .unwrap_or_else(|e| fail(e));
                    if as_json {
                        print_json(&source);
                    } else {
                        println!("# Review source {request}");
                        println!("# Scope: {}  Base: {}  Fingerprint: {}", source["scope"]["mode"], source["baseRef"], source["sourceFingerprint"].as_str().unwrap_or(""));
                        if let Some(focus) = source["focus"].as_str() {
                            println!("# Focus: {focus}");
                        }
                        let files: Vec<&str> = source["changedFiles"].as_array().map(|f| f.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                        println!("# Changed files ({}):", files.len());
                        for file in files {
                            println!("#   {file}");
                        }
                        println!();
                        print!("{}", source["capturedPatch"].as_str().unwrap_or(""));
                    }
                }
                "publish" => {
                    let fingerprint = args.value("--fingerprint").unwrap_or_else(|| fail("--fingerprint is required"));
                    let file = args.value("--file");
                    let dir = directory(&mut args);
                    let mut text = String::new();
                    match &file {
                        Some(path) => text = std::fs::read_to_string(path).unwrap_or_else(|e| fail(format!("{path}: {e}"))),
                        None => {
                            std::io::stdin().read_to_string(&mut text).unwrap_or_else(|e| fail(e));
                        }
                    }
                    let mut report: Value = serde_json::from_str(text.trim()).unwrap_or_else(|e| fail(format!("The report is not valid JSON: {e}")));
                    let patches = report.as_object_mut().and_then(|o| o.remove("patches"));
                    let result = connect()
                        .call(
                            "review.publish",
                            json!({ "directory": dir, "requestId": request, "fingerprint": fingerprint, "report": report, "patches": patches }),
                        )
                        .unwrap_or_else(|e| fail(format!("Publication refused: {e}")));
                    println!("Published review {} ({})", result["name"].as_str().unwrap_or(""), result["reviewId"].as_str().unwrap_or(""));
                    let ids: Vec<&str> = result["ids"].as_array().map(|i| i.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
                    println!("Findings: {}", if ids.is_empty() { "none".to_string() } else { ids.join(", ") });
                }
                other => fail(format!("unknown review command: {other}")),
            }
        }
        other => fail(format!("unknown command: {other} (try `code-beaver help`)")),
    }
}
