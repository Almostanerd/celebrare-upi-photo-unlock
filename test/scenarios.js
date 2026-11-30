const assert = require("assert");
const path = require("path");
const fs = require("fs");
const { PaymentEngine } = require("../src/engine");
const { parseRawEmailMessage } = require("../src/mimeParser");

const tmpDb = path.join(__dirname, "../data/test-db.json");
if (fs.existsSync(tmpDb)) fs.unlinkSync(tmpDb);

const engine = new PaymentEngine(tmpDb);

function ingest(rawEmail) {
  return engine.reconcileEmail(parseRawEmailMessage(rawEmail));
}

// 1. Two photographers & selective photo unlock
const req1 = engine.createRequest({ eventId: "e_garba", photoIds: ["ph_101"], guestLabel: "Guest A" });
assert.strictEqual(req1.amountInr, "150.00");
assert.strictEqual(req1.photographerUpiId, "arjun.frames@okaxis");

const validRes = ingest(
  `From: alerts@hdfcbank.net\nTo: arjun@pay.celebrare-events.in\nSubject: Rs 150 credited\nAuthentication-Results: dkim=pass; spf=pass\n\nRs. 150.00 credited to arjun.frames@okaxis via UPI Ref 918273645501 (${req1.orderTag}).`
);
assert.strictEqual(validRes.accepted, true);
assert.strictEqual(validRes.request.status, "PAID");
const unlockedIds = validRes.request.photos.filter((p) => p.unlocked).map((p) => p.id);
assert.deepStrictEqual(unlockedIds, ["ph_101"]);

// 2. Duplicate UTR blocked
const dupRes = ingest(
  `From: alerts@hdfcbank.net\nTo: arjun@pay.celebrare-events.in\nSubject: Rs 150 credited\nAuthentication-Results: dkim=pass; spf=pass\n\nRs. 150.00 credited to arjun.frames@okaxis via UPI Ref 918273645501 (${req1.orderTag}).`
);
assert.strictEqual(dupRes.accepted, false);
assert.strictEqual(dupRes.verdict, "DUPLICATE_UTR");

// 3. Untrusted / failed DKIM email rejected
const req2 = engine.createRequest({ eventId: "e_run", photoIds: ["ph_201"], guestLabel: "Guest B" });
const badEmailRes = ingest(
  `From: alerts@hdfcbank.net\nTo: kavya@pay.celebrare-events.in\nSubject: Rs 120 credited\nAuthentication-Results: dkim=fail; spf=fail\n\nRs. 120.00 credited to kavya.lens@okicici via UPI Ref 112233445566 (${req2.orderTag}).`
);
assert.strictEqual(badEmailRes.accepted, false);
assert.strictEqual(badEmailRes.verdict, "REJECTED_UNTRUSTED");

// 4. Late payment (> 5 minutes) does not unlock expired order
engine.expireNow(req2.id);
const lateRes = ingest(
  `From: alerts@icicibank.com\nTo: kavya@pay.celebrare-events.in\nSubject: INR 120 credited\nAuthentication-Results: dkim=pass; spf=pass\n\nINR 120.00 credited to kavya.lens@okicici via UPI Ref 778899001122 (${req2.orderTag}).`
);
assert.strictEqual(lateRes.accepted, false);
assert.strictEqual(lateRes.verdict, "LATE_AFTER_5MIN");
assert.strictEqual(lateRes.request.status, "EXPIRED");
assert.strictEqual(lateRes.request.photos.some((p) => p.unlocked), false);

fs.unlinkSync(tmpDb);
console.log("All 4 scenarios passed!");
