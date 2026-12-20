'use strict';
// The bot's ONLY door to the database. It logs in as the limited `bot_reader` role (BOT_DB_URL) and calls exactly three
// functions: bot_product_lookup, bot_gate_is_verified, bot_gate_mark_verified. No other SQL exists in the bot.
// Every call is parameterised. Errors are re-thrown as a short code only (never the URL, the query or any value).
const fs = require('node:fs');

const CODE_OK = /^[A-Za-z0-9-]{1,30}$/;
const ID_OK = /^[0-9]{5,30}$/;
const CACHE_MS = 60 * 1000;

function connectionSettings(env) {
  const url = new URL(env.BOT_DB_URL);
  const mode = url.searchParams.get('sslmode');
  url.searchParams.delete('sslmode');
  const settings = { connectionString: url.toString() };
  if (mode !== 'disable') {
    // Supabase uses its own certificate authority: BOT_DB_CA_FILE points at its public certificate file.
    settings.ssl = env.BOT_DB_CA_FILE
      ? { ca: fs.readFileSync(env.BOT_DB_CA_FILE, 'utf8'), rejectUnauthorized: true }
      : { rejectUnauthorized: true };
  }
  return settings;
}

// `pool` can be passed in by tests. Without BOT_DB_URL there is no database and every call fails (the bot stays silent).
function createDb(env = process.env, pool = null) {
  let p = pool;
  const cache = new Map(); // code -> { at, rows }
  function getPool() {
    if (!p) {
      if (!env.BOT_DB_URL) throw new Error('no-database-configured');
      const { Pool } = require('pg');
      p = new Pool({ ...connectionSettings(env), max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000 });
      p.on('error', (err) => console.error(`database connection problem: ${err.code || 'unknown'}`));
    }
    return p;
  }
  async function run(sql, params) {
    try {
      return await getPool().query(sql, params);
    } catch (err) {
      throw new Error(`database-error:${err.code || err.message}`.slice(0, 80));
    }
  }
  return {
    async lookup(code) {
      if (!CODE_OK.test(String(code))) return [];
      const key = String(code).toUpperCase();
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
      const res = await run('SELECT * FROM bot_product_lookup($1)', [key]);
      cache.set(key, { at: Date.now(), rows: res.rows });
      if (cache.size > 500) cache.delete(cache.keys().next().value);
      return res.rows;
    },
    async isVerified(id) {
      if (!ID_OK.test(String(id))) return false;
      const res = await run('SELECT bot_gate_is_verified($1) AS v', [String(id)]);
      return res.rows[0].v === true;
    },
    async markVerified(id) {
      if (!ID_OK.test(String(id))) return;
      await run('SELECT bot_gate_mark_verified($1)', [String(id)]);
    },
    async close() { if (p) await p.end(); },
  };
}

module.exports = { createDb };
