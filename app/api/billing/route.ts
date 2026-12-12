import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import {
    getBillingStatementsByCard,
    getBillingStatementById,
} from "@/lib/services/billing";
import { getCardById } from "@/lib/services/card";
import { errorResponse } from "@/lib/errors";

/*
  GET
  View billing statements (read-only).

  Statement generation and overdue updates run in the scheduled
  cron job (GET /api/billing/cron), never inside this GET handler.
*/
export async function GET(request: Request) {
    const session = await getSession();

    if (!session) {
        return NextResponse.json(
            { error: "Unauthorized" },
            { status: 401 }
        );
    }

    /*
      Manager, Customer and Employee can access
      billing data.

      Employee needs the statement information
      required to record payments.
    */
    if (
        session.userType !== "MANAGER" &&
        session.userType !== "CUSTOMER" &&
        session.userType !== "EMPLOYEE"
    ) {
        return NextResponse.json(
            { error: "Forbidden" },
            { status: 403 }
        );
    }

    try {
        const { searchParams } = new URL(request.url);

        const cardId = searchParams.get("cardId");
        const statementId = searchParams.get("statementId");

        /*
          Get one billing statement
        */
        if (statementId) {
            const parsedStatementId = Number(statementId);

            if (
                !Number.isInteger(parsedStatementId) ||
                parsedStatementId <= 0
            ) {
                return NextResponse.json(
                    { error: "Invalid statement ID." },
                    { status: 400 }
                );
            }

            const statement =
                await getBillingStatementById(
                    parsedStatementId
                );

            if (!statement) {
                return NextResponse.json(
                    { error: "Billing statement not found." },
                    { status: 404 }
                );
            }

            /*
              Customer can only view their own statement.
            */
            if (session.userType === "CUSTOMER") {
                const card = await getCardById(
                    Number(statement.cardId)
                );

                if (
                    !card ||
                    card.customerId !== String(session.customerId)
                ) {
                    return NextResponse.json(
                        { error: "Forbidden" },
                        { status: 403 }
                    );
                }
            }

            return NextResponse.json(statement);
        }

        /*
          Get all statements for a card
        */
        if (!cardId) {
            return NextResponse.json(
                { error: "Card ID is required." },
                { status: 400 }
            );
        }

        const parsedCardId = Number(cardId);

        if (
            !Number.isInteger(parsedCardId) ||
            parsedCardId <= 0
        ) {
            return NextResponse.json(
                { error: "Invalid card ID." },
                { status: 400 }
            );
        }

        const card = await getCardById(parsedCardId);

        if (!card) {
            return NextResponse.json(
                { error: "Card not found." },
                { status: 404 }
            );
        }

        /*
          Customer can only view billing
          for their own card.
        */
        if (
            session.userType === "CUSTOMER" &&
            card.customerId !== String(session.customerId)
        ) {
            return NextResponse.json(
                { error: "Forbidden" },
                { status: 403 }
            );
        }

        const statements =
            await getBillingStatementsByCard(
                parsedCardId
            );

        return NextResponse.json(statements);
    } catch (error) {
        return errorResponse(error, "Failed to get billing statements.");
    }
}
