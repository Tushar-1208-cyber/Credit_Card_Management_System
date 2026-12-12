import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSession } from "@/lib/auth";
import pool from "@/lib/db";
import { normalizeExcelDate } from "@/lib/excelDate";
import { fromCents, toCents, toCentsOrThrow } from "@/lib/money";
import { BusinessError, ValidationError } from "@/lib/errors";
import { getOutstandingCents } from "@/lib/services/transaction";

type ExcelTransaction = {
    Card_ID: unknown;
    Merchant_ID: unknown;
    Amount: unknown;
    Transaction_Date: unknown;
    Transaction_Type: unknown;
};

type ValidTransaction = {
    cardId: number;
    merchantId: number;
    amountCents: number;
    transactionDate: string;
    transactionType: "PURCHASE" | "REFUND" | "REVERSAL";
    excelRowNumber: number;
};

export async function POST(request: Request) {
    const client = await pool.connect();
    let transactionOpen = false;

    try {
        // Authentication
        const user = await getSession();

        if (!user) {
            return NextResponse.json(
                { error: "Unauthorized" },
                { status: 401 }
            );
        }

        // Authorization
        if (user.userType !== "EMPLOYEE") {
            return NextResponse.json(
                { error: "Only employees can import transactions." },
                { status: 403 }
            );
        }

        // Get uploaded file
        const formData = await request.formData();
        const file = formData.get("file");

        if (!(file instanceof File)) {
            return NextResponse.json(
                { error: "Excel file is required." },
                { status: 400 }
            );
        }

        // Read Excel file
        const buffer = Buffer.from(await file.arrayBuffer());

        const workbook = XLSX.read(buffer, {
            type: "buffer",
            cellDates: false,
        });

        const sheetName = workbook.SheetNames[0];

        if (!sheetName) {
            return NextResponse.json(
                { error: "Excel file contains no worksheet." },
                { status: 400 }
            );
        }

        const worksheet = workbook.Sheets[sheetName];

        const rows = XLSX.utils.sheet_to_json<ExcelTransaction>(
            worksheet,
            {
                defval: null,
            }
        );

        if (rows.length === 0) {
            return NextResponse.json(
                { error: "Excel file contains no transaction records." },
                { status: 400 }
            );
        }

        const validTransactions: ValidTransaction[] = [];

        const errors: {
            row: number;
            error: string;
        }[] = [];

        // Validate Excel rows
        for (let i = 0; i < rows.length; i++) {
            const row = rows[i];
            const excelRowNumber = i + 2;

            const cardId = Number(row.Card_ID);
            const merchantId = Number(row.Merchant_ID);
            const amountCents = toCents(row.Amount);

            const transactionDate = normalizeExcelDate(
                row.Transaction_Date
            );

            const transactionType = String(
                row.Transaction_Type ?? ""
            )
                .trim()
                .toUpperCase();

            if (!Number.isInteger(cardId) || cardId <= 0) {
                errors.push({
                    row: excelRowNumber,
                    error: "Invalid Card_ID.",
                });
                continue;
            }

            if (!Number.isInteger(merchantId) || merchantId <= 0) {
                errors.push({
                    row: excelRowNumber,
                    error: "Invalid Merchant_ID.",
                });
                continue;
            }

            if (amountCents === null || amountCents <= 0) {
                errors.push({
                    row: excelRowNumber,
                    error: "Amount must be greater than 0.",
                });
                continue;
            }

            if (!transactionDate) {
                errors.push({
                    row: excelRowNumber,
                    error: "Invalid Transaction_Date. Use DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, or an Excel date cell.",
                });
                continue;
            }

            if (
                transactionType !== "PURCHASE" &&
                transactionType !== "REFUND" &&
                transactionType !== "REVERSAL"
            ) {
                errors.push({
                    row: excelRowNumber,
                    error:
                        "Transaction_Type must be PURCHASE, REFUND, or REVERSAL.",
                });
                continue;
            }

            validTransactions.push({
                cardId,
                merchantId,
                amountCents,
                transactionDate,
                transactionType,
                excelRowNumber,
            });
        }

        // Do not insert anything if any Excel row is invalid
        if (errors.length > 0) {
            return NextResponse.json(
                {
                    message:
                        "Import failed. No transactions were inserted.",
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

        // Lock every involved card row first (ordered by Card_ID to avoid
        // deadlocks between concurrent imports), then validate available
        // credit per card in integer cents before inserting anything.
        // Purchases accumulate per card across all rows of this file;
        // refunds/reversals reduce the accumulated total.
        const cardIds = [...new Set(validTransactions.map((t) => t.cardId))]
            .sort((a, b) => a - b);

        const lockedCards = new Map<
            number,
            { status: string; limitCents: number }
        >();

        for (const cardId of cardIds) {
            const cardResult = await client.query(
                `
                SELECT Card_ID, Status, Credit_Limit
                FROM CREDIT_CARD
                WHERE Card_ID = $1
                FOR UPDATE
                `,
                [cardId]
            );

            if (cardResult.rowCount === 0) {
                throw new BusinessError(
                    `Card_ID ${cardId} does not exist.`
                );
            }

            if (cardResult.rows[0].status !== "ACTIVE") {
                throw new BusinessError(
                    `Transaction cannot be created for Card_ID ${cardId}. Card status is ${cardResult.rows[0].status}.`
                );
            }

            lockedCards.set(cardId, {
                status: cardResult.rows[0].status,
                limitCents: toCentsOrThrow(cardResult.rows[0].credit_limit),
            });
        }

        // Check every merchant exists before inserting.
        const merchantIds = [...new Set(validTransactions.map((t) => t.merchantId))];
        for (const merchantId of merchantIds) {
            const merchantResult = await client.query(
                `
                SELECT Merchant_ID
                FROM MERCHANT
                WHERE Merchant_ID = $1
                `,
                [merchantId]
            );

            if (merchantResult.rowCount === 0) {
                throw new BusinessError(
                    `Merchant_ID ${merchantId} does not exist.`
                );
            }
        }

        // Apply the same available-credit rule as single transaction
        // creation, accumulating this file's effect per card.
        const netByCard = new Map<number, number>();
        for (const transaction of validTransactions) {
            const signed =
                transaction.transactionType === "PURCHASE"
                    ? transaction.amountCents
                    : -transaction.amountCents;
            netByCard.set(
                transaction.cardId,
                (netByCard.get(transaction.cardId) ?? 0) + signed
            );
        }

        for (const [cardId, netCents] of netByCard) {
            const card = lockedCards.get(cardId)!;
            const outstandingCents = await getOutstandingCents(client, cardId);
            const availableCents = card.limitCents - outstandingCents;

            if (netCents > availableCents) {
                const firstRow = validTransactions.find(
                    (t) => t.cardId === cardId && t.transactionType === "PURCHASE"
                );
                const rowNumber = firstRow ? firstRow.excelRowNumber : 2;
                // Roll back BEFORE returning. Never release a client
                // with an open transaction or held row locks.
                await client.query("ROLLBACK");
                transactionOpen = false;
                return NextResponse.json(
                    {
                        message: "Import failed. No transactions were inserted.",
                        totalRows: rows.length,
                        successfulRows: 0,
                        failedRows: 1,
                        errors: [
                            {
                                row: rowNumber,
                                error: `Purchase(s) for Card_ID ${cardId} exceed available credit ${fromCents(availableCents)}.`,
                            },
                        ],
                    },
                    { status: 422 }
                );
            }
        }

        // Insert transactions (all checks passed; still one transaction,
        // rolled back on any failure).
        for (const transaction of validTransactions) {
            await client.query(
                `
                INSERT INTO CARD_TRANSACTION
                (
                    Card_ID,
                    Merchant_ID,
                    Amount,
                    Transaction_Date,
                    Transaction_Type
                )
                VALUES ($1, $2, $3, $4, $5)
                `,
                [
                    transaction.cardId,
                    transaction.merchantId,
                    fromCents(transaction.amountCents),
                    transaction.transactionDate,
                    transaction.transactionType,
                ]
            );
        }

        await client.query("COMMIT");
        transactionOpen = false;

        return NextResponse.json(
            {
                message: "Transactions imported successfully.",
                totalRows: rows.length,
                successfulRows: validTransactions.length,
                failedRows: 0,
            },
            { status: 201 }
        );
    } catch (error) {
        // Roll back only while a transaction is still open (BEGIN ran
        // and COMMIT/ROLLBACK has not). A ROLLBACK after COMMIT would
        // only raise a warning, and an error here must not mask the
        // real error, so failures are logged and ignored.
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
                    message: "Import failed. No transactions were inserted.",
                    error: error.message,
                },
                { status: 422 }
            );
        }

        if (error instanceof ValidationError) {
            return NextResponse.json(
                { error: error.message },
                { status: 400 }
            );
        }

        console.error(
            "Transaction import failed:",
            error instanceof Error ? error.message : "unknown error"
        );

        return NextResponse.json(
            {
                error: "Failed to import transactions.",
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
