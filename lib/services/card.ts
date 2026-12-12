import pool from "../db";
import { CreditCard, CardStatus } from "../types";
import { createAuditLog } from "./audit";
import { centsToNumber, fromCents, toCents, toCentsOrThrow } from "../money";
import { BusinessError, ValidationError } from "../errors";

/*
  Allowed card status transitions:

  PENDING_APPROVAL -> ACTIVE    (manager approves)
  PENDING_APPROVAL -> REJECTED (manager rejects; requires a reason)
  ACTIVE           -> BLOCKED   (manager blocks)
  BLOCKED          -> ACTIVE    (manager unblocks)
  BLOCKED          -> CLOSED    (manager closes)
  REJECTED         -> (terminal, no outgoing transitions)
  CLOSED           -> (terminal, no outgoing transitions)
*/
const ALLOWED_TRANSITIONS: Record<CardStatus, CardStatus[]> = {
    PENDING_APPROVAL: ["ACTIVE", "REJECTED"],
    ACTIVE: ["BLOCKED"],
    BLOCKED: ["ACTIVE", "CLOSED"],
    REJECTED: [],
    CLOSED: [],
};

export function isValidCardTransition(
    current: CardStatus,
    next: CardStatus
): boolean {
    return (ALLOWED_TRANSITIONS[current] ?? []).includes(next);
}

function mapCard(row: Record<string, unknown>): CreditCard {
    return {
        id: String(row.card_id),
        customerId: String(row.customer_id),
        customerName: row.customer_name ? String(row.customer_name) : undefined,
        creditLimit: centsToNumber(toCentsOrThrow(row.credit_limit)),
        issueDate: String(row.issue_date),
        expiryDate: String(row.expiry_date),
        status: row.status as CardStatus,
    };
}

export async function createCard(data: {
    customerId: string;
    creditLimit: number;
    issueDate: string;
    expiryDate: string;
}): Promise<CreditCard> {
    const limitCents = toCents(data.creditLimit);
    if (limitCents === null || limitCents <= 0) {
        throw new ValidationError("Credit limit must be greater than 0.");
    }

    const result = await pool.query(
        `
    INSERT INTO CREDIT_CARD
      (
        Customer_ID,
        Credit_Limit,
        Issue_Date,
        Expiry_Date,
        Status
      )
    VALUES
      ($1, $2, $3, $4, 'PENDING_APPROVAL')
    RETURNING
      Card_ID,
      Customer_ID,
      Credit_Limit,
      Issue_Date,
      Expiry_Date,
      Status
    `,
        [
            data.customerId,
            fromCents(limitCents),
            data.issueDate,
            data.expiryDate,
        ]
    );

    return mapCard(result.rows[0]);
}

export async function getCardsByCustomer(
    customerId: string
): Promise<CreditCard[]> {
    const result = await pool.query(
        `
    SELECT
      cc.Card_ID,
      cc.Customer_ID,
      c.Name AS Customer_Name,
      cc.Credit_Limit,
      cc.Issue_Date,
      cc.Expiry_Date,
      cc.Status
    FROM CREDIT_CARD cc
    JOIN CUSTOMER c
      ON cc.Customer_ID = c.Customer_ID
    WHERE cc.Customer_ID = $1
    ORDER BY cc.Card_ID
    `,
        [customerId]
    );

    return result.rows.map(mapCard);
}

export async function getCardById(
    cardId: number
): Promise<CreditCard | null> {
    const result = await pool.query(
        `
    SELECT
      cc.Card_ID,
      cc.Customer_ID,
      c.Name AS Customer_Name,
      cc.Credit_Limit,
      cc.Issue_Date,
      cc.Expiry_Date,
      cc.Status
    FROM CREDIT_CARD cc
    JOIN CUSTOMER c
      ON cc.Customer_ID = c.Customer_ID
    WHERE cc.Card_ID = $1
    `,
        [cardId]
    );

    if (result.rows.length === 0) {
        return null;
    }

    return mapCard(result.rows[0]);
}

export async function updateCardStatus(
    cardId: number,
    newStatus: CardStatus,
    staffId: string,
    reason?: string
): Promise<CreditCard | null> {
    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const currentResult = await client.query(
            `
      SELECT Status
      FROM CREDIT_CARD
      WHERE Card_ID = $1
      FOR UPDATE
      `,
            [cardId]
        );

        if (currentResult.rows.length === 0) {
            await client.query("ROLLBACK");
            return null;
        }

        const currentStatus = currentResult.rows[0].status as CardStatus;

        if (!isValidCardTransition(currentStatus, newStatus)) {
            throw new BusinessError(
                `Invalid card status transition: ${currentStatus} to ${newStatus}.`
            );
        }

        if (
            newStatus === "REJECTED" &&
            (!reason || !reason.trim())
        ) {
            throw new ValidationError(
                "A reason is required to reject a card application."
            );
        }

        const result = await client.query(
            `
      UPDATE CREDIT_CARD
      SET Status = $1
      WHERE Card_ID = $2
      RETURNING
        Card_ID,
        Customer_ID,
        Credit_Limit,
        Issue_Date,
        Expiry_Date,
        Status
      `,
            [newStatus, cardId]
        );

        await createAuditLog(
            client,
            staffId,
            cardId,
            newStatus,
            reason
        );

        await client.query("COMMIT");

        return mapCard(result.rows[0]);
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getPendingApprovalCards(): Promise<CreditCard[]> {
    const result = await pool.query(
        `
    SELECT
      cc.Card_ID,
      cc.Customer_ID,
      c.Name AS Customer_Name,
      cc.Credit_Limit,
      cc.Issue_Date,
      cc.Expiry_Date,
      cc.Status
    FROM CREDIT_CARD cc
    JOIN CUSTOMER c
      ON cc.Customer_ID = c.Customer_ID
    WHERE cc.Status = 'PENDING_APPROVAL'
    ORDER BY cc.Card_ID
    `
    );

    return result.rows.map(mapCard);
}
