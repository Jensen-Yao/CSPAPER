import type Database from 'better-sqlite3'

export const migrationVersion = 14
export const migrationName = 'comparison_workspaces'
export const migrationChecksum = 'b3bc0468d8d977e605b04c1189381360310ef50b374ffd5bc0e85a9172e1c065'

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS compare_tables (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      data TEXT NOT NULL DEFAULT '{}',
      created_at TEXT DEFAULT (datetime('now','localtime'))
    );
  `)
  const columns = new Set((db.pragma('table_info(compare_tables)') as {name:string}[]).map(column=>column.name))
  if (!columns.has('workspace_id')) db.exec('ALTER TABLE compare_tables ADD COLUMN workspace_id TEXT REFERENCES workspaces(id)')
  if (!columns.has('revision')) db.exec('ALTER TABLE compare_tables ADD COLUMN revision INTEGER NOT NULL DEFAULT 0')
  db.exec('CREATE INDEX IF NOT EXISTS compare_tables_workspace ON compare_tables(workspace_id, id)')
}
