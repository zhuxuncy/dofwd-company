import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { loadRuntimeConfig } from './config.js';

const { Pool } = pg;

export async function runMigrations(databaseUrl: string, migrationsDir?: string): Promise<string[]> {
  const dir = migrationsDir ?? fileURLToPath(new URL('../migrations', import.meta.url));
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const pool = new Pool({ connectionString: databaseUrl });
  const applied: string[] = [];
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        filename text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const existing = await pool.query<{ filename: string }>('SELECT filename FROM schema_migrations');
    const seen = new Set(existing.rows.map((r) => r.filename));

    for (const file of files) {
      if (seen.has(file)) continue;
      const sql = readFileSync(join(dir, file), 'utf8');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    }
  } finally {
    await pool.end();
  }
  return applied;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  const config = loadRuntimeConfig();
  runMigrations(config.databaseUrl)
    .then((applied) => {
      if (applied.length === 0) {
        console.log('数据库已是最新结构，无新增迁移。');
      } else {
        console.log(`已完成迁移：${applied.join(', ')}`);
      }
    })
    .catch((error) => {
      console.error('数据库迁移失败：', error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
