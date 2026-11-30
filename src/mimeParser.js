/**
 * Real RFC-822 / Raw Email & Bank Alert Parser
 * Parses actual email headers + body (not pre-parsed JSON fields).
 */

const BANK_SENDER_ALLOWLIST = new Map([
  ["alerts@hdfcbank.net", "HDFC Bank"],
  ["alerts@icicibank.com", "ICICI Bank"],
  ["credit_alerts@sbi.co.in", "SBI"],
  ["alerts@axisbank.com", "Axis Bank"],
  ["upi.alerts@kotak.com", "Kotak Bank"]
]);

function parseRawEmailMessage(input) {
  // Supports passing either { rawEmail, from, to, subject, authResults }
  // OR a full raw RFC-822 string directly.
  let raw = typeof input === "string" ? input : input.rawEmail || "";
  raw = raw.replace(/\r\n/g, "\n");

  const splitIdx = raw.indexOf("\n\n");
  const headerBlock = splitIdx >= 0 ? raw.slice(0, splitIdx) : "";
  const bodyText = (splitIdx >= 0 ? raw.slice(splitIdx + 2) : raw)
    .replace(/=\n/g, "")
    .replace(/=3D/gi, "=")
    .trim();

  const headers = {};
  let lastKey = null;
  for (const line of headerBlock.split("\n")) {
    if (/^[ \t]/.test(line) && lastKey) {
      headers[lastKey] += " " + line.trim();
    } else {
      const colon = line.indexOf(":");
      if (colon > 0) {
        lastKey = line.slice(0, colon).trim().toLowerCase();
        headers[lastKey] = line.slice(colon + 1).trim();
      }
    }
  }

  const from = ((typeof input === "object" && input.from) || headers["from"] || "")
    .replace(/^.*<([^>]+)>.*$/, "$1")
    .trim()
    .toLowerCase();

  const to = ((typeof input === "object" && input.to) || headers["to"] || "")
    .replace(/^.*<([^>]+)>.*$/, "$1")
    .trim()
    .toLowerCase();

  const subject = (typeof input === "object" && input.subject) || headers["subject"] || "";
  const authResults = ((typeof input === "object" && input.authResults) || headers["authentication-results"] || "").toLowerCase();

  const bankName = BANK_SENDER_ALLOWLIST.get(from) || null;
  const dkimPass = /dkim=pass/i.test(authResults);
  const spfPass = /spf=pass/i.test(authResults);
  const dmarcPass = /dmarc=pass/i.test(authResults);

  // Authentic bank email requires allowlisted bank sender AND valid DKIM + (SPF or DMARC)
  const trustCheck = {
    trusted: Boolean(bankName) && dkimPass && (spfPass || dmarcPass),
    bankName,
    from,
    to,
    subject,
    dkimPass,
    spfPass,
    dmarcPass,
    reason: !bankName
      ? `Sender '${from || "unknown"}' is not on the verified bank allowlist`
      : !dkimPass
      ? "DKIM signature missing or failed (dkim!=pass)"
      : !(spfPass || dmarcPass)
      ? "SPF/DMARC check failed"
      : "Verified bank sender + DKIM/SPF"
  };

  const fullText = `${subject}\n${bodyText}`;
  const parsedPayment = extractCreditDetails(fullText);

  return {
    trustCheck,
    parsedPayment,
    bodyText
  };
}

function extractCreditDetails(text) {
  // Reject debits/reversals/failures
  if (/\b(debited|withdrawn|failed|declined|reversed|unsuccessful)\b/i.test(text) && !/\bcredited\b/i.test(text)) {
    return { valid: false, reason: "Not an incoming credit notification" };
  }

  // Amount: Rs. 250, Rs 250.00, INR 250, ₹250.50
  const amtMatch = text.match(/(?:Rs\.?|INR|₹)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i);
  if (!amtMatch) {
    return { valid: false, reason: "Amount in INR not found in email body" };
  }
  const rupees = parseFloat(amtMatch[1].replace(/,/g, ""));
  if (!Number.isFinite(rupees) || rupees <= 0) {
    return { valid: false, reason: "Invalid rupee amount" };
  }
  const amountPaise = Math.round(rupees * 100);

  // UTR / UPI Reference ID (12-digit or labeled UTR/Reference)
  const utrMatch =
    text.match(/(?:UTR|UPI\s*Ref(?:erence)?(?:\s*No\.?)?|Bank\s*Ref(?:erence)?|Ref\s*No\.?)[:\s#-]*([A-Z0-9]{8,22})/i) ||
    text.match(/\b(\d{12})\b/);

  if (!utrMatch) {
    return { valid: false, reason: "12-digit UTR / UPI reference number missing" };
  }
  const utr = utrMatch[1].toUpperCase();

  // Optional session tag (e.g. ORD-4A9C) if preserved in note
  const orderTagMatch = text.match(/\b(ORD-[A-Z0-9]{4,8})\b/i);
  const orderTag = orderTagMatch ? orderTagMatch[1].toUpperCase() : null;

  // Optional VPA mentioned in email
  const vpaMatches = text.match(/\b([a-z0-9._-]+@[a-z0-9.-]+)\b/gi) || [];
  const vpa = vpaMatches
    .map((v) => v.toLowerCase())
    .find((v) => !BANK_SENDER_ALLOWLIST.has(v)) || null;

  return {
    valid: true,
    amountPaise,
    amountInr: (amountPaise / 100).toFixed(2),
    utr,
    orderTag,
    vpa
  };
}

module.exports = {
  BANK_SENDER_ALLOWLIST,
  parseRawEmailMessage,
  extractCreditDetails
};
