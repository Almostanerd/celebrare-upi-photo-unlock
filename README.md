# Celebrare — Direct UPI Photo Gallery

**Demo Video:** [Watch the 5-Minute Walkthrough](https://drive.google.com/file/d/1TYJeNXttZiM5kkJ6P6knAF6go3d6i2r6/view?usp=sharing)

Guests pick event photos, pay the photographer directly using a 5-minute `upi://pay` QR code (zero gateway cut), and unlock **only** the photos they paid for once a verified bank credit email arrives through Cloudflare.

## Architecture & Flow

![System Architecture](./docs/architecture.png)
![Verification Flow](./docs/verification-flow.png)

## Architecture Choices: Why X, Why Not A / B / C?

### 1. Direct P2P UPI QR (`upi://pay`)
- **Why this:** Money settles straight into the photographer's bank account with ₹0 transaction fees and zero merchant onboarding friction.
- **Why not Razorpay / Cashfree / PhonePe PG:** Payment gateways charge ~2% MDR, require full merchant KYC for every freelance photographer, and add settlement delays and GST reconciliation overhead on ₹120–₹200 photo orders.
- **Why not manual "show me your GPay screen":** Fake UPI payment apps and edited screenshots are trivial to pull off at crowded events, and stopping to verify phones interrupts the photographer while shooting.

### 2. Cloudflare Email Routing + Email Worker
- **Why this:** Every photographer gets a dedicated intake address (`<slug>@pay.celebrare-events.in`). Cloudflare receives bank credit alerts at the edge, stamps cryptographic `SPF`/`DKIM`/`DMARC` results, and triggers a Worker that forwards an HMAC-signed JSON webhook to our backend immediately.
- **Why not bank / Account Aggregator APIs:** Direct retail bank webhook APIs aren't openly available to small apps without heavy enterprise tie-ups, whereas every Indian bank already sends credit alert emails by default.
- **Why not Gmail OAuth / IMAP inbox polling:** Asking photographers to grant read permissions to their personal Gmail accounts is a major privacy/trust blocker, and IMAP polling introduces lag and background daemon overhead.
- **Why not running our own Postfix / SMTP mail server:** Self-hosting mail servers means maintaining MX/TLS/spam infrastructure and writing custom `Authentication-Results` verification from scratch—Cloudflare handles edge mail reception and auth header verification out of the box.

### 3. Strict Sender Allowlist + DKIM/SPF Gate
- **Why this:** Checking that the sender matches a real bank domain (`alerts@hdfcbank.net`, `alerts@icicibank.com`, etc.) **and** passed `DKIM` + `SPF`/`DMARC` stops spoofed emails before any order state changes (`REJECTED_UNTRUSTED`).
- **Why not parsing email body text alone:** Anyone who discovers an intake address could send a plain email saying `"Rs. 150 credited via UPI Ref 123456"` from a personal Gmail account and unlock photos for free.

### 4. Unique UTR Deduplication + Exact Paise Matching
- **Why this:** Every genuine UPI transfer carries a unique 12-digit UTR/UPI reference. Storing processed UTRs once blocks receipt replays (`DUPLICATE_UTR`), while matching `Photographer + PENDING status + exact paise amount` (with `ORD-XXXX` as a tie-breaker) prevents ₹1 partial-payment tricks.
- **Why not trusting `ORD-XXXX` in the UPI `tn` note alone:** Indian consumer UPI apps frequently truncate, strip, or overwrite the `tn` remarks field on P2P transfers, so matching must still work reliably using the photographer route + exact paise amount.
- **Why not auto-guessing when two concurrent orders have the exact same amount:** If two guests request ₹150.00 from the same photographer at the exact same time without a preserved `ORD-XXXX` tag, unlocking either one risks giving photos to the wrong person—so the system holds it (`AMBIGUOUS_CONCURRENT`) instead of guessing.

### 5. Strict 5-Minute Expiry (`EXPIRED` + `LATE_AFTER_5MIN`)
- **Why this:** Checkout sessions expire after 5 minutes. If a credit email arrives after expiry, the order stays `EXPIRED` and the UTR is logged as `LATE_AFTER_5MIN` for manual review or refund.
- **Why not auto-unlocking whenever a matching amount arrives later:** A late transfer could belong to an abandoned session or a re-attempted cart, so silently unlocking an expired request creates reconciliation and dispute issues.

### 6. Server-Side Selective Photo Unlocking
- **Why this:** Download routes verify both `status === "PAID"` and that the requested `photoId` belongs to that specific order's `photoIds`.
- **Why not unlocking the entire event gallery on payment:** One guest paying ₹150 would expose every other guest's photos in that event.

### 7. Local JSON Persistence (`data/db.json`) for the Prototype
- **Why this:** Zero external database setup—anyone reviewing the repo can run `npm test` and `npm start` immediately and inspect or reset state cleanly.
- **Why not deploying this prototype as-is to Vercel:** Serverless platforms have ephemeral, read-only filesystems across invocations, so local JSON state wouldn't persist reliably without swapping in a managed database first.

## How to Run Locally

1. **Install dependencies, run automated tests, and start the app (Terminal 1):**
   ```bash
   npm install
   npm test
   npm start
   ```
   Open `http://localhost:3000`.

2. **Start the Cloudflare Email Worker locally (Terminal 2):**
   ```bash
   cd cloudflare-worker
   npx wrangler dev --var WEBHOOK_URL:http://localhost:3000/api/webhooks/cloudflare-email
   ```

3. **Run the demo scenarios (Terminal 3 — PowerShell):**
   ```powershell
   Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
   .\demo-commands.ps1 -Step valid
   .\demo-commands.ps1 -Step duplicate
   .\demo-commands.ps1 -Step spoofed
   .\demo-commands.ps1 -Step late-kavya
   ```

## Scaling to Production (More Photographers & Banks)

- **More photographers:** Use a single Cloudflare catch-all rule (`*@pay.celebrare-events.in`) so adding photographers needs zero DNS/mailbox setup. Move from `data/db.json` to Cloudflare D1 or PostgreSQL with a `UNIQUE` constraint on `utr`, composite indexes on `(photographer_id, status, amount_paise)`, and a 1–99 paise offset (`₹150.01`, `₹150.02`) when concurrent orders share the exact same rupee total.
- **More banks:** Add bank alert senders to `BANK_SENDER_ALLOWLIST`, plug modular bank parsers into `src/mimeParser.js`, and route unrecognized email templates into a dead-letter table for replay without losing payments.