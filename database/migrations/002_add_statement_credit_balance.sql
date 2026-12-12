-- Migration 002: late-refund credit balance on BILLING_STATEMENT.
-- Safe to run on an existing database created from an older schema.sql.
--
-- Policy: PAYMENT rows are real receipts and are never modified or
-- deleted by a refund. Amount_Paid counts only payments applied to
-- this statement and must stay <= Transaction_Amount (existing
-- constraint). Any paid money above the current net amount becomes
-- Credit_Balance (a credit for future periods), so a late refund can
-- never violate the constraint, never loses payment history, and
-- never makes the cron job fail for one statement.
-- Total_Paid is the true sum of SUCCESS payments for the statement.
-- Invariant: Amount_Paid + Credit_Balance = Total_Paid, and
-- Credit_Balance = GREATEST(Total_Paid - Transaction_Amount, 0).

ALTER TABLE BILLING_STATEMENT
ADD COLUMN IF NOT EXISTS Credit_Balance DECIMAL(12,2) NOT NULL DEFAULT 0;

ALTER TABLE BILLING_STATEMENT
ADD COLUMN IF NOT EXISTS Total_Paid DECIMAL(12,2) NOT NULL DEFAULT 0;

-- Backfill from real payment history before adding the checks.
UPDATE BILLING_STATEMENT bs
SET Total_Paid = COALESCE((
        SELECT SUM(p.Amount_Paid)
        FROM PAYMENT p
        WHERE p.Statement_ID = bs.Statement_ID
          AND p.Payment_Status = 'SUCCESS'
    ), 0)
WHERE bs.Total_Paid = 0;

-- Amount_Paid is the payments applied to this statement (capped at
-- the net amount); the remainder is credit. For legacy rows without
-- payment history this keeps Amount_Paid and creates no credit.
UPDATE BILLING_STATEMENT
SET Amount_Paid = LEAST(Amount_Paid, Transaction_Amount),
    Credit_Balance = GREATEST(Total_Paid - LEAST(Amount_Paid, Transaction_Amount), 0)
WHERE Amount_Paid > Transaction_Amount;

ALTER TABLE BILLING_STATEMENT
DROP CONSTRAINT IF EXISTS billing_statement_credit_balance_check;

ALTER TABLE BILLING_STATEMENT
ADD CONSTRAINT billing_statement_credit_balance_check
CHECK (Credit_Balance >= 0);

ALTER TABLE BILLING_STATEMENT
DROP CONSTRAINT IF EXISTS billing_statement_total_paid_check;

ALTER TABLE BILLING_STATEMENT
ADD CONSTRAINT billing_statement_total_paid_check
CHECK (Total_Paid >= 0);

ALTER TABLE BILLING_STATEMENT
DROP CONSTRAINT IF EXISTS billing_statement_paid_credit_total_check;

ALTER TABLE BILLING_STATEMENT
ADD CONSTRAINT billing_statement_paid_credit_total_check
CHECK (Amount_Paid + Credit_Balance = Total_Paid);

ALTER TABLE BILLING_STATEMENT
DROP CONSTRAINT IF EXISTS billing_statement_credit_excess_check;

ALTER TABLE BILLING_STATEMENT
ADD CONSTRAINT billing_statement_credit_excess_check
CHECK (
    Credit_Balance = GREATEST(Total_Paid - Transaction_Amount, 0)
);
