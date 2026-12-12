-- Migration 001: allow REJECTED as a card status (manager rejection workflow).
-- Safe to run on an existing database created from an older schema.sql.

ALTER TABLE CREDIT_CARD
DROP CONSTRAINT IF EXISTS credit_card_status_check;

UPDATE CREDIT_CARD
SET Status = 'PENDING_APPROVAL'
WHERE Status NOT IN (
    'PENDING_APPROVAL',
    'ACTIVE',
    'BLOCKED',
    'CLOSED',
    'REJECTED'
);

ALTER TABLE CREDIT_CARD
ADD CONSTRAINT credit_card_status_check
CHECK (
    Status IN (
        'PENDING_APPROVAL',
        'ACTIVE',
        'BLOCKED',
        'CLOSED',
        'REJECTED'
    )
);
