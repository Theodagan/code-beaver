//! SQLite as a document store: one JSON document per checkout, written by the daemon only.

use cb_core::store::DocStore;
use cb_core::{Error, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;

pub struct Db {
    pub conn: Connection,
}

/// Bump when the table layout changes; documents carry their own schema field.
const LAYOUT_VERSION: i64 = 1;

fn sql(e: rusqlite::Error) -> Error {
    Error::new(format!("Storage error: {e}"))
}

impl Db {
    pub fn open(path: &Path) -> Result<Db> {
        let conn = Connection::open(path).map_err(sql)?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Db> {
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA cache_size = -512;
             PRAGMA busy_timeout = 5000;
             CREATE TABLE IF NOT EXISTS checkouts (
               checkout_id TEXT PRIMARY KEY,
               canonical_directory TEXT NOT NULL,
               document TEXT NOT NULL,
               updated_at INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS checkouts_by_directory ON checkouts(canonical_directory);
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )
        .map_err(sql)?;
        let layout: Option<i64> = conn
            .query_row("SELECT value FROM meta WHERE key = 'layout'", [], |r| r.get::<_, String>(0))
            .optional()
            .map_err(sql)?
            .and_then(|v| v.parse().ok());
        match layout {
            None => {
                conn.execute("INSERT INTO meta (key, value) VALUES ('layout', ?1)", params![LAYOUT_VERSION.to_string()])
                    .map_err(sql)?;
            }
            Some(v) if v > LAYOUT_VERSION => {
                return Err(Error::new(format!(
                    "This database was written by a newer Code Beaver (layout {v}); refusing to modify it. Update Code Beaver."
                )))
            }
            Some(_) => {}
        }
        Ok(Db { conn })
    }

    /// Every stored checkout (id, directory), for maintenance sweeps.
    pub fn all(&self) -> Result<Vec<(String, String)>> {
        let mut statement = self.conn.prepare("SELECT checkout_id, canonical_directory FROM checkouts").map_err(sql)?;
        let rows = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).map_err(sql)?;
        rows.collect::<std::result::Result<Vec<_>, _>>().map_err(sql)
    }

    pub fn document(&self, checkout_id: &str) -> Result<Option<String>> {
        self.load(checkout_id)
    }
}

impl DocStore for Db {
    fn load(&self, checkout_id: &str) -> Result<Option<String>> {
        self.conn
            .query_row("SELECT document FROM checkouts WHERE checkout_id = ?1", params![checkout_id], |r| r.get(0))
            .optional()
            .map_err(sql)
    }

    fn save(&self, checkout_id: &str, canonical_directory: &str, document: &str) -> Result<()> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        self.conn
            .execute(
                "INSERT INTO checkouts (checkout_id, canonical_directory, document, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(checkout_id) DO UPDATE SET document = excluded.document,
                   canonical_directory = excluded.canonical_directory, updated_at = excluded.updated_at",
                params![checkout_id, canonical_directory, document, now],
            )
            .map_err(sql)?;
        Ok(())
    }
}
