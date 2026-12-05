const express = require("express");
const asyncHandler = require("../lib/asyncHandler");
const exhibitions = require("../lib/exhibitions");

const router = express.Router();

// Public: the News page in the app. Current and upcoming exhibitions only.
router.get("/", asyncHandler(async (req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json(await exhibitions.listActive());
}));

module.exports = router;
