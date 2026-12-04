import type Database from 'better-sqlite3'

export const migrationVersion = 16
export const migrationName = 'project_library_links'
export const migrationChecksum = '14b70d1e80f1a87fa2a6f4b04a89b72552f846ca07fa1aa098e099845698caa6'

export function up(db: Database.Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS research_project_papers (
    project_id INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    paper_id INTEGER NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    PRIMARY KEY(project_id, paper_id)
  );
  INSERT OR IGNORE INTO research_project_papers(project_id, paper_id)
    SELECT project_id, paper_id FROM research_tasks WHERE paper_id IS NOT NULL;
  CREATE TABLE IF NOT EXISTS agent_schedules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,goal TEXT,interval_minutes INTEGER DEFAULT 1440,
    enabled INTEGER DEFAULT 1,last_run_at TEXT,last_result TEXT
  );
`)
  if (!(db.prepare("PRAGMA table_info(agent_schedules)").all() as Array<{name:string}>).some(c=>c.name==="library_root")) db.exec("ALTER TABLE agent_schedules ADD COLUMN library_root TEXT")
  db.exec(`
  CREATE INDEX IF NOT EXISTS agent_schedules_root ON agent_schedules(library_root);
  CREATE TABLE IF NOT EXISTS import_files(library_root TEXT NOT NULL,fp TEXT NOT NULL,path TEXT NOT NULL,PRIMARY KEY(library_root,fp));
  CREATE TABLE IF NOT EXISTS standalone_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, body_md TEXT DEFAULT '',
    updated_at TEXT DEFAULT (datetime('now','localtime'))
  );
`)
  if (!(db.prepare("PRAGMA table_info(standalone_notes)").all() as Array<{name:string}>).some(c=>c.name==="library_root")) db.exec("ALTER TABLE standalone_notes ADD COLUMN library_root TEXT")
  db.exec(`
  CREATE INDEX IF NOT EXISTS standalone_notes_library ON standalone_notes(library_root, updated_at);
  CREATE TRIGGER IF NOT EXISTS scope_standalone_insert AFTER INSERT ON standalone_notes WHEN NEW.library_root IS NULL
    BEGIN UPDATE standalone_notes SET library_root=(SELECT value FROM meta WHERE key='active_library') WHERE id=NEW.id; END;
  CREATE VIEW IF NOT EXISTS active_standalone_notes AS SELECT * FROM standalone_notes WHERE library_root=(SELECT value FROM meta WHERE key='active_library');`)
}
