const express = require("express");
const crypto = require("crypto");
const path = require("path");
const QRCode = require("qrcode");
const { PaymentEngine } = require("./engine");
const { parseRawEmailMessage } = require("./mimeParser");

const app = express();
const dbPath = path.join(__dirname, "../data/db.json");
const engine = new PaymentEngine(dbPath);
const HMAC_SECRET = process.env.WORKER_HMAC_SECRET || "celebrare-dev-hmac-secret";

app.use(express.json({ limit: "2mb" }));
app.use(express.text({ type: ["message/rfc822", "text/plain"], limit: "2mb" }));
app.use(express.static(path.join(__dirname, "../public")));

app.get("/api/snapshot", (req, res) => {
  res.json(engine.getSnapshot());
});

app.post("/api/reset", (req, res) => {
  res.json(engine.resetDemo());
});

app.post("/api/photographers", (req, res) => {
  try {
    const { name, studio, upiId, intakeEmail, eventTitle } = req.body;
    if (!name || !upiId) {
      return res.status(400).json({ error: "Photographer name and UPI ID are required" });
    }
    const result = engine.addPhotographer({ name, studio, upiId, intakeEmail, eventTitle });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post("/api/payment-requests", async (req, res) => {
  try {
    const { eventId, photoIds, guestLabel } = req.body;
    const created = engine.createRequest({ eventId, photoIds, guestLabel });
    const qrDataUrl = await QRCode.toDataURL(created.upiIntentUrl, { width: 210, margin: 1 });
    res.status(201).json({ ...created, qrDataUrl });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.get("/api/payment-requests/:id", async (req, res) => {
  const found = engine.state.requests.find((r) => r.id === req.params.id);
  if (!found) return res.status(404).json({ error: "Payment request not found" });
  const enriched = engine.enrichRequest(found);
  const qrDataUrl = await QRCode.toDataURL(enriched.upiIntentUrl, { width: 210, margin: 1 });
  res.json({ ...enriched, qrDataUrl });
});

app.post("/api/payment-requests/:id/expire-now", (req, res) => {
  try {
    const updated = engine.expireNow(req.params.id);
    res.json(updated);
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

app.get("/api/download/:photoId", (req, res) => {
  const { requestId } = req.query;
  const reqObj = engine.state.requests.find((r) => r.id === requestId);
  if (!reqObj) return res.status(404).json({ error: "Payment request not found" });
  const enriched = engine.enrichRequest(reqObj);

  if (enriched.status !== "PAID") {
    return res.status(403).json({ error: `Request status is ${enriched.status}; download locked` });
  }
  if (!enriched.photoIds.includes(req.params.photoId)) {
    return res.status(403).json({ error: "Photo was not part of the paid selection" });
  }

  const photo = engine.state.photos.find((p) => p.id === req.params.photoId);
  res.setHeader("Content-Disposition", `attachment; filename="${photo.id}-fullres.txt"`);
  res.type("text/plain").send(
    [
      "CELEBRARE HIGH-RES PHOTO FILE",
      `Photo ID: ${photo.id}`,
      `Title: ${photo.label}`,
      `Event: ${enriched.eventTitle}`,
      `Photographer: ${enriched.photographerName} (${enriched.photographerUpiId})`,
      `Confirmed UTR: ${enriched.matchedUtr}`,
      `Amount Verified: INR ${enriched.amountInr}`
    ].join("\n")
  );
});

/**
 * Signed webhook endpoint called by Cloudflare Email Worker
 */
app.post("/api/webhooks/cloudflare-email", (req, res) => {
  const sig = req.headers["x-celebrare-signature"];
  const ts = req.headers["x-celebrare-timestamp"];
  const rawBodyStr = JSON.stringify(req.body);

  const expectedSig = crypto
    .createHmac("sha256", HMAC_SECRET)
    .update(`${ts}.${rawBodyStr}`)
    .digest("hex");

  if (!sig || !ts || sig !== expectedSig) {
    engine.log("INVALID_WEBHOOK_SIG", "Rejected webhook payload due to missing/invalid HMAC signature");
    return res.status(401).json({ error: "Invalid HMAC signature" });
  }

  const ageSec = Math.abs(Math.floor(Date.now() / 1000) - Number(ts));
  if (ageSec > 300) {
    return res.status(401).json({ error: "Stale webhook timestamp" });
  }

  const parsed = parseRawEmailMessage(req.body);
  const outcome = engine.reconcileEmail(parsed);
  res.json(outcome);
});

/**
 * Direct Raw Email Intake endpoint (paste RFC-822 / email text + headers for testing)
 */
app.post("/api/ingest/raw-email", (req, res) => {
  try {
    const parsed = parseRawEmailMessage(req.body);
    const outcome = engine.reconcileEmail(parsed);
    res.json(outcome);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Celebrare Direct UPI v3 running at http://localhost:${PORT}`);
});
