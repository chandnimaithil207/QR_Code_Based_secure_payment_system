# Project memory

## Product intent & audience

- **QRPay Shield**: QR-code payment app with OCR screenshot verification and fraud monitoring.
- Primary audience: Indian merchants (₹ currency, Indian number formatting) via a dashboard; customers use a public payment page.

## Brand personality & voice

- Trust/security-oriented tone implied by product name ("Shield") and fraud-monitoring features.

## Visual design & UX direction

- Merchant dashboard is the primary authenticated surface; customer payment page is public (no auth).
- Core UI surfaces: transaction history, fraud dashboard with an investigation panel, real-time alert banner (fires when a test incident is logged), Simulation Lab page for running test fraud scenarios.

## Decisions, constraints & rationale

- Framework: Vite + React.
- Fraud system architecture: server-side risk scoring engine with point-based rules and Low/Medium/High thresholds; atomic payment protection to prevent double-processing; OCR verification includes duplicate-screenshot detection.
- Database secured via RLS; auth credentials live in secure storage, never in code or memory.
- README.md documents overview, features, payment/verification flow, risk rules table, security model, getting started, and project structure.

## Open questions & assumptions

- Login previously failed with "Failed to fetch" — suspected database connectivity; fix status unconfirmed.
- Fraud pages and Simulation Lab are wired to real DB logic and the production build passes, but live browser testing hasn't been done; user was asked to run the 8 Simulation Lab scenarios with their own data.