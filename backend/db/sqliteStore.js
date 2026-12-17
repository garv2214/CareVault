const fs = require("fs");
const path = require("path");

function loadSqliteModule() {
  try {
    return require("node:sqlite");
  } catch (err) {
    const wrapped = new Error(`node:sqlite is unavailable (${err.message})`);
    wrapped.code = "SQLITE_UNAVAILABLE";
    throw wrapped;
  }
}

/**
 * SQLite persistence driver backed by Node's built-in node:sqlite.
 *
 * The aggregate CareVault document is stored transactionally (WAL mode), and the
 * append-only audit log is mirrored into `audit_events` so it can be queried
 * without deserialising the whole document. This keeps the existing getDb()
 * controller contract intact while giving crash-safe, concurrency-friendly
 * writes and a queryable audit trail.
 */
function createSqliteStore(dbPath) {
  const { DatabaseSync } = loadSqliteModule();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA synchronous = NORMAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      actor TEXT,
      action TEXT,
      detail TEXT,
      source TEXT,
      timestamp TEXT
    );
  `);

  const selectDoc = db.prepare("SELECT payload FROM documents WHERE id = ?");
  const upsertDoc = db.prepare(`
    INSERT INTO documents (id, payload, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at
  `);
  const insertAudit = db.prepare(`
    INSERT OR IGNORE INTO audit_events (id, actor, action, detail, source, timestamp)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const countAudit = db.prepare("SELECT COUNT(*) AS count FROM audit_events");

  function read() {
    const row = selectDoc.get("carevault");
    if (!row) return null;
    try {
      return JSON.parse(row.payload);
    } catch {
      return null;
    }
  }

  function write(data) {
    const payload = JSON.stringify(data);
    db.exec("BEGIN IMMEDIATE");
    try {
      upsertDoc.run("carevault", payload, new Date().toISOString());
      const events = Array.isArray(data?.auditLog) ? data.auditLog : [];
      for (const event of events) {
        if (!event || !event.id) continue;
        insertAudit.run(
          event.id,
          event.actor ?? null,
          event.action ?? null,
          event.detail ?? null,
          event.source ?? null,
          event.timestamp ?? null
        );
      }
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  function countAuditEvents() {
    return countAudit.get().count;
  }

  function close() {
    db.close();
  }

  return { read, write, countAuditEvents, close, driver: "sqlite" };
}

module.exports = { createSqliteStore };
