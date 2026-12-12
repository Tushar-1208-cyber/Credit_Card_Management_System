import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/errors";
import { logout } from "@/lib/auth";

export async function POST() {
    try {
        await logout();

        return NextResponse.json({
            message: "Logged out successfully.",
        });
    } catch (error) {
        return errorResponse(error, "Failed to logout.");
    }
}