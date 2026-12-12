import pool from "../db";
import { Payment, BillingStatus } from "../types";
import { centsToNumber, fromCents, toCents, toCentsOrThrow } from "../money";
import { BusinessError, NotFoundError, ValidationError } from "../errors";

/** Parse a DATE value (YYYY-MM-DD string or Date) to a local calendar date at midnight. Returns null for invalid input. */
function parseDateOnly(value: unknown): Date | null {
  if (typeof value === "string") {
    const [year, month, day] = value.split("T")[0].split("-").map(Number);
    if (!year || !month || !day) return null;
    return new Date(year, month - 1, day);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate());
  }
  return null;
}

/** Compute the statement status after a payment, in integer cents. */
export function statementStatusAfterPayment(params: {
  transactionCents: number;
  newPaidCents: number;
  dueDate: unknown;
  today?: Date;
}): BillingStatus {
  const { transactionCents, newPaidCents } = params;
  if (newPaidCents >= transactionCents) return "PAID";
  const due = parseDateOnly(params.dueDate);
  const now = params.today ?? new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (due && today > due) return "OVERDUE";
  if (newPaidCents > 0) return "PARTIAL";
  return "DUE";
}

export async function createPayment(data: {
    statementId: number;
    amountPaid: number;
    paymentDate: string;
}): Promise<Payment> {
    const amountCents = toCents(data.amountPaid);
    if (amountCents === null || amountCents <= 0) {
        throw new ValidationError("Payment amount must be greater than 0.");
    }

    const client = await pool.connect();

    try {
        await client.query("BEGIN");

        const statementResult = await client.query(
            `
            SELECT
                Statement_ID,
                Card_ID,
                Transaction_Amount,
                Amount_Paid,
                Credit_Balance,
                Total_Paid,
                Due_Date,
                Status,
                Billing_End_Date
            FROM BILLING_STATEMENT
            WHERE Statement_ID = $1
            FOR UPDATE
            `,
            [data.statementId]
        );

        if (statementResult.rowCount === 0) {
            throw new NotFoundError("Billing statement not found.");
        }

        const statement = statementResult.rows[0];

        const transactionCents = toCentsOrThrow(statement.transaction_amount);
        const currentPaidCents = toCentsOrThrow(statement.amount_paid);
        const outstandingCents = transactionCents - currentPaidCents;

        if (amountCents > outstandingCents) {
            throw new BusinessError(
                "Payment amount exceeds the outstanding amount."
            );
        }

        const paymentResult = await client.query(
            `
            INSERT INTO PAYMENT
            (
                Statement_ID,
                Amount_Paid,
                Payment_Date,
                Payment_Status
            )
            VALUES
            ($1, $2, $3, 'SUCCESS')
            RETURNING
                Payment_ID,
                Statement_ID,
                Amount_Paid,
                Payment_Date,
                Payment_Status
            `,
            [
                data.statementId,
                fromCents(amountCents),
                data.paymentDate,
            ]
        );

        const newTotalPaidCents = toCentsOrThrow(statement.total_paid ?? 0) + amountCents;
        // Applied amount is capped at the net amount; any excess paid
        // money is credit (see Credit_Balance in schema/billing.ts).
        const newAppliedCents = Math.min(newTotalPaidCents, transactionCents);
        const newCreditCents = newTotalPaidCents - newAppliedCents;
        const newStatus = statementStatusAfterPayment({
            transactionCents,
            newPaidCents: newTotalPaidCents,
            dueDate: statement.due_date,
        });

        await client.query(
            `
            UPDATE BILLING_STATEMENT
            SET
                Amount_Paid = $1,
                Credit_Balance = $2,
                Total_Paid = $3,
                Status = $4
            WHERE Statement_ID = $5
            `,
            [
                fromCents(newAppliedCents),
                fromCents(newCreditCents),
                fromCents(newTotalPaidCents),
                newStatus,
                data.statementId,
            ]
        );

        await client.query("COMMIT");

        const row = paymentResult.rows[0];

        return {
            id: String(row.payment_id),
            statementId: String(row.statement_id),
            amountPaid: centsToNumber(toCentsOrThrow(row.amount_paid)),
            paymentDate: row.payment_date,
            paymentStatus: row.payment_status,
        };
    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

export async function getPaymentsByCard(
    cardId: number
): Promise<Payment[]> {
    const result = await pool.query(
        `
        SELECT
            p.Payment_ID,
            p.Statement_ID,
            p.Amount_Paid,
            p.Payment_Date,
            p.Payment_Status
        FROM PAYMENT p
        JOIN BILLING_STATEMENT bs
            ON p.Statement_ID = bs.Statement_ID
        WHERE bs.Card_ID = $1
        ORDER BY p.Payment_Date DESC, p.Payment_ID DESC
        `,
        [cardId]
    );

    return result.rows.map((row) => ({
        id: String(row.payment_id),
        statementId: String(row.statement_id),
        amountPaid: centsToNumber(toCentsOrThrow(row.amount_paid)),
        paymentDate: row.payment_date,
        paymentStatus: row.payment_status,
    }));
}
