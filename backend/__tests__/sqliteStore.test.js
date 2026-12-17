const fs = require("fs");
const os = require("os");
const path = require("path");
const { createSqliteStore } = require("../db/sqliteStore");

function tempDbPath(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { dir, file: path.join(dir, "carevault.sqlite") };
}

describe("SQLite persistence driver", () => {
  test("round-trips the aggregate document and appends audit events", () => {
    const { dir, file } = tempDbPath("carevault-sqlite-store-");
    const store = createSqliteStore(file);
    try {
      expect(store.driver).toBe("sqlite");
      expect(store.read()).toBeNull();

      const first = {
        users: [{ id: "usr-1", name: "Asha" }],
        auditLog: [
          { id: "aud-1", actor: "usr-1", action: "RECORD_ADDED", detail: "CBC", source: "api", timestamp: "2026-01-01T00:00:00.000Z" },
        ],
      };
      store.write(first);
      expect(store.read()).toEqual(first);
      expect(store.countAuditEvents()).toBe(1);

      const second = {
        ...first,
        users: [{ id: "usr-1", name: "Asha" }, { id: "usr-2", name: "Ravi" }],
        auditLog: [...first.auditLog, { id: "aud-2", actor: "usr-2", action: "EMERGENCY_TRIGGERED", source: "api" }],
      };
      store.write(second);
      expect(store.read().users).toHaveLength(2);
      // Audit events are append-only: re-writing the document must not duplicate ids.
      expect(store.countAuditEvents()).toBe(2);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("persists across reopen", () => {
    const { dir, file } = tempDbPath("carevault-sqlite-reopen-");
    try {
      const first = createSqliteStore(file);
      first.write({ users: [{ id: "usr-persist" }], auditLog: [] });
      first.close();

      const second = createSqliteStore(file);
      expect(second.read().users[0].id).toBe("usr-persist");
      second.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("database module with DB_DRIVER=sqlite", () => {
  const originalDriver = process.env.DB_DRIVER;
  const originalPath = process.env.DB_PATH;
  const { dir, file } = tempDbPath("carevault-sqlite-module-");

  afterAll(() => {
    process.env.DB_DRIVER = originalDriver;
    process.env.DB_PATH = originalPath;
    if (originalDriver === undefined) delete process.env.DB_DRIVER;
    if (originalPath === undefined) delete process.env.DB_PATH;
    jest.resetModules();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("seeds, saves, and reloads through the public database API", () => {
    process.env.DB_DRIVER = "sqlite";
    process.env.DB_PATH = file;
    jest.resetModules();

    const database = require("../db/database");
    expect(database.getDriver()).toBe("sqlite");
    const db = database.getDb();
    expect(db.doctors.length).toBeGreaterThan(0);

    db.users.push({ id: "usr-sqlite-1", name: "SQLite Patient" });
    db.auditLog.push({ id: "aud-sqlite-1", action: "TEST_EVENT", source: "test" });
    database.save();

    expect(database.getStore().countAuditEvents()).toBe(1);
    database.getStore().close();

    jest.resetModules();
    const reloaded = require("../db/database");
    const again = reloaded.getDb();
    expect(again.users.some((u) => u.id === "usr-sqlite-1")).toBe(true);
    reloaded.getStore().close();
  });
});
