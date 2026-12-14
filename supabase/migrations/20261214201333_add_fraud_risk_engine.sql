/*
# Fraud Risk Scoring Engine

## Overview
Adds server-side fraud risk scoring to SecureQR. Fraud detection rules and risk
scores now run inside the database, so they cannot be bypassed or faked from the
browser. Every fraud incident gets a risk score from 0-100, a risk level
(low/medium/high), a machine-readable list of triggered rules, and an
investigation status the merchant can change (Reviewed / Resolved / False Positive).

## 1. Modified Tables

### `fraud_logs` (new columns)
- `risk_score` (integer, 0-100, default 0) — cumulative risk points from triggered rules.
- `risk_level` (text, default 'low') — 'low' (0-29), 'medium' (30-59), 'high' (60-100).
- `triggered_rules` (jsonb, default '[]') — array of {code, points, detail} rule objects.
- `action_taken` (text, default 'logged') — what the system did: 'logged', 'blocked', or 'manual_review'.
- `status` (text, default 'open') — merchant workflow state: 'open', 'reviewed', 'resolved', 'false_positive'.
- `is_simulation` (boolean, default false) — marks Simulation Lab records so they stay separate from genuine incidents.
- `expected_amount` / `submitted_amount` (numeric(12,2), nullable) — screenshot mismatch evidence.
- `screenshot_hash` (text, nullable) — perceptual hash of the submitted screenshot for duplicate detection.
- `source` (text, default 'payment') — where the incident came from: 'payment', 'screenshot', or 'simulation'.

### `screenshot_verifications` (new column)
- `screenshot_hash` (text, nullable) — perceptual hash for duplicate-screenshot detection.

## 2. New Functions (SECURITY DEFINER, search_path locked)

### `calculate_fraud_risk(rules jsonb)` — returns integer
Sums rule points, capped at 100.

### `evaluate_qr_payment_risk(p_token, p_source, p_screenshot_hash, p_customer_name)` — returns jsonb
Single source of truth for QR payment validation. Validates server-side:
invalid token, duplicate payment (QR already used), cancelled QR, expired QR,
duplicate screenshot (same perceptual hash), repeated failed attempts (3+ on the
same identifier in the last hour). Returns triggered rules, risk score/level, and
the QR details when allowed. Used by the customer payment flow so validation and
duplicate-payment prevention happen server-side.

### `evaluate_screenshot_verification(p_transaction_id, p_submitted_amount, p_merchant_name, p_screenshot_hash, p_source)` — returns jsonb
Server-side screenshot verification. Compares the extracted amount against the
stored amount, checks transaction status, duplicate transaction screenshots,
duplicate screenshot hashes, and repeated failures. Returns expected/extracted
amounts, triggered rules, risk score/level, verified flag, and action
('verified' | 'blocked' | 'manual_review'). OCR extraction failure alone is never
classified as fraud — the client marks it manual_review.

## 3. New Tables

### `failed_verification_attempts`
Abuse tracking for repeated failed attempts. Written only inside the SECURITY
DEFINER evaluate functions; no direct client grants.
- `id` (uuid, PK), `identifier` (text) — token or transaction id,
- `attempt_kind` (text) — 'payment' | 'screenshot',
- `user_id` (uuid, nullable), `created_at` (timestamptz).

## 4. Security (RLS + Grants)
- RLS enabled on `failed_verification_attempts`; no policies, so only the
  SECURITY DEFINER functions (and service_role) can touch it.
- Existing owner-scoped policies on fraud_logs / screenshot_verifications preserved.
- EXECUTE on the two evaluate functions granted to anon + authenticated (the
  customer payment flow is public; the merchant dashboard is authenticated).
- service_role granted read/write on the tables future edge functions touch.

## 5. Notes
1. All new columns added with IF NOT EXISTS; functions use CREATE OR REPLACE — safe to re-run.
2. Risk thresholds: 0-29 low, 30-59 medium, 60-100 high.
3. Rule point values live only inside the evaluate functions so scoring is consistent.
*/

-- =========================================================
-- 1. fraud_logs: risk scoring + investigation columns
-- =========================================================
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS risk_score integer NOT NULL DEFAULT 0;
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS risk_level text NOT NULL DEFAULT 'low';
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS triggered_rules jsonb NOT NULL DEFAULT '[]';
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS action_taken text NOT NULL DEFAULT 'logged';
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'open';
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS is_simulation boolean NOT NULL DEFAULT false;
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS expected_amount numeric(12,2);
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS submitted_amount numeric(12,2);
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS screenshot_hash text;
ALTER TABLE fraud_logs ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'payment';

CREATE INDEX IF NOT EXISTS fraud_logs_risk_level_idx ON fraud_logs(risk_level);
CREATE INDEX IF NOT EXISTS fraud_logs_status_idx ON fraud_logs(status);
CREATE INDEX IF NOT EXISTS fraud_logs_created_at_idx ON fraud_logs(created_at);

-- =========================================================
-- 2. screenshot_verifications: perceptual hash column
-- =========================================================
ALTER TABLE screenshot_verifications ADD COLUMN IF NOT EXISTS screenshot_hash text;
CREATE INDEX IF NOT EXISTS screenshot_verifications_hash_idx ON screenshot_verifications(screenshot_hash);

-- =========================================================
-- 3. failed_verification_attempts (repeated-failure tracking)
-- =========================================================
CREATE TABLE IF NOT EXISTS failed_verification_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier text NOT NULL,
  attempt_kind text NOT NULL,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE failed_verification_attempts ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS failed_attempts_identifier_idx ON failed_verification_attempts(identifier, created_at);

-- =========================================================
-- 4. Risk scoring helper
-- =========================================================
CREATE OR REPLACE FUNCTION calculate_fraud_risk(rules jsonb)
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT LEAST(100, COALESCE(SUM((r->>'points')::int), 0))
  FROM jsonb_array_elements(rules) AS r;
$$;

-- =========================================================
-- 5. QR payment evaluation
-- =========================================================
CREATE OR REPLACE FUNCTION evaluate_qr_payment_risk(
  p_token text,
  p_source text DEFAULT 'payment',
  p_screenshot_hash text DEFAULT NULL,
  p_customer_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  qr_record qr_codes%ROWTYPE;
  v_rules jsonb := '[]'::jsonb;
  v_action text := 'allow';
  v_qr jsonb := NULL;
  v_recent_failures int := 0;
  v_hash_dupes int := 0;
  v_found boolean := false;
BEGIN
  SELECT * INTO qr_record FROM qr_codes WHERE token = p_token;
  v_found := FOUND;

  IF NOT v_found THEN
    v_rules := v_rules || jsonb_build_array(
      jsonb_build_object('code', 'invalid_token', 'points', 40, 'detail', 'QR token does not exist')
    );
    v_action := 'block';
  ELSE
    IF qr_record.used THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'duplicate_payment', 'points', 35, 'detail', 'QR code was already paid')
      );
      v_action := 'block';
    END IF;

    IF qr_record.cancelled THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'cancelled_qr', 'points', 35, 'detail', 'QR code was cancelled by merchant')
      );
      v_action := 'block';
    END IF;

    IF qr_record.expires_at < now() THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'expired_qr', 'points', 30, 'detail', 'QR code expired at ' || qr_record.expires_at::text)
      );
      v_action := 'block';
    END IF;

    IF v_action = 'allow' THEN
      v_qr := jsonb_build_object(
        'id', qr_record.id,
        'order_id', qr_record.order_id,
        'merchant_name', qr_record.merchant_name,
        'amount', qr_record.amount,
        'user_id', qr_record.user_id
      );
    END IF;
  END IF;

  -- Repeated failed attempts on this identifier in the last hour
  SELECT count(*) INTO v_recent_failures
  FROM failed_verification_attempts
  WHERE identifier = p_token AND created_at > now() - interval '1 hour';
  IF v_recent_failures >= 3 THEN
    v_rules := v_rules || jsonb_build_array(
      jsonb_build_object('code', 'repeated_failures', 'points', 25,
        'detail', v_recent_failures || ' failed attempts on this token in the last hour')
    );
    IF v_action = 'allow' THEN v_action := 'review'; END IF;
  END IF;

  -- Duplicate screenshot (same perceptual hash seen before)
  IF p_screenshot_hash IS NOT NULL THEN
    SELECT count(*) INTO v_hash_dupes
    FROM screenshot_verifications
    WHERE screenshot_hash = p_screenshot_hash;
    IF v_hash_dupes > 0 THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'duplicate_screenshot', 'points', 30,
          'detail', 'This exact screenshot was already submitted')
      );
      IF v_action = 'allow' THEN v_action := 'review'; END IF;
    END IF;
  END IF;

  -- Track failed attempt for rate limiting (only when a rule triggered)
  IF jsonb_array_length(v_rules) > 0 THEN
    INSERT INTO failed_verification_attempts(identifier, attempt_kind, user_id)
    VALUES (p_token, 'payment', CASE WHEN v_found THEN qr_record.user_id ELSE NULL END);
  END IF;

  RETURN jsonb_build_object(
    'allowed', v_action = 'allow',
    'action', CASE WHEN v_action = 'allow' THEN 'allow' WHEN v_action = 'review' THEN 'manual_review' ELSE 'block' END,
    'rules', v_rules,
    'risk_score', calculate_fraud_risk(v_rules),
    'risk_level', CASE
      WHEN calculate_fraud_risk(v_rules) >= 60 THEN 'high'
      WHEN calculate_fraud_risk(v_rules) >= 30 THEN 'medium'
      ELSE 'low' END,
    'qr', v_qr
  );
END;
$$;

-- =========================================================
-- 6. Screenshot verification evaluation
-- =========================================================
CREATE OR REPLACE FUNCTION evaluate_screenshot_verification(
  p_transaction_id text,
  p_submitted_amount numeric,
  p_merchant_name text DEFAULT NULL,
  p_screenshot_hash text DEFAULT NULL,
  p_source text DEFAULT 'screenshot'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  tx_record transactions%ROWTYPE;
  v_rules jsonb := '[]'::jsonb;
  v_action text := 'verified';
  v_recent_failures int := 0;
  v_hash_dupes int := 0;
  v_tx_dupes int := 0;
  v_amount_ok boolean := false;
  v_found boolean := false;
BEGIN
  SELECT * INTO tx_record FROM transactions WHERE transaction_id = p_transaction_id;
  v_found := FOUND;

  IF NOT v_found THEN
    v_rules := v_rules || jsonb_build_array(
      jsonb_build_object('code', 'fake_transaction_id', 'points', 45,
        'detail', 'Transaction ID does not exist in records')
    );
    v_action := 'block';
  ELSE
    v_amount_ok := abs(tx_record.amount - p_submitted_amount) < 0.01;

    IF NOT v_amount_ok THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'amount_mismatch', 'points', 35,
          'detail', 'Screenshot shows ' || p_submitted_amount::text || ' but records show ' || tx_record.amount::text)
      );
    END IF;

    IF tx_record.status <> 'verified' THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'transaction_not_verified', 'points', 30,
          'detail', 'Transaction status is "' || tx_record.status || '", not verified')
      );
    END IF;

    IF NOT v_amount_ok OR tx_record.status <> 'verified' THEN
      v_action := 'block';
    END IF;
  END IF;

  -- Duplicate transaction screenshot submissions
  IF p_transaction_id IS NOT NULL THEN
    SELECT count(*) INTO v_tx_dupes
    FROM screenshot_verifications
    WHERE transaction_id = p_transaction_id;
    IF v_tx_dupes > 0 THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'duplicate_transaction_screenshot', 'points', 25,
          'detail', 'A screenshot for this transaction was already submitted')
      );
      IF v_action = 'verified' THEN v_action := 'review'; END IF;
    END IF;

    -- Repeated failed attempts on this transaction id
    SELECT count(*) INTO v_recent_failures
    FROM failed_verification_attempts
    WHERE identifier = p_transaction_id AND created_at > now() - interval '1 hour';
    IF v_recent_failures >= 3 THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'repeated_failures', 'points', 25,
          'detail', v_recent_failures || ' failed verification attempts in the last hour')
      );
      IF v_action = 'verified' THEN v_action := 'review'; END IF;
    END IF;
  END IF;

  -- Duplicate screenshot hash
  IF p_screenshot_hash IS NOT NULL THEN
    SELECT count(*) INTO v_hash_dupes
    FROM screenshot_verifications
    WHERE screenshot_hash = p_screenshot_hash;
    IF v_hash_dupes > 0 THEN
      v_rules := v_rules || jsonb_build_array(
        jsonb_build_object('code', 'duplicate_screenshot', 'points', 30,
          'detail', 'This exact screenshot was already submitted')
      );
      IF v_action = 'verified' THEN v_action := 'review'; END IF;
    END IF;
  END IF;

  -- Track failed attempt for rate limiting
  IF jsonb_array_length(v_rules) > 0 THEN
    INSERT INTO failed_verification_attempts(identifier, attempt_kind, user_id)
    VALUES (p_transaction_id, 'screenshot', CASE WHEN v_found THEN tx_record.user_id ELSE NULL END);
  END IF;

  RETURN jsonb_build_object(
    'found', v_found,
    'verified', v_action = 'verified',
    'action', v_action,
    'expected_amount', CASE WHEN v_found THEN tx_record.amount ELSE NULL END,
    'extracted_amount', p_submitted_amount,
    'transaction_status', CASE WHEN v_found THEN tx_record.status ELSE NULL END,
    'customer_name', CASE WHEN v_found THEN tx_record.customer_name ELSE NULL END,
    'owner_user_id', CASE WHEN v_found THEN tx_record.user_id ELSE NULL END,
    'rules', v_rules,
    'risk_score', calculate_fraud_risk(v_rules),
    'risk_level', CASE
      WHEN calculate_fraud_risk(v_rules) >= 60 THEN 'high'
      WHEN calculate_fraud_risk(v_rules) >= 30 THEN 'medium'
      ELSE 'low' END
  );
END;
$$;

-- =========================================================
-- 7. Grants
-- =========================================================
GRANT EXECUTE ON FUNCTION evaluate_qr_payment_risk(text, text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION evaluate_screenshot_verification(text, numeric, text, text, text) TO anon, authenticated;

GRANT SELECT, INSERT ON failed_verification_attempts TO service_role;
GRANT SELECT ON transactions, qr_codes, screenshot_verifications TO service_role;
GRANT SELECT ON fraud_logs TO service_role;
