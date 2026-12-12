import pool from "../db";
import { BillingStatement, BillingStatus } from "../types";
import { centsToNumber, fromCents, toCentsOrThrow } from "../money";
import { statementStatusAfterPayment } from "./payment";

/*
  Get all billing statements for a card
*/
export async function getBillingStatementsByCard(
  cardId: number
): Promise<BillingStatement[]> {
  const result = await pool.query(
    `
      SELECT
        Statement_ID,
        Card_ID,
        Billing_Start_Date,
        Billing_End_Date,
        Transaction_Amount,
        Amount_Paid,
        Credit_Balance,
        Total_Paid,
        Due_Date,
        Status
      FROM BILLING_STATEMENT
      WHERE Card_ID = $1
      ORDER BY Billing_End_Date DESC, Statement_ID DESC
    `,
    [cardId]
  );

  return result.rows.map(mapStatement);
}

/*
  Get one billing statement
*/
export async function getBillingStatementById(
  statementId: number
): Promise<BillingStatement | null> {
  const result = await pool.query(
    `
      SELECT
        Statement_ID,
        Card_ID,
        Billing_Start_Date,
        Billing_End_Date,
        Transaction_Amount,
        Amount_Paid,
        Credit_Balance,
        Total_Paid,
        Due_Date,
        Status
      FROM BILLING_STATEMENT
      WHERE Statement_ID = $1
    `,
    [statementId]
  );

  if (result.rows.length === 0) {
    return null;
  }

  return mapStatement(result.rows[0]);
}

function mapStatement(row: Record<string, unknown>): BillingStatement {
  return {
    id: String(row.statement_id),
    cardId: String(row.card_id),
    billingStartDate: row.billing_start_date as string,
    billingEndDate: row.billing_end_date as string,
    transactionAmount: centsToNumber(toCentsOrThrow(row.transaction_amount)),
    amountPaid: centsToNumber(toCentsOrThrow(row.amount_paid)),
    creditBalance: centsToNumber(toCentsOrThrow(row.credit_balance ?? 0)),
    totalPaid: centsToNumber(toCentsOrThrow(row.total_paid ?? 0)),
    dueDate: row.due_date as string,
    status: row.status as BillingStatus,
  };
}

/*
  Convert a PostgreSQL DATE string (YYYY-MM-DD)
  into a local calendar date without timezone shifting.
*/
function parseDateOnly(value: string | Date): Date {
  if (typeof value === "string") {
    const [year, month, day] = value.split("T")[0].split("-").map(Number);

    return new Date(year, month - 1, day);
  }

  return new Date(
    value.getFullYear(),
    value.getMonth(),
    value.getDate()
  );
}

/*
  Format a local calendar date as YYYY-MM-DD.

  Do NOT use toISOString() here because it converts
  the date to UTC and can shift it by one day.
*/
function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

/*
  Recompute one existing statement from the ledger and keep
  Status consistent. Called inside the generation transaction.

  Finalization strategy:
  - A statement covers exactly its 7-day period.
  - The amount is always the net ledger sum inside that period.
  - PAYMENT rows are real receipts and are never modified or deleted
    by a refund. Total_Paid is their true sum (kept in sync by the
    payment services). Amount_Paid only counts payments applied to
    this statement and is capped at the net amount, so the schema
    constraint Amount_Paid <= Transaction_Amount always holds.
  - Any paid money above the net amount (late refund below what was
    already paid) is stored as Credit_Balance: a credit for future
    periods. Status is PAID because paidCents >= net amount.
  - If nothing changed, the row is left untouched and false returns.
  - Status derives from amount/due date via the same rule used
    when a payment is recorded.
*/
async function refreshStatementAmount(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> },
  statement: {
    statement_id: unknown;
    transaction_amount: unknown;
    amount_paid: unknown;
    credit_balance?: unknown;
    total_paid?: unknown;
    due_date: unknown;
    card_id: unknown;
    billing_start_date: unknown;
    billing_end_date: unknown;
  }
): Promise<boolean> {
  const periodResult = await client.query(
    `
      SELECT
        COALESCE(
          SUM(
            CASE
              WHEN Transaction_Type = 'PURCHASE' THEN Amount
              WHEN Transaction_Type IN ('REFUND', 'REVERSAL') THEN -Amount
              ELSE 0
            END
          ),
          0
        ) AS net_amount
      FROM CARD_TRANSACTION
      WHERE Card_ID = $1
        AND Transaction_Date >= $2
        AND Transaction_Date <= $3
    `,
    [
      statement.card_id,
      statement.billing_start_date,
      statement.billing_end_date,
    ]
  );

  const netCents = toCentsOrThrow(periodResult.rows[0].net_amount);
  const newTransactionCents = Math.max(0, netCents);
  const currentTransactionCents = toCentsOrThrow(statement.transaction_amount);
  const currentPaidCents = toCentsOrThrow(statement.amount_paid);
  const currentCreditCents = toCentsOrThrow(statement.credit_balance ?? 0);
  const totalPaidCents = toCentsOrThrow(statement.total_paid ?? 0);

  // Applied amount is capped at the (possibly reduced) net amount.
  // The excess paid money becomes credit, never a lost payment.
  const newPaidCents = Math.min(totalPaidCents, newTransactionCents);
  const newCreditCents = totalPaidCents - newPaidCents;

  if (
    newTransactionCents === currentTransactionCents &&
    newPaidCents === currentPaidCents &&
    newCreditCents === currentCreditCents
  ) {
    return false;
  }

  const status = statementStatusAfterPayment({
    transactionCents: newTransactionCents,
    newPaidCents: totalPaidCents,
    dueDate: statement.due_date,
  });

  await client.query(
    `
      UPDATE BILLING_STATEMENT
      SET Transaction_Amount = $1, Amount_Paid = $2,
          Credit_Balance = $3, Total_Paid = $4, Status = $5
      WHERE Statement_ID = $6
    `,
    [
      fromCents(newTransactionCents),
      fromCents(newPaidCents),
      fromCents(newCreditCents),
      fromCents(totalPaidCents),
      status,
      statement.statement_id,
    ]
  );

  return true;
}

/*
  Generate weekly billing statements.

  Finalization strategy (clear and documented):
  - Billing starts from the card's Issue_Date. Each period is exactly 7 days.
  - ONLY completed periods are finalized. A period is complete when its
    end date is not after today (end < today, or end == today, which is
    the last day of the period). The next, still-running period is never
    converted into a statement, so its transactions are picked up in
    full when that period completes.
  - Existing statements are refreshed from the ledger (see
    refreshStatementAmount) so late refunds/transactions inside an
    already-billed period stay consistent instead of drifting.
  - Empty periods (net amount <= 0) are skipped.
  - Due date = billing period end + 15 days.
  - Unpaid/partially paid statements past their due date become OVERDUE.
  - This function is called by the scheduled cron job only.
    GET /api/billing is read-only.
*/
export async function generateWeeklyBillingStatements(): Promise<{
  generated: number;
  skipped: number;
  refreshed: number;
}> {
  const client = await pool.connect();

  let generated = 0;
  let skipped = 0;
  let refreshed = 0;

  try {
    await client.query("BEGIN");

    /*
      Mark unpaid or partially paid statements as OVERDUE
      once their due date has passed.

      PAID statements are not affected.
    */
    await client.query(
      `
        UPDATE BILLING_STATEMENT
        SET Status = 'OVERDUE'
        WHERE Status IN ('DUE', 'PARTIAL')
          AND Due_Date < CURRENT_DATE
      `
    );

    /*
      Fix statements already broken by the old refresh rule (Amount_Paid
      above Transaction_Amount was impossible then; after migration 002
      such rows hold the excess in Credit_Balance). Normalise any row
      whose Amount_Paid exceeds the current net total: cap Amount_Paid,
      move the excess to Credit_Balance, keep Total_Paid, set PAID.
      One bad statement must not fail or partially update the whole run
      for the other cards before it; the checks also keep this safe.
    */
    await client.query(
      `
        UPDATE BILLING_STATEMENT
        SET Amount_Paid = Transaction_Amount,
            Credit_Balance = Total_Paid - Transaction_Amount,
            Status = 'PAID'
        WHERE Total_Paid > Transaction_Amount
          AND Amount_Paid != Transaction_Amount
      `
    );

    const today = new Date();

    const todayDate = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate()
    );

    /*
      Get all active or blocked cards.
    */
    const cardsResult = await client.query(
      `
        SELECT
          Card_ID,
          Issue_Date
        FROM CREDIT_CARD
        WHERE Status IN ('ACTIVE', 'BLOCKED')
      `
    );

    for (const card of cardsResult.rows) {
      /*
        Parse PostgreSQL DATE without timezone conversion.
      */
      const issueDateOnly = parseDateOnly(card.issue_date as string);

      /*
        Ignore cards that have not been issued yet.
      */
      if (issueDateOnly > todayDate) {
        continue;
      }

      /*
        Start exactly from the card's Issue_Date.
      */
      let billingStart = new Date(issueDateOnly);

      while (true) {
        /*
          Each billing period contains 7 days:
          Start date through Start + 6 days.
        */
        const billingEnd = new Date(billingStart);

        billingEnd.setDate(billingEnd.getDate() + 6);

        /*
          Finalize completed periods only: the period is complete once
          its end date is today or earlier. Stop before the next,
          still-running period: it has no statement yet and will be
          billed in full once its end date is reached.
        */
        if (billingEnd > todayDate) {
          break;
        }

        const billingStartDate = formatDate(billingStart);
        const billingEndDate = formatDate(billingEnd);

        /*
          Check whether this exact billing statement
          already exists.
        */
        const existingStatement = await client.query(
          `
            SELECT
              Statement_ID,
              Card_ID,
              Billing_Start_Date,
              Billing_End_Date,
              Transaction_Amount,
              Amount_Paid,
              Credit_Balance,
              Total_Paid,
              Due_Date,
              Status
            FROM BILLING_STATEMENT
            WHERE Card_ID = $1
              AND Billing_Start_Date = $2
              AND Billing_End_Date = $3
            FOR UPDATE
          `,
          [
            card.card_id,
            billingStartDate,
            billingEndDate,
          ]
        );

        if (existingStatement.rows.length > 0) {
          /*
            Keep the billed amount consistent with late-arriving
            transactions and refunds inside this period.
          */
          const changed = await refreshStatementAmount(
            client,
            existingStatement.rows[0]
          );
          if (changed) {
            refreshed++;
          } else {
            skipped++;
          }
        } else {
          /*
            Calculate the net transaction amount for the full period.

            PURCHASE  -> adds
            REFUND    -> subtracts
            REVERSAL  -> subtracts
          */
          const transactionResult = await client.query(
            `
              SELECT
                COALESCE(
                  SUM(
                    CASE
                      WHEN Transaction_Type = 'PURCHASE'
                        THEN Amount

                      WHEN Transaction_Type IN ('REFUND', 'REVERSAL')
                        THEN -Amount

                      ELSE 0
                    END
                  ),
                  0
                ) AS Transaction_Amount
              FROM CARD_TRANSACTION
              WHERE Card_ID = $1
                AND Transaction_Date >= $2
                AND Transaction_Date <= $3
            `,
            [
              card.card_id,
              billingStartDate,
              billingEndDate,
            ]
          );

          const transactionCents = toCentsOrThrow(
            transactionResult.rows[0].transaction_amount
          );

          /*
            Skip empty billing periods.
          */
          if (transactionCents <= 0) {
            skipped++;
          } else {
            const status: BillingStatus = "DUE";

            /*
              Due date = billing period end + 15 days.
            */
            const dueDateObject = new Date(billingEnd);

            dueDateObject.setDate(
              dueDateObject.getDate() + 15
            );

            const dueDate = formatDate(dueDateObject);

            /*
              Create the billing statement.
            */
            await client.query(
              `
                INSERT INTO BILLING_STATEMENT
                (
                  Card_ID,
                  Billing_Start_Date,
                  Billing_End_Date,
                  Transaction_Amount,
                  Amount_Paid,
                  Credit_Balance,
                  Total_Paid,
                  Due_Date,
                  Status
                )
                VALUES
                ($1, $2, $3, $4, $5, $6, $7, $8, $9)
              `,
              [
                card.card_id,
                billingStartDate,
                billingEndDate,
                fromCents(transactionCents),
                fromCents(0),
                fromCents(0),
                fromCents(0),
                dueDate,
                status,
              ]
            );

            generated++;
          }
        }

        /*
          Move exactly 7 days forward.
        */
        billingStart = new Date(billingEnd);

        billingStart.setDate(
          billingStart.getDate() + 1
        );
      }
    }

    await client.query("COMMIT");

    return {
      generated,
      skipped,
      refreshed,
    };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
