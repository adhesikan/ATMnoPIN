/*
 * Test database selector for the smoke suites.
 *
 *   default:             throwaway SQLite file (better-sqlite3), as before
 *   SMOKE_PG_URL is set: a brand-new, empty PostgreSQL database is created on
 *                        that server for this run (CI service container or a
 *                        local throwaway cluster) and DATABASE_URL points at it.
 *
 * configure(dbFile) must run before server.js is required. openTestDb(dbFile)
 * returns a better-sqlite3-compatible handle (prepare().get/all/run, exec,
 * close) so suites keep their synchronous assertions in both modes. In
 * Postgres mode it runs each statement through `psql` synchronously and
 * translates the few SQLite-only constructs the suites use (sqlite_master,
 * PRAGMA table_info, json_extract).
 *
 * Refuses any SMOKE_PG_URL that is not a local or CI-only host, so a
 * production DATABASE_URL can never be used by mistake.
 */
const { execFileSync } = require('child_process');

const PG = process.env.SMOKE_PG_URL || '';
let pgDbUrl = '';

function isPostgresMode() {
  return !!PG;
}

function assertSafePgUrl(raw) {
  const u = new URL(raw);
  const host = u.hostname;
  const allowed = ['localhost', '127.0.0.1', '::1', 'postgres'];
  if (!allowed.includes(host)) {
    throw new Error(`SMOKE_PG_URL host "${host}" is not a local/CI test host; refusing to run against it.`);
  }
  if (/railway|rlwy|amazonaws|neon|supabase/i.test(raw)) throw new Error('SMOKE_PG_URL looks like a hosted database; refusing.');
  return u;
}

function psql(url, sql, { tuplesOnly = true } = {}) {
  const args = [url, '-X', '-v', 'ON_ERROR_STOP=1', '-c', sql];
  if (tuplesOnly) args.splice(1, 0, '-At');
  try {
    return execFileSync('psql', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    // Surface the Postgres error text (e.g. duplicate key) like a driver would.
    const e = new Error(String(err.stderr || err.message).trim());
    const kind = (String(err.stderr || '').match(/violates (\w+) constraint/) || [])[1];
    e.code = kind ? `PG_${kind.toUpperCase()}_VIOLATION` : 'PG_ERROR'; // e.g. PG_UNIQUE_VIOLATION
    throw e;
  }
}

function configure(label = 'smoke') {
  if (!PG) {
    delete process.env.DATABASE_URL;
    return { mode: 'sqlite' };
  }
  const admin = assertSafePgUrl(PG);
  const name = `smoke_${String(label).replace(/[^a-z0-9]/gi, '').slice(0, 20).toLowerCase()}_${process.pid}_${Date.now()}`;
  psql(admin.toString(), `CREATE DATABASE ${name}`);
  const dbUrl = new URL(admin.toString());
  dbUrl.pathname = `/${name}`;
  dbUrl.searchParams.set('sslmode', 'disable');
  pgDbUrl = dbUrl.toString();
  process.env.DATABASE_URL = pgDbUrl;
  if (!process.env.SMOKE_PG_KEEP) process.on('exit', cleanup);
  return { mode: 'postgres', database: name };
}

function literal(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) v = v.toISOString();
  return `'${String(v).replace(/'/g, "''")}'`;
}

// Replace ? placeholders outside quoted strings.
function bind(sql, params) {
  let i = 0, out = '', q = null;
  for (const ch of sql) {
    if (q) { out += ch; if (ch === q) q = null; continue; }
    if (ch === "'" || ch === '"') { q = ch; out += ch; continue; }
    if (ch === '?') { out += literal(params[i++]); continue; }
    out += ch;
  }
  return out;
}

function translate(sql) {
  let s = sql.trim();
  let m = s.match(/^PRAGMA table_info\((\w+)\)$/i);
  if (m) return `SELECT column_name AS name, data_type AS type, CASE WHEN is_nullable = 'NO' THEN 1 ELSE 0 END AS notnull, column_default AS dflt_value FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${m[1]}' ORDER BY ordinal_position`;
  s = s.replace(/SELECT name FROM sqlite_master WHERE type = 'table'/i,
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'");
  s = s.replace(/SELECT name FROM sqlite_master WHERE type = 'index'(?: AND name LIKE ('[^']*'))?/i,
    (_, like) => `SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema()${like ? ` AND indexname LIKE ${like}` : ''}`);
  s = s.replace(/json_extract\((\w+),\s*'\$\.(\w+)'\)/g, "($1->>'$2')");
  return s;
}

function normaliseRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'boolean') out[k] = v ? 1 : 0; // SQLite returns 0/1
    else if (v && typeof v === 'object') out[k] = JSON.stringify(v); // JSONB → text like SQLite
    else out[k] = v;
  }
  return out;
}

function pgHandle() {
  const query = (sql, params) => bind(translate(sql), params);
  return {
    prepare(sql) {
      return {
        all: (...params) => {
          const text = psql(pgDbUrl, `SELECT COALESCE(json_agg(t), '[]'::json) FROM (${query(sql, params)}) t`).trim();
          return JSON.parse(text || '[]').map(normaliseRow);
        },
        get(...params) { return this.all(...params)[0]; },
        run: (...params) => {
          const out = psql(pgDbUrl, query(sql, params), { tuplesOnly: false });
          const n = Number((out.trim().split('\n').pop().match(/(\d+)\s*$/) || [])[1] || 0);
          return { changes: n };
        },
      };
    },
    exec(sql) { psql(pgDbUrl, translate(sql)); },
    pragma() {},
    close() {},
  };
}

function openTestDb(dbFile) {
  if (!PG) {
    const Database = require('better-sqlite3');
    return new Database(dbFile);
  }
  if (!pgDbUrl) throw new Error('configure() must run before openTestDb() in Postgres mode');
  return pgHandle();
}

// Drops this run's database (best effort; CI containers are discarded anyway).
function cleanup() {
  if (!PG || !pgDbUrl) return;
  try {
    const name = new URL(pgDbUrl).pathname.slice(1);
    psql(assertSafePgUrl(PG).toString(), `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } catch {}
}

module.exports = { configure, openTestDb, isPostgresMode, cleanup };
