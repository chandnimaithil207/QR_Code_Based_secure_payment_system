# SecureQR 

A QR-based payment verification platform for merchants. Merchants generate dynamic QR codes for orders, customers pay through a public payment page, and payments are verified against a central database. Payment screenshots can be verified with on-device OCR, and every mismatch is logged to a fraud monitoring dashboard.

## Features

- **Merchant dashboard** — live stats (total orders, transactions, verified payments, fraud alerts) with charts.
- **QR code generation** — create per-order QR codes with a secure token, merchant name, amount, and an expiry time. Each QR code can be cancelled if needed.
- **Customer payment page** — a public, no-login page where customers complete payment for a QR-coded order.
- **My QR codes** — browse, reuse, and cancel previously generated codes.
- **Transaction history** — searchable record of all transactions with statuses (verified / pending / fraud).
- **Screenshot verification (OCR)** — upload a payment screenshot; text is read locally in the browser with Tesseract.js, transaction ID and amount are extracted, and they are checked against server records.
- **Fraud monitoring** — failed verifications (unknown transaction IDs, amount mismatches, non-verified statuses) are logged with details and surfaced in a fraud alert dashboard.

## Tech stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS 4, React Router
- **Charts & UI:** Recharts, lucide-react, qrcode.react
- **OCR:** Tesseract.js (runs entirely in the browser)
- **Backend:** Supabase (PostgreSQL database + email/password authentication)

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

The Supabase connection is pre-configured through environment variables (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`). Database schema lives in `supabase/migrations/`.

## How it works

1. The merchant generates a QR code for an order (amount, expiry, unique token).
2. The customer scans or opens the payment page and pays.
3. The payment creates a transaction that starts as **pending** and becomes **verified** once confirmed.
4. To validate a payment, the merchant uploads the customer's payment screenshot. OCR extracts the transaction ID and amount, which are matched against the database record.
5. Any mismatch — wrong amount, unknown transaction, unverified status — is written to the fraud log and appears on the fraud monitoring page.

## Project structure

```
src/
  pages/          # Login, dashboard, QR generation, payment, history, OCR verify, fraud
  components/     # Layout, sidebar, stat cards, badges, preset manager
  hooks/          # Auth context and route protection
  lib/            # Supabase client, OCR pipeline
  types/          # Shared TypeScript types
supabase/
  migrations/     # Database schema
```

## Author
Chandni Maithil