// Public: fine art museums and galleries near a point, from our own reviewed list (art_places).
//   GET /api/places/art?lat=40.1&lon=-74.3&radius=20000&limit=60&kind=museum
const express = require("express");
const asyncHandler = require("../lib/asyncHandler");
const artPlaces = require("../lib/artPlaces");

const router = express.Router();

router.get("/art", asyncHandler(async (req, res) => {
  const lat = parseFloat(req.query.lat), lon = parseFloat(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "lat and lon are needed." });
  }
  const radius = Math.min(100000, Math.max(500, parseInt(req.query.radius, 10) || 20000));
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 60));
  res.set("Cache-Control", "public, max-age=300");
  res.json(await artPlaces.nearby(lat, lon, radius, limit, req.query.kind));
}));

module.exports = router;
