import type Database from 'better-sqlite3'

export const migrationVersion = 15
export const migrationName = 'mobile-transfer'
export const migrationChecksum = '060d84ae932796a52f7363617adbf223531154ac47b0316aa3a157e70fef9672'

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS mobile_transfer_state(
      workspace_id TEXT NOT NULL, device_id TEXT NOT NULL, paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      field TEXT NOT NULL, sequence INTEGER NOT NULL, value TEXT NOT NULL,
      PRIMARY KEY(workspace_id,device_id,paper_id,field)
    );
    CREATE TABLE IF NOT EXISTS mobile_highlight_ids(
      workspace_id TEXT NOT NULL, mobile_id TEXT NOT NULL, paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
      highlight_id INTEGER,
      PRIMARY KEY(workspace_id,mobile_id,paper_id)
    );
  `)
}
