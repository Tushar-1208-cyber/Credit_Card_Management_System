import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { getMerchants } from "@/lib/services/merchant";
import { errorResponse } from "@/lib/errors";

export async function GET() {
    const session = await getSession();

    if (!session) {
        return NextResponse.json(
            { error: "Unauthorized" },
            { status: 401 }
        );
    }

    try {
        const merchants = await getMerchants();

        return NextResponse.json(merchants);
    } catch (error) {
        return errorResponse(error, "Failed to fetch merchants.");
    }
}
