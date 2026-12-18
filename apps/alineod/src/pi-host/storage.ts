/**
 * Where the conversations of agents whose loop runs in alineod are kept.
 *
 * One SQLite file and one connection for the process. Each agent has its own set of tables, under
 * its own prefix, so an agent's history is dropped without touching another's.
 */
import { Database, type SQLQueryBindings, type Statement } from "bun:sqlite";
import type { SqliteDatabase, SqliteExecutor, SqliteValue } from "@earendil-works/chord/sqlite";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";

/** Prepared statements kept per connection. Every agent has its own SQL text, so it must be bounded. */
const MAX_STATEMENTS = 512;

class Executor implements SqliteExecutor {
  constructor(
    protected readonly db: Database,
    protected readonly statements: Map<string, Statement>,
  ) {}

  protected op<T>(work: () => T): Promise<T> {
    try {
      return Promise.resolve(work());
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private statement(sql: string): Statement {
    const known = this.statements.get(sql);
    if (known) {
      // Re-inserted, so the first key is always the one used longest ago.
      this.statements.delete(sql);
      this.statements.set(sql, known);
      return known;
    }
    const made = this.db.prepare(sql);
    this.statements.set(sql, made);
    if (this.statements.size > MAX_STATEMENTS) {
      for (const [oldest, statement] of this.statements) {
        this.statements.delete(oldest);
        statement.finalize();
        break;
      }
    }
    return made;
  }

  exec(sql: string): Promise<void> {
    return this.op(() => {
      this.db.exec(sql);
    });
  }
  run(sql: string, ...params: SqliteValue[]): Promise<void> {
    return this.op(() => {
      this.statement(sql).run(...(params as SQLQueryBindings[]));
    });
  }
  runCounted(sql: string, ...params: SqliteValue[]): Promise<number> {
    return this.op(() => this.statement(sql).run(...(params as SQLQueryBindings[])).changes);
  }
  get<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T | undefined> {
    return this.op(
      () => (this.statement(sql).get(...(params as SQLQueryBindings[])) as T | null) ?? undefined,
    );
  }
  all<T extends object>(sql: string, ...params: SqliteValue[]): Promise<T[]> {
    return this.op(() => this.statement(sql).all(...(params as SQLQueryBindings[])) as T[]);
  }
}

class Transaction extends Executor {
  active = true;
  protected override op<T>(work: () => T): Promise<T> {
    if (!this.active) {
      return Promise.reject(new Error("SQLite transaction handle is no longer active"));
    }
    return super.op(work);
  }
}

/** `bun:sqlite` behind pi-durable's database interface. */
class BunSqlite extends Executor implements SqliteDatabase {
  private tail: Promise<unknown> = Promise.resolve();
  private pending = 0;
  private closed = false;

  constructor(path: string) {
    super(new Database(path, { create: true }), new Map());
    // FULL, not pi-durable's default NORMAL: alineod's ledger and this file must not disagree
    // about a turn after the host loses power.
    this.db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
  }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    this.pending++;
    const done = this.tail.then(work).finally(() => {
      this.pending--;
    });
    this.tail = done.catch(() => {});
    return done;
  }

  /** Waits behind an open transaction: there is one connection, so it would join it otherwise. */
  protected override op<T>(work: () => T): Promise<T> {
    return this.pending > 0 ? this.queue(() => super.op(work)) : super.op(work);
  }

  transaction<T>(callback: (tx: SqliteExecutor) => Promise<T>): Promise<T> {
    return this.queue(async () => {
      this.db.exec("BEGIN IMMEDIATE");
      const tx = new Transaction(this.db, this.statements);
      try {
        const result = await callback(tx);
        tx.active = false;
        this.db.exec("COMMIT");
        return result;
      } catch (err) {
        tx.active = false;
        try {
          this.db.exec("ROLLBACK");
        } catch (rollback) {
          throw new AggregateError([err, rollback], "SQLite transaction and its rollback failed");
        }
        throw err;
      }
    });
  }

  close(): Promise<void> {
    return this.queue(() => {
      if (this.closed) return Promise.resolve();
      this.closed = true;
      for (const statement of this.statements.values()) statement.finalize();
      this.statements.clear();
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      this.db.close();
      return Promise.resolve();
    });
  }

  /** Statements that name a dropped table would keep its schema alive. */
  forget(prefix: string): void {
    for (const [sql, statement] of this.statements) {
      if (!sql.includes(prefix)) continue;
      statement.finalize();
      this.statements.delete(sql);
    }
  }
}

/** The agent's id with a separator that no agent id contains, so `a_1` never matches `a_12`. */
function prefixOf(agentId: string): string {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(agentId) || agentId.includes("__")) {
    throw new Error(`not an agent id: ${agentId}`);
  }
  return `${agentId}__`;
}

/** Every agent's conversation, in one file. */
export class SessionStore {
  private readonly db: BunSqlite;

  constructor(path: string) {
    this.db = new BunSqlite(path);
  }

  /** One agent's storage. Closing it leaves the shared connection open. */
  open(agentId: string): Promise<SqliteStorage> {
    const db = this.db;
    const shared: SqliteDatabase = {
      exec: (sql) => db.exec(sql),
      run: (sql, ...params) => db.run(sql, ...params),
      runCounted: (sql, ...params) => db.runCounted(sql, ...params),
      get: (sql, ...params) => db.get(sql, ...params),
      all: (sql, ...params) => db.all(sql, ...params),
      transaction: (callback) => db.transaction(callback),
      close: () => Promise.resolve(),
    };
    return SqliteStorage.open(shared, { prefix: prefixOf(agentId) });
  }

  /** The agents that have a conversation here. */
  async agents(): Promise<string[]> {
    const rows = await this.db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    );
    const ids = rows.flatMap(({ name }) => {
      const end = name.indexOf("__");
      return end > 0 ? [name.slice(0, end)] : [];
    });
    return [...new Set(ids)];
  }

  /** Delete one agent's conversation. Its storage must be closed first. */
  async drop(agentId: string): Promise<void> {
    const prefix = prefixOf(agentId);
    this.db.forget(prefix);
    await this.db.transaction(async (tx) => {
      const rows = await tx.all<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, ?) = ?",
        prefix.length,
        prefix,
      );
      for (const { name } of rows) await tx.exec(`DROP TABLE "${name}"`);
    });
  }

  close(): Promise<void> {
    return this.db.close();
  }
}
