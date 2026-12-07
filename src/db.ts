import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url || !/^postgres(ql)?:\/\//.test(url)) {
  throw new Error("Managed PostgreSQL DATABASE_URL is required");
}

export const pool = new pg.Pool({
  connectionString: url, max: 4, connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 10000, statement_timeout: 5000, query_timeout: 7000,
});
pool.on("error", () => console.error("[database] idle connection failed"));

export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(736281407)");
    await client.query("CREATE TABLE IF NOT EXISTS studio_node_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    const versions = await client.query("SELECT version FROM studio_node_migrations ORDER BY version");
    if (versions.rows.some(row => row.version !== 1)) throw new Error("Unsupported database schema");
    if (!versions.rows.length) {
      await client.query(`
        CREATE TABLE studio_node_users (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          username varchar(32) UNIQUE NOT NULL,
          salt text NOT NULL,
          password_hash text NOT NULL,
          created_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE studio_node_sessions (
          token_hash text PRIMARY KEY,
          user_id bigint NOT NULL REFERENCES studio_node_users(id) ON DELETE CASCADE,
          expires_at timestamptz NOT NULL
        );
        CREATE INDEX studio_node_sessions_expiry ON studio_node_sessions(expires_at);
        CREATE TABLE studio_node_tasks (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          owner_id bigint NOT NULL REFERENCES studio_node_users(id) ON DELETE CASCADE,
          title varchar(120) NOT NULL,
          status varchar(16) NOT NULL DEFAULT 'open' CHECK(status IN ('open','active','done')),
          created_at timestamptz NOT NULL DEFAULT now(),
          updated_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX studio_node_tasks_owner ON studio_node_tasks(owner_id, id);
        INSERT INTO studio_node_migrations(version) VALUES (1);
      `);
    }
    await client.query("COMMIT");
    console.log("[studio:migrate] schema ready");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function readiness() {
  const result = await pool.query("SELECT current_database() IS NOT NULL AS ok, EXISTS (SELECT 1 FROM studio_node_migrations WHERE version=1) AS migrated");
  await pool.query("SELECT id,username,password_hash FROM studio_node_users LIMIT 1");
  await pool.query("SELECT token_hash,expires_at FROM studio_node_sessions LIMIT 1");
  await pool.query("SELECT id,title,status FROM studio_node_tasks LIMIT 1");
  return result.rows[0]?.ok === true && result.rows[0]?.migrated === true;
}
