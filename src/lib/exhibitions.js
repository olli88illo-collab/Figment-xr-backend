// Exhibitions shown on the app's News page ("current" and "upcoming"). FigmentXR staff add them in the admin page.
// Own small table, so no other file has to change. Dates are plain calendar days (no time of day), counted in New York time.
const { Pool } = require("pg");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false },
});

let ready = null;
function init() {
  if (!ready) {
    ready = pool.query(`
      CREATE TABLE IF NOT EXISTS exhibitions (
        id SERIAL PRIMARY KEY,
        title TEXT NOT NULL,
        venue TEXT,
        city TEXT,
        state TEXT,
        description TEXT,
        starts_on DATE NOT NULL,
        ends_on DATE NOT NULL,
        link TEXT,
        lat DOUBLE PRECISION,
        lon DOUBLE PRECISION,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const COLS = `id, title, venue, city, state, description,
  to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, link, lat, lon,
  CASE WHEN starts_on <= (now() AT TIME ZONE 'America/New_York')::date THEN 'current' ELSE 'upcoming' END AS status`;

function shape(x) {
  return {
    id: x.id, title: x.title, venue: x.venue || "", city: x.city || "", state: x.state || "", description: x.description || "",
    startsOn: x.starts_on, endsOn: x.ends_on, link: x.link || null, lat: x.lat, lon: x.lon, status: x.status,
  };
}

/** What the app shows: everything that has not ended yet, current ones first (ending soonest), then upcoming (opening soonest). */
async function listActive() {
  await init();
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM exhibitions WHERE ends_on >= (now() AT TIME ZONE 'America/New_York')::date
     ORDER BY (starts_on <= (now() AT TIME ZONE 'America/New_York')::date) DESC, CASE WHEN starts_on <= (now() AT TIME ZONE 'America/New_York')::date THEN ends_on ELSE starts_on END ASC LIMIT 200`);
  return rows.map(shape);
}

/** Everything, newest first (admin page). */
async function listAll() {
  await init();
  const { rows } = await pool.query(`SELECT ${COLS} FROM exhibitions ORDER BY starts_on DESC, id DESC LIMIT 500`);
  return rows.map(shape);
}

async function add(e) {
  await init();
  const { rows } = await pool.query(
    "INSERT INTO exhibitions (title, venue, city, state, description, starts_on, ends_on, link, lat, lon) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id",
    [e.title, e.venue, e.city, e.state, e.description, e.startsOn, e.endsOn, e.link, e.lat, e.lon]
  );
  return rows[0].id;
}

async function remove(id) {
  await init();
  await pool.query("DELETE FROM exhibitions WHERE id = $1", [id]);
}

module.exports = { listActive, listAll, add, remove };
