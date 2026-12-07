// Staff-only: review, edit and add Art places (fine art museums and galleries for the Art tab).
// Uses the same admin login as /admin (an admin token from POST /api/admin/login).
const express = require("express");
const jwt = require("jsonwebtoken");
const asyncHandler = require("../lib/asyncHandler");
const artPlaces = require("../lib/artPlaces");

const router = express.Router();

function requireAdmin(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: "Please log in." });
  try {
    const auth = jwt.verify(token, process.env.JWT_SECRET);
    if (auth.role !== "admin") return res.status(403).json({ error: "Admins only." });
    req.admin = auth.sub;
    next();
  } catch (e) {
    return res.status(401).json({ error: "Session expired. Please log in again." });
  }
}

router.get("/", requireAdmin, asyncHandler(async (req, res) => {
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
  res.json(await artPlaces.listForReview(String(req.query.status || "pending"), limit, offset));
}));

router.patch("/:id", requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ error: "Bad id." });
  let row;
  try { row = await artPlaces.edit(id, req.body || {}); } catch (e) { return res.status(400).json({ error: e.message }); }
  if (!row) return res.status(404).json({ error: "Place not found." });
  console.log(`[admin] ${req.admin} set art place ${id} "${row.name}" -> ${row.status}/${row.kind}`);
  res.json(row);
}));

// Add one by hand (a gallery the importers missed). It is approved straight away.
router.post("/", requireAdmin, asyncHandler(async (req, res) => {
  const b = req.body || {};
  const lat = parseFloat(b.lat), lon = parseFloat(b.lon);
  if (!String(b.name || "").trim() || !Number.isFinite(lat) || !Number.isFinite(lon)) return res.status(400).json({ error: "Name, lat and lon are needed." });
  const how = await artPlaces.upsert({
    name: b.name, kind: b.kind, lat, lon, address: b.address, city: b.city, region: b.region, country: b.country,
    website: b.website, status: "approved", score: 10, source: { source: "manual", id: String(Date.now()), license: "ours" },
  });
  res.status(201).json({ result: how });
}));

module.exports = router;
