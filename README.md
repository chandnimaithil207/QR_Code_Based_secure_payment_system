# QRPay Shield (SecureQR)

A QR-based payment verification and fraud risk monitoring platform for Indian merchants. Merchants generate dynamic QR codes for orders, customers pay through a public payment page, and every payment is validated by a server-side fraud risk scoring engine. Payment screenshots can be verified with on-device OCR, and all suspicious activity is risk-scored, logged, and surfaced on a real-time fraud monitoring dashboard.

## Features

- **Merchant dashboard** — live stats (QRs awaiting payment, total paid, unique orders, verified payments, fraud alerts) with a 7-day transaction trend chart.
- **QR code generation** — create per-order QR codes with a secure token, merchant name, amount, and expiry time. Codes can be cancelled or regenerated.
- **Customer payment page** — a public, no-login page where customers pay by scanning the QR or pasting its token. Rejections show the exact risk score and reasons.
- **Fraud risk scoring engine (server-side)** — every payment and screenshot verification is evaluated inside the database, so scores cannot be faked from the browser. Rules cover invalid tokens, duplicate payments, cancelled/expired QR codes, fake transaction IDs, amount mismatches, duplicate screenshots (perceptual hashing), and repeated failed attempts. Each incident gets a cumulative risk score from 0–100: Low (0–29), Medium (30–59), High (60–100).
- **Atomic payments** — the payment completion function re-validates the QR and claims it in a single database operation, so a QR can never be paid twice, even with simultaneous requests. Amounts are read from the server record, never from the client.
- **Screenshot verification (OCR)** — upload a payment screenshot; text is read locally with Tesseract.js, the transaction ID and amount are extracted, then validated server-side against the transaction record, its status, and duplicate-screenshot hashes. If OCR cannot read the amount reliably, the result is marked "Manual Review" — never auto-classified as fraud.
- **Fraud monitoring dashboard** — suspicious attempt, high-risk, medium-risk, blocked, and screenshot-mismatch counters; fraud type distribution (pie) and risk score distribution (bar) charts; recent incidents; and a filterable incident log. An investigation panel shows the evidence, expected vs extracted amounts, triggered rules with points, risk score, and action taken. Merchants can mark incidents Reviewed, Resolved, or False Positive — original evidence is never deleted.
- **Real-time fraud alerts** — a live banner appears the moment a new fraud incident is recorded for the signed-in merchant, showing the risk level and reason. Duplicate notifications from repeated subscriptions are suppressed.
- **Fraud Simulation Lab** — a dedicated page with 8 test scenarios (invalid token, duplicate payment, expired QR, fake transaction ID, amount mismatch, duplicate screenshot, repeated failures, and one legitimate control payment). Each test runs the real validation logic and shows expected vs actual results, triggered rules, risk score, and action taken. All simulation records are tagged `is_simulation = true` and are excluded from the genuine fraud dashboard and statistics.
- **My QR codes** — browse, reopen, cancel, and regenerate QR codes with live status (Pending / Paid / Expired / Cancelled).
- **Currency** — Indian Rupees (₹) everywhere, formatted with the Indian numbering system (e.g. ₹1,25,000.00).

## Tech stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4, React Router
- **Charts & UI:** Recharts, lucide-react, qrcode.react
- **OCR:** Tesseract.js (runs entirely in the browser)
- **Perceptual hashing:** 64-bit average-hash computed on a canvas for duplicate screenshot detection
- **Backend:** Supabase (PostgreSQL, Row Level Security, Realtime, email/password authentication)

## Getting started

1. Install dependencies:

   ```bash
   npm install
   ```

2. Start the dev server:

   ```bash
   npm run dev
   ```

3. Open the app, create an account on the login page, and sign in to reach the dashboard.

The Supabase connection is pre-configured through environment variables (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`).

## How it works

1. The merchant generates a QR code for an order (amount, expiry, unique token).
2. The customer scans the QR or pastes the token on the public payment page.
3. The token is evaluated by the server-side risk engine (invalid / duplicate / cancelled / expired / repeated failures), then the payment is completed atomically — the transaction is inserted and the QR claimed in one step.
4. Rejected payments log a fraud incident with risk score and triggered rules; the merchant sees a live alert banner instantly.
5. To validate a payment, the merchant uploads the customer's payment screenshot. OCR extracts the details, a perceptual hash of the image is computed, and everything is verified server-side.
6. Any mismatch is logged with full evidence and appears on the fraud monitoring dashboard for investigation.

## Risk rules and points

| Rule | Points |
|---|---|
| Invalid QR token | 40 |
| Fake / nonexistent transaction ID | 45 |
| Amount mismatch | 35 |
| Duplicate payment (QR already used) | 35 |
| Cancelled QR | 35 |
| Expired QR | 30 |
| Transaction not verified | 30 |
| Duplicate screenshot (hash match) | 30 |
| Duplicate transaction screenshot | 25 |
| Repeated failures (3+ in one hour) | 25 |

Scores are cumulative and capped at 100. 0–29 = Low, 30–59 = Medium, 60–100 = High.

## Security model

- Row Level Security on every table; merchants can only read and manage their own rows.
- Fraud rules, risk scores, and amounts are computed and stored server-side — the frontend cannot influence them.
- Duplicate-payment prevention is atomic (conditional claim inside a single function).
- Merchants may only change an incident's workflow status; risk evidence is immutable to clients.
- Failed-attempt tracking lives in a table with no client access, so rate-limit history can't be wiped from the browser.

## Project structure

```
src/
  pages/          # Login, dashboard, QR generation, payment, history, OCR verify, fraud monitoring, simulation lab
  components/     # Layout, sidebar, stat cards, badges, live fraud alert banner
  hooks/          # Auth context and route protection
  lib/            # Supabase client, OCR pipeline, fraud engine client, currency formatter
  types/          # Shared TypeScript types
supabase/
  migrations/     # Database schema, risk engine functions, RLS policies
```
