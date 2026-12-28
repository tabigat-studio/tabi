// Minimal D1 stand-in on real SQLite, built from the repository migrations.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

export function createDb() {
  const sqlite = new DatabaseSync(":memory:");
  const dir = new URL("../../migrations/", import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    sqlite.exec(readFileSync(new URL(file, dir), "utf8"));
  }
  const prepare = (sql) => {
    const bound = (args) => {
      // D1 numbered parameters (?1, ?2) are bound by name in node:sqlite.
      const params = /\?\d/.test(sql) ? [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))] : args;
      const stmt = () => sqlite.prepare(sql);
      return {
        first: async () => stmt().get(...params) ?? null,
        all: async () => ({ results: stmt().all(...params) }),
        run: async () => { stmt().run(...params); return { success: true }; },
      };
    };
    return { ...bound([]), bind: (...args) => bound(args) };
  };
  const batch = async (statements) => {
    sqlite.exec("BEGIN");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec("COMMIT");
      return results;
    } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  };
  return { sqlite, prepare, batch };
}
