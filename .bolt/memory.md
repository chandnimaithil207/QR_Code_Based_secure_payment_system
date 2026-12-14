# Project memory

## Product intent & audience

- **QRPay Shield**: QR-code payment app with OCR screenshot verification and fraud monitoring.
- Two main user groups: merchants (dashboard-facing) and customers (public payment page).

## Brand personality & voice

- Trust/security-oriented tone implied by product name ("Shield") and fraud-monitoring features.

## Visual design & UX direction

- Merchant dashboard as the primary authenticated surface.
- Public customer-facing payment page (accessible without auth).
- Transaction history and fraud alerts are core UI surfaces.

## Decisions, constraints & rationale

- Framework: Vite + React.
- Auth requires database connectivity; credentials live in secure storage, not in code (never store actual values in memory).
- README.md documents features, verification flow, stack, and run instructions.

## Open questions & assumptions

- Login fails with "Failed to fetch" — likely the app cannot reach the database. Connectivity fix is pending; awaiting user go-ahead to investigate.