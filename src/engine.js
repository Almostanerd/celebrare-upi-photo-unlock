/**
 * Persistent Payment & Photo Unlock Engine
 * Persists state to data/db.json and enforces:
 * - Multi-photographer & multi-event isolation
 * - 5-minute payment TTL (no silent unlock after expiry)
 * - Unique UTR idempotency (duplicate replay blocked)
 * - Ambiguity protection when concurrent identical amounts lack orderTag
 * - Selective photo unlocking (only paid photos in that request unlock)
 */

const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");

const PAYMENT_TTL_MS = 5 * 60 * 1000; // 5 minutes

class PaymentEngine {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.state = {
      photographers: [],
      events: [],
      photos: [],
      requests: [],
      transactions: [], // unique UTR records
      inboxEmails: [],  // raw emails received & their verification verdict
      auditLog: []
    };
    this.loadOrSeed();
  }

  save() {
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    const tmp = `${this.dbPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
    fs.renameSync(tmp, this.dbPath);
  }

  loadOrSeed() {
    if (fs.existsSync(this.dbPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.dbPath, "utf8"));
        if (parsed && Array.isArray(parsed.photographers)) {
          this.state = parsed;
          return;
        }
      } catch (_) {}
    }
    this.seedDefaults();
    this.save();
  }

  resetDemo() {
    this.state = {
      photographers: [],
      events: [],
      photos: [],
      requests: [],
      transactions: [],
      inboxEmails: [],
      auditLog: []
    };
    this.seedDefaults();
    this.save();
    return this.getSnapshot();
  }

  seedDefaults() {
    this.state.photographers.push(
      {
        id: "p_arjun",
        name: "Arjun Deshmukh",
        studio: "Deshmukh Frames",
        upiId: "arjun.frames@okaxis",
        intakeEmail: "arjun@pay.celebrare-events.in"
      },
      {
        id: "p_kavya",
        name: "Kavya Menon",
        studio: "Menon Lensworks",
        upiId: "kavya.lens@okicici",
        intakeEmail: "kavya@pay.celebrare-events.in"
      }
    );

    this.state.events.push(
      {
        id: "e_garba",
        photographerId: "p_arjun",
        title: "Surat Navratri Mahotsav",
        location: "SIECC Dome, Surat",
        date: "2026-10-16"
      },
      {
        id: "e_run",
        photographerId: "p_kavya",
        title: "Kochi Half Marathon",
        location: "Marine Drive, Kochi",
        date: "2026-11-22"
      }
    );

    this.state.photos.push(
      { id: "ph_101", eventId: "e_garba", label: "Aarti Glow #012", priceInr: 150, accent: "#ea580c" },
      { id: "ph_102", eventId: "e_garba", label: "Garba Twirl #048", priceInr: 150, accent: "#db2777" },
      { id: "ph_103", eventId: "e_garba", label: "Group Frame #091", priceInr: 200, accent: "#7c3aed" },
      { id: "ph_201", eventId: "e_run", label: "10K Split #007", priceInr: 120, accent: "#0284c7" },
      { id: "ph_202", eventId: "e_run", label: "Finish Arch #054", priceInr: 180, accent: "#059669" },
      { id: "ph_203", eventId: "e_run", label: "Podium Smile #102", priceInr: 120, accent: "#d97706" }
    );

    this.log("SYSTEM_SEEDED", "Initialized 2 photographers, 2 events, and 6 event photos");
  }

  addPhotographer({ name, studio, upiId, intakeEmail, eventTitle }) {
    const id = `p_${uuidv4().slice(0, 5)}`;
    const cleanUpi = upiId.trim().toLowerCase();
    const email = (intakeEmail || `${id}@pay.celebrare-events.in`).trim().toLowerCase();

    const photographer = {
      id,
      name: name.trim(),
      studio: (studio || `${name.trim()} Studio`).trim(),
      upiId: cleanUpi,
      intakeEmail: email
    };
    this.state.photographers.push(photographer);

    let createdEvent = null;
    if (eventTitle && eventTitle.trim()) {
      const eid = `e_${uuidv4().slice(0, 5)}`;
      createdEvent = {
        id: eid,
        photographerId: id,
        title: eventTitle.trim(),
        location: "Event Grounds",
        date: new Date().toISOString().slice(0, 10)
      };
      this.state.events.push(createdEvent);
      this.state.photos.push(
        { id: `ph_${uuidv4().slice(0, 4)}`, eventId: eid, label: "Opening Moment #01", priceInr: 100, accent: "#4f46e5" },
        { id: `ph_${uuidv4().slice(0, 4)}`, eventId: eid, label: "Candid Highlight #02", priceInr: 150, accent: "#0d9488" }
      );
    }

    this.log("PHOTOGRAPHER_ADDED", `Added ${photographer.name} (${photographer.upiId}) -> ${photographer.intakeEmail}`);
    this.save();
    return { photographer, event: createdEvent };
  }

  createRequest({ eventId, photoIds, guestLabel = "Guest" }) {
    const evt = this.state.events.find((e) => e.id === eventId);
    if (!evt) throw new Error("Selected event does not exist");

    const photographer = this.state.photographers.find((p) => p.id === evt.photographerId);
    if (!photographer) throw new Error("Photographer record missing");

    const uniqueIds = [...new Set(photoIds || [])];
    if (uniqueIds.length === 0) throw new Error("Select at least one photo");

    let amountPaise = 0;
    for (const pid of uniqueIds) {
      const photo = this.state.photos.find((p) => p.id === pid && p.eventId === eventId);
      if (!photo) throw new Error(`Photo ${pid} does not belong to event ${eventId}`);
      amountPaise += Math.round(photo.priceInr * 100);
    }

    const now = Date.now();
    const orderTag = `ORD-${uuidv4().replace(/-/g, "").slice(0, 4).toUpperCase()}`;
    const id = `pay_${uuidv4().slice(0, 8)}`;
    const amountInr = (amountPaise / 100).toFixed(2);

    const params = new URLSearchParams({
      pa: photographer.upiId,
      pn: photographer.studio,
      am: amountInr,
      cu: "INR",
      tn: orderTag
    });

    const reqObj = {
      id,
      orderTag,
      photographerId: photographer.id,
      photographerName: photographer.name,
      photographerStudio: photographer.studio,
      photographerUpiId: photographer.upiId,
      intakeEmail: photographer.intakeEmail,
      eventId: evt.id,
      eventTitle: evt.title,
      guestLabel,
      photoIds: uniqueIds,
      amountPaise,
      amountInr,
      upiIntentUrl: `upi://pay?${params.toString()}`,
      status: "PENDING", // PENDING | PAID | EXPIRED
      createdAt: now,
      expiresAt: now + PAYMENT_TTL_MS,
      paidAt: null,
      matchedUtr: null,
      latePayment: null
    };

    this.state.requests.unshift(reqObj);
    this.log("PAYMENT_REQUEST_CREATED", `${orderTag} for ₹${amountInr} (${uniqueIds.length} photo(s)) -> ${photographer.upiId}`);
    this.save();
    return this.enrichRequest(reqObj);
  }

  syncExpiry(reqObj) {
    if (reqObj.status === "PENDING" && Date.now() > reqObj.expiresAt) {
      reqObj.status = "EXPIRED";
      this.log("REQUEST_EXPIRED", `${reqObj.orderTag} expired after 5-minute window`);
    }
    return reqObj;
  }

  expireNow(requestId) {
    const reqObj = this.state.requests.find((r) => r.id === requestId);
    if (!reqObj) throw new Error("Payment request not found");
    reqObj.expiresAt = Date.now() - 1000;
    this.syncExpiry(reqObj);
    this.save();
    return this.enrichRequest(reqObj);
  }

  enrichRequest(reqObj) {
    this.syncExpiry(reqObj);
    const remainingSec = reqObj.status === "PENDING" ? Math.max(0, Math.ceil((reqObj.expiresAt - Date.now()) / 1000)) : 0;
    const eventPhotos = this.state.photos.filter((p) => p.eventId === reqObj.eventId);

    return {
      ...reqObj,
      remainingSec,
      photos: eventPhotos.map((p) => {
        const selected = reqObj.photoIds.includes(p.id);
        const unlocked = reqObj.status === "PAID" && selected;
        return {
          ...p,
          selected,
          unlocked,
          downloadPath: unlocked ? `/api/download/${p.id}?requestId=${reqObj.id}` : null
        };
      })
    };
  }

  /**
   * Reconciles a parsed email against payment requests
   */
  reconcileEmail({ trustCheck, parsedPayment, bodyText }) {
    for (const r of this.state.requests) {
      this.syncExpiry(r);
    }

    const emailRecord = {
      id: `eml_${uuidv4().slice(0, 7)}`,
      receivedAt: new Date().toISOString(),
      from: trustCheck.from,
      to: trustCheck.to,
      subject: trustCheck.subject,
      trusted: trustCheck.trusted,
      trustReason: trustCheck.reason,
      bankName: trustCheck.bankName,
      parsed: parsedPayment,
      snippet: bodyText.slice(0, 180),
      verdict: "PENDING",
      detail: ""
    };

    // 1. Reject untrusted / unauthenticated emails immediately
    if (!trustCheck.trusted) {
      emailRecord.verdict = "REJECTED_UNTRUSTED";
      emailRecord.detail = trustCheck.reason;
      this.state.inboxEmails.unshift(emailRecord);
      this.log("UNTRUSTED_EMAIL_BLOCKED", `From ${trustCheck.from}: ${trustCheck.reason}`);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 2. Validate payment fields extracted from email
    if (!parsedPayment || !parsedPayment.valid) {
      emailRecord.verdict = "PARSE_FAILED";
      emailRecord.detail = parsedPayment?.reason || "Could not parse credit alert fields";
      this.state.inboxEmails.unshift(emailRecord);
      this.log("EMAIL_PARSE_FAILED", emailRecord.detail);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 3. Duplicate UTR / replay check
    const existingTxn = this.state.transactions.find((t) => t.utr === parsedPayment.utr);
    if (existingTxn) {
      emailRecord.verdict = "DUPLICATE_UTR";
      emailRecord.detail = `UTR ${parsedPayment.utr} already recorded (${existingTxn.status} on ${existingTxn.requestTag || "none"})`;
      this.state.inboxEmails.unshift(emailRecord);
      this.log("DUPLICATE_UTR_REJECTED", emailRecord.detail);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 4. Identify photographer by intakeEmail or UPI VPA in email
    const photographer = this.state.photographers.find(
      (p) =>
        (trustCheck.to && p.intakeEmail === trustCheck.to) ||
        (parsedPayment.vpa && p.upiId === parsedPayment.vpa)
    );

    if (!photographer) {
      emailRecord.verdict = "UNKNOWN_RECIPIENT";
      emailRecord.detail = `No photographer mapped to '${trustCheck.to}' or VPA '${parsedPayment.vpa || "none"}'`;
      this.state.inboxEmails.unshift(emailRecord);
      this.log("UNKNOWN_RECIPIENT", emailRecord.detail);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 5. Find active PENDING requests for this photographer & exact paise amount
    const pendingMatches = this.state.requests.filter(
      (r) =>
        r.photographerId === photographer.id &&
        r.status === "PENDING" &&
        r.amountPaise === parsedPayment.amountPaise
    );

    let targetReq = null;
    if (parsedPayment.orderTag) {
      targetReq = pendingMatches.find((r) => r.orderTag === parsedPayment.orderTag) || null;
    }
    if (!targetReq && pendingMatches.length === 1) {
      targetReq = pendingMatches[0];
    } else if (!targetReq && pendingMatches.length > 1) {
      this.state.transactions.push({
        utr: parsedPayment.utr,
        photographerId: photographer.id,
        requestId: null,
        requestTag: null,
        amountPaise: parsedPayment.amountPaise,
        status: "HELD_AMBIGUOUS",
        recordedAt: Date.now()
      });
      emailRecord.verdict = "AMBIGUOUS_CONCURRENT";
      emailRecord.detail = `${pendingMatches.length} pending requests of ₹${parsedPayment.amountInr} found without unique order tag; held safely`;
      this.state.inboxEmails.unshift(emailRecord);
      this.log("AMBIGUOUS_HELD", `UTR ${parsedPayment.utr}: ${emailRecord.detail}`);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 6. If no active PENDING request matched, check if an EXPIRED request matches (payment arrived >5 mins)
    if (!targetReq) {
      const expiredMatches = this.state.requests
        .filter(
          (r) =>
            r.photographerId === photographer.id &&
            r.status === "EXPIRED" &&
            r.amountPaise === parsedPayment.amountPaise &&
            (!parsedPayment.orderTag || r.orderTag === parsedPayment.orderTag)
        )
        .sort((a, b) => b.expiresAt - a.expiresAt);

      if (expiredMatches.length > 0) {
        const expReq = expiredMatches[0];
        expReq.latePayment = {
          utr: parsedPayment.utr,
          amountInr: parsedPayment.amountInr,
          bankName: trustCheck.bankName,
          receivedAt: Date.now()
        };
        this.state.transactions.push({
          utr: parsedPayment.utr,
          photographerId: photographer.id,
          requestId: expReq.id,
          requestTag: expReq.orderTag,
          amountPaise: parsedPayment.amountPaise,
          status: "LATE_AFTER_EXPIRY",
          recordedAt: Date.now()
        });
        emailRecord.verdict = "LATE_AFTER_5MIN";
        emailRecord.detail = `Payment arrived after 5-min expiry for ${expReq.orderTag}. Kept EXPIRED; flagged for manual resolution`;
        this.state.inboxEmails.unshift(emailRecord);
        this.log("LATE_PAYMENT_FLAGGED", `UTR ${parsedPayment.utr} for ${expReq.orderTag} arrived past 5-min limit`);
        this.save();
        return {
          accepted: false,
          verdict: emailRecord.verdict,
          message: emailRecord.detail,
          request: this.enrichRequest(expReq),
          emailRecord
        };
      }

      emailRecord.verdict = "NO_MATCHING_REQUEST";
      emailRecord.detail = `No pending request of ₹${parsedPayment.amountInr} for ${photographer.name}`;
      this.state.inboxEmails.unshift(emailRecord);
      this.log("NO_MATCHING_REQUEST", `UTR ${parsedPayment.utr}: ${emailRecord.detail}`);
      this.save();
      return { accepted: false, verdict: emailRecord.verdict, message: emailRecord.detail, emailRecord };
    }

    // 7. Confirm payment & selectively unlock only requested photos
    targetReq.status = "PAID";
    targetReq.paidAt = Date.now();
    targetReq.matchedUtr = parsedPayment.utr;

    this.state.transactions.push({
      utr: parsedPayment.utr,
      photographerId: photographer.id,
      requestId: targetReq.id,
      requestTag: targetReq.orderTag,
      amountPaise: parsedPayment.amountPaise,
      status: "PAID",
      recordedAt: Date.now()
    });

    emailRecord.verdict = "CONFIRMED_PAID";
    emailRecord.detail = `Confirmed ₹${parsedPayment.amountInr} (UTR ${parsedPayment.utr}) for ${targetReq.orderTag}; unlocked ${targetReq.photoIds.length} photo(s)`;
    this.state.inboxEmails.unshift(emailRecord);
    this.log("PAYMENT_CONFIRMED", emailRecord.detail);
    this.save();

    return {
      accepted: true,
      verdict: emailRecord.verdict,
      message: emailRecord.detail,
      request: this.enrichRequest(targetReq),
      emailRecord
    };
  }

  log(event, detail) {
    this.state.auditLog.unshift({
      id: uuidv4().slice(0, 8),
      ts: new Date().toISOString(),
      event,
      detail
    });
    if (this.state.auditLog.length > 150) this.state.auditLog.length = 150;
  }

  getSnapshot() {
    for (const r of this.state.requests) {
      this.syncExpiry(r);
    }
    return {
      photographers: this.state.photographers,
      events: this.state.events,
      photos: this.state.photos,
      requests: this.state.requests.map((r) => this.enrichRequest(r)),
      transactions: this.state.transactions,
      inboxEmails: this.state.inboxEmails,
      auditLog: this.state.auditLog
    };
  }
}

module.exports = { PaymentEngine, PAYMENT_TTL_MS };
