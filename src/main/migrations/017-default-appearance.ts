import type Database from 'better-sqlite3'

export const migrationVersion = 17
export const migrationName = 'default_appearance'
export const migrationChecksum = '9a35b7b83c47365ae536b8ce3a70a7d04a20186ccf5101757731673872cf22e8'

export function up(db: Database.Database): void {
  db.exec(`UPDATE meta SET value=json_set(value,'$.theme','light')
    WHERE key='settings' AND CASE WHEN json_valid(value) THEN json_extract(value,'$.theme') END='system'`)
}
