export default {
  async email(message, env, ctx) {
    const rawEmail = await new Response(message.raw).text();
    const from = (message.from || "").trim().toLowerCase();
    const to = (message.to || "").trim().toLowerCase();
    const subject = message.headers.get("subject") || "";
    const authResults = message.headers.get("authentication-results") || "";
    const messageId = message.headers.get("message-id") || crypto.randomUUID();

    const payload = {
      messageId,
      from,
      to,
      subject,
      authResults,
      rawEmail,
      receivedAt: new Date().toISOString()
    };

    const bodyStr = JSON.stringify(payload);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const secret = env.WORKER_HMAC_SECRET || "celebrare-dev-hmac-secret";
    const sig = await hmacSha256(secret, `${timestamp}.${bodyStr}`);

    const res = await fetch(env.WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Celebrare-Timestamp": timestamp,
        "X-Celebrare-Signature": sig
      },
      body: bodyStr
    });

    if (!res.ok) {
      console.error("Webhook error:", res.status, await res.text());
    }
  }
};

async function hmacSha256(secret, data) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(data));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
