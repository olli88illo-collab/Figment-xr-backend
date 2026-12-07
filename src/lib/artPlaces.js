// The Art database: fine art museums and galleries, kept in our own Postgres table (art_places).
//
// Why our own table: automated sources can't tell "fine art" from "a shop with paintings", and Google's terms forbid storing its place data.
// So places are imported from open sources (Wikidata, OpenStreetMap, the IMLS museum file), land here as "pending" (or "approved" when the
// source is already reliable), and staff approve or reject the rest in the review page (/admin/art-places).
// The app only ever sees "approved" rows.
const db = require("./db");
const { distanceM } = require("./geo");

const KINDS = ["museum", "gallery", "arts"];       // arts = arts centre; the app already knows these three labels
const STATUSES = ["pending", "approved", "rejected"];

let readyPromise = null;
function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      await db.pool.query(`
        CREATE TABLE IF NOT EXISTS art_places (
          id          SERIAL PRIMARY KEY,
          name        TEXT NOT NULL,
          kind        TEXT NOT NULL DEFAULT 'gallery',
          lat         DOUBLE PRECISION NOT NULL,
          lon         DOUBLE PRECISION NOT NULL,
          address     TEXT NOT NULL DEFAULT '',
          city        TEXT NOT NULL DEFAULT '',
          region      TEXT NOT NULL DEFAULT '',
          country     TEXT NOT NULL DEFAULT '',
          website     TEXT NOT NULL DEFAULT '',
          wikidata_id TEXT,
          status      TEXT NOT NULL DEFAULT 'pending',
          score       INTEGER NOT NULL DEFAULT 0,
          sources     JSONB NOT NULL DEFAULT '[]'::jsonb,   -- [{ source, id, license }] every source that listed this place
          notes       TEXT NOT NULL DEFAULT '',
          created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await db.pool.query(`CREATE INDEX IF NOT EXISTS art_places_geo_idx ON art_places (status, lat, lon)`);
      await db.pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS art_places_wikidata_idx ON art_places (wikidata_id) WHERE wikidata_id IS NOT NULL`);
    })().catch((e) => { readyPromise = null; throw e; });
  }
  return readyPromise;
}

// "The Morris Museum" and "Morris Museum" are the same place: compare names without case, accents, "the", and punctuation.
function normName(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/^the\s+/, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
}

// Approved places near a point, closest first. Same shape as the app's Place: id, name, lat, lon, sub, address, distM.
async function nearby(lat, lon, radiusM, limit, kind) {
  await ready();
  const dLat = radiusM / 111320;
  const dLon = radiusM / (111320 * Math.max(0.05, Math.cos((lat * Math.PI) / 180)));
  const args = [lat - dLat, lat + dLat, lon - dLon, lon + dLon];
  let sql = `SELECT id, name, kind, lat, lon, address, city, website FROM art_places
             WHERE status = 'approved' AND lat BETWEEN $1 AND $2 AND lon BETWEEN $3 AND $4`;
  if (kind && KINDS.includes(kind)) { args.push(kind); sql += ` AND kind = $5`; }
  const { rows } = await db.pool.query(sql, args);
  return rows
    .map((r) => ({
      id: `art:${r.id}`, name: r.name, lat: r.lat, lon: r.lon, sub: r.kind,
      address: [r.address, r.city].filter(Boolean).join(", "), website: r.website,
      distM: Math.round(distanceM(lat, lon, r.lat, r.lon)),
    }))
    .filter((p) => p.distM <= radiusM)
    .sort((a, b) => a.distM - b.distM)
    .slice(0, limit);
}

// Add a place, or merge it into one we already have (same Wikidata item, or the same name within 150 m).
// row: { name, kind, lat, lon, address, city, region, country, website, wikidataId, status, score, source: {source,id,license} }
// Returns "inserted" | "merged".
async function upsert(row) {
  await ready();
  const name = String(row.name || "").trim();
  if (!name || !Number.isFinite(row.lat) || !Number.isFinite(row.lon)) throw new Error("A place needs a name and coordinates.");
  const kind = KINDS.includes(row.kind) ? row.kind : "gallery";
  const status = STATUSES.includes(row.status) ? row.status : "pending";
  const src = row.source ? [row.source] : [];

  let match = null;
  if (row.wikidataId) {
    const r = await db.pool.query(`SELECT * FROM art_places WHERE wikidata_id = $1`, [row.wikidataId]);
    match = r.rows[0] || null;
  }
  if (!match) {
    const d = 0.0015; // about 150 m
    const r = await db.pool.query(`SELECT * FROM art_places WHERE lat BETWEEN $1 AND $2 AND lon BETWEEN $3 AND $4`,
      [row.lat - d, row.lat + d, row.lon - d * 1.4, row.lon + d * 1.4]);
    const n = normName(name);
    match = r.rows.find((m) => {
      if (distanceM(row.lat, row.lon, m.lat, m.lon) > 150) return false;
      const mn = normName(m.name);
      return mn === n || (n.length >= 6 && mn.length >= 6 && (mn.includes(n) || n.includes(mn)));
    }) || null;
  }

  if (!match) {
    await db.pool.query(
      `INSERT INTO art_places (name, kind, lat, lon, address, city, region, country, website, wikidata_id, status, score, sources)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)`,
      [name, kind, row.lat, row.lon, row.address || "", row.city || "", row.region || "", row.country || "",
       row.website || "", row.wikidataId || null, status, row.score || 0, JSON.stringify(src)]);
    return "inserted";
  }

  // Merge: fill in what is missing, add the source, add up the evidence. Never undo a decision staff already made.
  const sources = Array.isArray(match.sources) ? match.sources : [];
  for (const s of src) if (!sources.some((x) => x.source === s.source && x.id === s.id)) sources.push(s);
  const better = status === "approved" && match.status === "pending" ? "approved" : match.status;
  await db.pool.query(
    `UPDATE art_places SET
       address = CASE WHEN address = '' THEN $2 ELSE address END,
       city    = CASE WHEN city = '' THEN $3 ELSE city END,
       region  = CASE WHEN region = '' THEN $4 ELSE region END,
       country = CASE WHEN country = '' THEN $5 ELSE country END,
       website = CASE WHEN website = '' THEN $6 ELSE website END,
       wikidata_id = COALESCE(wikidata_id, $7),
       status = $8, score = GREATEST(score, $9) + 1, sources = $10::jsonb, updated_at = now()
     WHERE id = $1`,
    [match.id, row.address || "", row.city || "", row.region || "", row.country || "", row.website || "",
     row.wikidataId || null, better, row.score || 0, JSON.stringify(sources)]);
  return "merged";
}

// The review list: highest score first (most likely fine art), so the good ones are quick to approve.
async function listForReview(status, limit, offset) {
  await ready();
  const st = STATUSES.includes(status) ? status : "pending";
  const { rows } = await db.pool.query(
    `SELECT * FROM art_places WHERE status = $1 ORDER BY score DESC, name ASC LIMIT $2 OFFSET $3`, [st, limit, offset]);
  const c = await db.pool.query(`SELECT status, COUNT(*)::int AS n FROM art_places GROUP BY status`);
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const r of c.rows) counts[r.status] = r.n;
  return { places: rows, counts };
}

// Staff edits: status, kind, name, address, website, notes.
async function edit(id, patch) {
  await ready();
  const sets = []; const args = [id];
  const add = (col, val) => { args.push(val); sets.push(`${col} = $${args.length}`); };
  if (patch.status !== undefined) { if (!STATUSES.includes(patch.status)) throw new Error("Bad status."); add("status", patch.status); }
  if (patch.kind !== undefined) { if (!KINDS.includes(patch.kind)) throw new Error("Bad kind."); add("kind", patch.kind); }
  for (const f of ["name", "address", "city", "website", "notes"]) {
    if (patch[f] !== undefined) add(f, String(patch[f]).slice(0, 300));
  }
  if (!sets.length) return null;
  const { rows } = await db.pool.query(`UPDATE art_places SET ${sets.join(", ")}, updated_at = now() WHERE id = $1 RETURNING *`, args);
  return rows[0] || null;
}

module.exports = { ready, nearby, upsert, listForReview, edit, normName, KINDS, STATUSES };
