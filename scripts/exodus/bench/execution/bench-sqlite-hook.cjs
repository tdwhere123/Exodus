// Test-only writer instrumentation. Inert outside the generated fixture. Does not enable
// SQLite extension loading, change production tables, or log SQL parameters/model text.
const crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path"),
  wt = require("node:worker_threads");
// This is set in memory only, by the benchmark process after it creates a new directory.
// Preloading this module elsewhere (even with environment variables set) is inert.
const fixture = wt.getEnvironmentData("exodus:private-b7-fixture");
const dir = fixture?.root;
if (dir && !wt.isMainThread && wt.workerData?.readOnly === false) {
  const sqlite = require("node:sqlite"),
    Native = sqlite.DatabaseSync;
  const phase = () => {
    try {
      return fs.readFileSync(path.join(dir, "phase"), "utf8");
    } catch {
      return "off";
    }
  };
  const interesting = (p) => ["send", "stream", "settle"].includes(p);
  const log = (row) =>
    fs.appendFileSync(path.join(dir, "records.ndjson"), JSON.stringify(row) + "\n");
  sqlite.DatabaseSync = class extends Native {
    constructor(filename, opts) {
      const parent = path.dirname(filename);
      const rootStat = fs.lstatSync(dir);
      if (
        fs.realpathSync(dir) !== dir ||
        !rootStat.isDirectory() ||
        rootStat.dev !== fixture.dev ||
        rootStat.ino !== fixture.ino ||
        (rootStat.mode & 0o077) !== 0 ||
        process.getuid?.() !== rootStat.uid ||
        path.resolve(filename) !== filename ||
        path.dirname(parent) !== dir ||
        !/^t3-routing-[a-zA-Z0-9]+$/.test(path.basename(parent)) ||
        fs.realpathSync(parent) !== parent ||
        path.basename(filename) !== "state.sqlite"
      )
        throw Error("sqlite-write-amplification requires a fresh private routing directory");
      // Claim a *new* regular file in that private directory. Existing SQLite main, symlinks,
      // sidecars or new writers are not eligible for a test schema.
      for (const suffix of ["-wal", "-shm", "-journal"])
        if (fs.lstatSync(filename + suffix, { throwIfNoEntry: false }))
          throw Error("sqlite-write-amplification requires a fresh fixture");
      const fd = fs.openSync(filename, "wx", 0o600);
      let identity;
      try {
        identity = fs.fstatSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      function verify() {
        const f = fs.lstatSync(filename);
        if (
          !f.isFile() ||
          f.nlink !== 1 ||
          f.uid !== rootStat.uid ||
          f.dev !== identity.dev ||
          f.ino !== identity.ino ||
          fs.realpathSync(filename) !== filename
        )
          throw Error("sqlite-write-amplification fixture identity changed");
      }
      verify();
      super(filename, opts);
      const db = this,
        prepare = Native.prototype.prepare.bind(db),
        exec = Native.prototype.exec.bind(db);
      let installed = false;
      let setupFailure;
      const seenPlans = new Set();
      const changes = prepare("SELECT total_changes() AS total, changes() AS direct");
      const instrument = fs.readFileSync(path.join(dir, "mode"), "utf8") === "observe-triggers";
      const ident = (s) => '"' + s.replaceAll('"', '""') + '"';
      function arm() {
        if (setupFailure) throw setupFailure;
        if (installed || phase() !== "arm") return;
        try {
          install();
          installed = true;
        } catch (error) {
          setupFailure = error;
          console.error("SQLITE_WRITE_PROBE_SETUP_FAILED", String(error));
          throw error;
        }
      }
      function install() {
        verify();
        const triggers = prepare(
          "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name GLOB 'orchestration_v2_*' ORDER BY name",
        ).all();
        const schemaDigest = crypto
          .createHash("sha256")
          .update(JSON.stringify(triggers.map(({ name, sql }) => [name, sql])))
          .digest("hex");
        const profiles = {
          "78ef3ef7d78d03da00393f91d11cd030e6228dd7c72b549b75cb0dbacead1b2a": 11,
          "85507bd37f1fea489b06cfd2e01f43a52b536790484f170766c09f773586e0ba": 3,
        };
        if (profiles[schemaDigest] !== triggers.length) {
          const error = "Unexpected trigger schema " + schemaDigest + " (" + triggers.length + ")";
          throw Error(error);
        }
        if (instrument) {
          // Separate paired fixture only. Preserve every original statement; after a DML its
          // SQLite changes() reports its logical rows, excluding nested triggers by definition.
          // The append-only observation table itself has NO triggers or FKs. Record hook writes
          // separately. No SQL is derived from user input.
          if (db.isTransaction)
            throw Error("SQLite write probe must arm before the measured transaction");
          exec("SAVEPOINT b7_probe_setup");
          try {
            exec("CREATE TABLE b7_trigger_measure(name TEXT NOT NULL,n INTEGER NOT NULL)");
            for (const { name, sql } of triggers) {
              if (!/^orchestration_v2_[a-z_]+$/.test(name) || /\bchanges\s*\(/i.test(sql))
                throw Error("sqlite-write-amplification: unknown trigger syntax " + name);
              const body = /^(.*?\bBEGIN\s+)([\s\S]+?)(\s*END\s*)$/is.exec(sql);
              if (!body) throw Error("sqlite-write-amplification: cannot split trigger " + name);
              const statements = body[2]
                .trim()
                .split(/;\s*(?=INSERT\b|UPDATE\b|DELETE\b|$)/i)
                .filter(Boolean);
              if (
                !statements.length ||
                !statements.every(
                  (x) => /^(?:INSERT|UPDATE|DELETE)\b/i.test(x.trim()) && !x.includes(";"),
                )
              )
                throw Error("sqlite-write-amplification: unsupported trigger program " + name);
              const changed =
                body[1] +
                statements
                  .map(
                    (s) =>
                      s.trim() +
                      "; INSERT INTO b7_trigger_measure VALUES ('" +
                      name +
                      "', changes());",
                  )
                  .join("\n") +
                body[3];
              exec("DROP TRIGGER " + ident(name));
              exec(changed);
            }
            exec("RELEASE b7_probe_setup");
          } catch (error) {
            try {
              exec("ROLLBACK TO b7_probe_setup; RELEASE b7_probe_setup");
            } catch (rollbackFailure) {
              console.error("SQLITE_WRITE_PROBE_ROLLBACK_FAILED", String(rollbackFailure));
            }
            throw error;
          }
        }
        log({ kind: "armed", instrument, schemaDigest, triggers: triggers.map((t) => t.name) });
      }
      const dbkey = path.basename(path.dirname(filename));
      function begin(sql, args) {
        arm();
        const stage = phase();
        if (!interesting(stage)) return;
        const triggerLog = instrument
          ? prepare("SELECT ifnull(max(rowid),0) AS n FROM b7_trigger_measure").get().n
          : 0;
        const before = changes.get();
        const op = /^\s*(\w+)/.exec(sql)?.[1]?.toUpperCase();
        const match = /\b(?:INTO|UPDATE|FROM)\s+["`[]?([A-Za-z0-9_]+)/i.exec(sql);
        const target = match?.[1]?.toLowerCase() ?? null;
        // EXPLAIN on the real prepared statement with its real bound parameters; publish
        // only non-sensitive operation/table and query planner's access paths.
        if (
          (target === "orchestration_events" ||
            target?.startsWith("orchestration_v2_projection_")) &&
          !seenPlans.has(sql)
        ) {
          const plan = prepare("EXPLAIN QUERY PLAN " + sql)
            .all(...args)
            .map((x) => String(x.detail));
          log({ kind: "plan", op, target, plan });
          seenPlans.add(sql);
        }
        return { stage, total: before.total, op, target, triggerLog, active: db.isTransaction };
      }
      function end(b) {
        if (!b) return;
        const after = changes.get();
        const total = after.total - b.total;
        const touch = instrument
          ? prepare("SELECT name,n FROM b7_trigger_measure WHERE rowid>?").all(b.triggerLog)
          : [];
        if (total || ["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"].includes(b.op))
          log({
            kind: "stmt",
            dbkey,
            stage: b.stage,
            op: b.op,
            target: b.target,
            transactionBefore: b.active,
            transactionAfter: db.isTransaction,
            changes: total - touch.length,
            triggerRows: touch.map((x) => [x.name, Number(x.n)]),
          });
      }
      this.prepare = (sql) => {
        const s = prepare(sql);
        for (const key of ["run", "all", "get"]) {
          const orig = s[key].bind(s);
          s[key] = (...args) => {
            const b = begin(sql, args);
            const value = orig(...args);
            end(b);
            return value;
          };
        }
        const iter = s.iterate.bind(s);
        s.iterate = (...args) => {
          const b = begin(sql, args);
          const iterator = iter(...args);
          if (!b) return iterator;
          return (function* () {
            try {
              yield* iterator;
            } finally {
              end(b);
            }
          })();
        };
        return s;
      };
      this.exec = (sql) => {
        const b = begin(sql, []);
        const result = exec(sql);
        end(b);
        return result;
      };
    }
  };
}
