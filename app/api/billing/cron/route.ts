import { timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";
import { generateWeeklyBillingStatements } from "@/lib/services/billing";
import { sendBillingDueReminders } from "@/lib/services/email";
import { errorResponse } from "@/lib/errors";

function secretMatches(authHeader: string | null): boolean {
    const expected = process.env.CRON_SECRET;
    if (!expected || !authHeader) return false;
    const provided = authHeader.replace(/^Bearer\s+/i, "");
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return timingSafeEqual(a, b);
}

export async function GET(request: Request) {
    // Protect the cron endpoint with a secret.
    const authHeader = request.headers.get("authorization");

    if (!secretMatches(authHeader)) {
        return NextResponse.json(
            { error: "Unauthorized" },
            { status: 401 }
        );
    }

    try {
        const billingResult =
            await generateWeeklyBillingStatements();

        const emailResult =
            await sendBillingDueReminders();

        return NextResponse.json({
            success: true,
            message:
                "Weekly billing statements generated and payment reminders processed.",
            generated: billingResult.generated,
            refreshed: billingResult.refreshed,
            skipped: billingResult.skipped,
            emailsFound: emailResult.found,
            emailsSent: emailResult.sent,
        });
    } catch (error) {
        return errorResponse(
            error,
            "Failed to generate billing statements and payment reminders."
        );
    }
}
