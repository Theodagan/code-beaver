//! Code Beaver's domain: everything about findings and reviews that does not depend on a host,
//! a transport or a storage engine. The daemon (`code-beaver`) wires it to SQLite, git and a
//! Unix socket; host plugins talk to the daemon.

pub mod advice;
pub mod dispatch;
pub mod error;
pub mod explain;
pub mod finding;
pub mod model;
pub mod names;
pub mod patch;
pub mod policy;
pub mod report;
pub mod service;
pub mod state;
pub mod stats;
pub mod store;

pub use error::{Error, Result};
