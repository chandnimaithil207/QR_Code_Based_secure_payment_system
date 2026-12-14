/*
# Column-level grants for fraud flows

## Overview
Grants the browser client the exact column privileges the new fraud flows use.
Without these, inserts into fraud_logs (which now carry risk_score, triggered_rules,
etc.) and screenshot_verifications (which now carries screenshot_hash) would fail
with permission denied even though RLS allows the row.

## 1. Grants
- `fraud_logs`: INSERT on all incident columns to anon + authenticated
  (customer payment rejections and screenshot verification both log incidents).
- `fraud_logs`: UPDATE restricted to the `status` column only, authenticated only —
  merchants can change the workflow status (Reviewed / Resolved / False Positive)
  but can never alter risk scores, rules, evidence, or amounts.
- `screenshot_verifications`: INSERT on its columns to anon + authenticated.

## 2. Security
- RLS policies remain unchanged and owner-scoped; these grants only permit the
  specific column writes the app already performs.
*/

GRANT INSERT (transaction_id, fraud_type, description, risk_score, risk_level, triggered_rules, action_taken, is_simulation, source, screenshot_hash, expected_amount, submitted_amount, user_id) ON fraud_logs TO anon, authenticated;
GRANT UPDATE (status) ON fraud_logs TO authenticated;
GRANT INSERT (transaction_id, submitted_amount, matched, customer_name, screenshot_hash) ON screenshot_verifications TO anon, authenticated;
