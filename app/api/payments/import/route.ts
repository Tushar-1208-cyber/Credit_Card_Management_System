import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSession } from "@/lib/auth";
import pool from "@/lib/db";
import { normalizeExcelDate } from "@/lib/excelDate";
import { fromCents, toCents, toCentsOrThrow } from "@/lib/money";
import { BusinessError } from "@/lib/errors";
import { statementStatusAfterPayment } from "@/lib/services/payment";

type ExcelPayment = {
    Statement_ID: unknown;
    Amount_Paid: unknown;
    Payment_Date: unknown;
};

type ValidPayment = {
    statementId: number;
    amountCents: number;
    paymentDate: string;
    excelRowNumber: number;
};

export async function POST(request: Request) {
    const client = await pool.connect();
    let transactionOpen = false;

    try {
        const user = await getSession();

        if (!user) {
            return NextResponse.json(
                { error: "Unauthorized" },
                { status: 401 }
            );
        }

        if (
            user.userType !== "EMPLOYEE" &&
            user.userType !== "MANAGER"
        ) {
            return NextResponse.json(
                {
                    error:
                        "Only employees and managers can import payments.",
                },
                { status: 403 }
            );
        }

        const formData = await request.formData();
        const file = formData.get("file");

        if (!(file instanceof File)) {
            return NextResponse.json(
                { error: "Excel file is required." },
                { status: 400 }
            );
        }

        const buffer = Buffer.from(await file.arrayBuffer());

        const workbook = XLSX.read(buffer, {
            type: "buffer",
            cellDates: false,
        });

        const sheetName = workbook.SheetNames[0];

        if (!sheetName) {
            return NextResponse.json(
                {
                    error:
                        "Excel file contains no worksheet.",
                },
                { status: 400 }
            );
        }

        const worksheet = workbook.Sheets[sheetName];

        const rows =
            XLSX.utils.sheet_to_json<ExcelPayment>(
                worksheet,
                { defval: null }
            );

        if (rows.length === 0) {
            return NextResponse.json(
                {
                    error:
                        "Excel file contains no payment records.",
                },
                { status: 400 }
            );
        }

        const validPayments: ValidPayment[] = [];

        const errors: {
            row: number;
            error: string;
        }[] = [];

        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const excelRowNumber = i + 2;

            const statementId =
                Number(row.Statement_ID);

            const amountCents = toCents(row.Amount_Paid);

            const paymentDate =
                normalizeExcelDate(row.Payment_Date);

            if (
                !Number.isInteger(statementId) ||
                statementId <= 0
            ) {
                errors.push({
                    row: excelRowNumber,
                    error:
                        "Invalid Statement_ID.",
                });

                continue;
            }

            if (amountCents === null || amountCents <= 0) {
                errors.push({
                    row: excelRowNumber,
                    error:
                        "Amount_Paid must be greater than 0.",
                });

                continue;
            }

            if (!paymentDate) {
                errors.push({
                    row: excelRowNumber,
                    error:
                        "Invalid Payment_Date. Use DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, or an Excel date cell.",
                });

                continue;
            }

            validPayments.push({
                statementId,
                amountCents,
                paymentDate,
                excelRowNumber,
            });
        }

        if (errors.length > 0) {
            return NextResponse.json(
                {
                    message:
                        "Import failed. No payments were inserted.",
                    totalRows: rows.length,
                    successfulRows: 0,
                    failedRows: errors.length,
                    errors,
                },
                { status: 400 }
            );
        }

        await client.query("BEGIN");
        transactionOpen = true;

        // Lock every involved statement first (ordered to avoid deadlocks),
        // then validate outstanding amounts in integer cents. Multiple
        // rows for the same statement accumulate before the check.
        const statementIds = [
            ...new Set(validPayments.map((p) => p.statementId)),
        ].sort((a, b) => a - b);

        const statements = new Map<
            number,
            {
                transactionCents: number;
                paidCents: number;
                totalPaidCents: number;
                dueDate: unknown;
            }
        >();

        for (const statementId of statementIds) {
            const statementResult = await client.query(
                `
SELECT
Statement_ID,
    Transaction_Amount,
    Amount_Paid,
    Credit_Balance,
    Total_Paid,
    Due_Date
                    FROM BILLING_STATEMENT
                    WHERE Statement_ID = $1
                    FOR UPDATE
                    `,
                [statementId]
            );

            if (statementResult.rowCount === 0) {
                throw new BusinessError(
                    `Statement_ID ${statementId} does not exist.`
                );
            }

            const statement = statementResult.rows[0];

            statements.set(statementId, {
                transactionCents: toCentsOrThrow(statement.transaction_amount),
                paidCents: toCentsOrThrow(statement.amount_paid),
                totalPaidCents: toCentsOrThrow(statement.total_paid ?? statement.amount_paid),
                dueDate: statement.due_date,
            });
        }

        const totalByStatement = new Map<number, number>();
        for (const payment of validPayments) {
            totalByStatement.set(
                payment.statementId,
                (totalByStatement.get(payment.statementId) ?? 0) +
                    payment.amountCents
            );
        }

        for (const [statementId, totalCents] of totalByStatement) {
            const statement = statements.get(statementId)!;
            const outstandingCents =
                statement.transactionCents - statement.paidCents;

            if (totalCents > outstandingCents) {
                const firstRow = validPayments.find(
                    (p) => p.statementId === statementId
                );
                // Roll back BEFORE returning. Never release a client
                // with an open transaction or held row locks.
                await client.query("ROLLBACK");
                transactionOpen = false;
                return NextResponse.json(
                    {
                        message:
                            "Import failed. No payments were inserted.",
                        totalRows: rows.length,
                        successfulRows: 0,
                        failedRows: 1,
                        errors: [
                            {
                                row: firstRow ? firstRow.excelRowNumber : 2,
                                error: `Payments for Statement_ID ${statementId} exceed the outstanding amount ${fromCents(outstandingCents)}.`,
                            },
                        ],
                    },
                    { status: 422 }
                );
            }
        }

        for (const payment of validPayments) {
            const statement = statements.get(payment.statementId)!;
            // Keep the true paid total separate from the applied amount.
            if (statement.totalPaidCents === undefined) {
                statement.totalPaidCents = statement.paidCents;
            }

            await client.query(
                `
                INSERT INTO PAYMENT
    (
        Statement_ID,
        Amount_Paid,
        Payment_Date,
        Payment_Status
    )
VALUES($1, $2, $3, 'SUCCESS')
    `,
                [
                    payment.statementId,
                    fromCents(payment.amountCents),
                    payment.paymentDate,
                ]
            );

            statement.paidCents += payment.amountCents;
            statement.totalPaidCents += payment.amountCents;

            const newStatus = statementStatusAfterPayment({
                transactionCents: statement.transactionCents,
                newPaidCents: statement.totalPaidCents,
                dueDate: statement.dueDate,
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
                    fromCents(statement.paidCents),
                    fromCents(0),
                    fromCents(statement.totalPaidCents),
                    newStatus,
                    payment.statementId,
                ]
            );
        }

        await client.query("COMMIT");
        transactionOpen = false;

        return NextResponse.json(
            {
                message:
                    "Payments imported successfully.",
                totalRows: rows.length,
                successfulRows:
                    validPayments.length,
                failedRows: 0,
            },
            { status: 201 }
        );
    } catch (error) {
        // Roll back only while a transaction is still open (BEGIN ran
        // and COMMIT/ROLLBACK has not). A ROLLBACK after COMMIT would
        // only raise a warning, and an error here must not mask the
        // real error, so failures are caught and ignored.
        if (transactionOpen) {
            try {
                await client.query("ROLLBACK");
                transactionOpen = false;
            } catch {
                // Rollback failed: flag stays true, finally destroys client.
            }
        }

        if (error instanceof BusinessError) {
            return NextResponse.json(
                {
                    message: "Import failed. No payments were inserted.",
                    error: error.message,
                },
                { status: 422 }
            );
        }

        // Log server-side only. Never send raw database text to the client.
        console.error(
            "Payment import failed:",
            error instanceof Error ? error.message : "unknown error"
        );

        return NextResponse.json(
            {
                error: "Failed to import payments.",
            },
            { status: 500 }
        );
    } finally {
        // transactionOpen is false on every normal path (COMMIT or
        // ROLLBACK ran). If it is still true, the rollback above failed
        // and the connection may hold locks or an aborted transaction:
        // destroy it instead of returning it to the pool.
        if (transactionOpen) {
            client.release(true);
        } else {
            client.release();
        }
    }
}
