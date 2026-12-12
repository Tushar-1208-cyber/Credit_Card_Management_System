import bcrypt from "bcrypt";
import db from "@/lib/db";
import { createSession } from "@/lib/auth";
import {
    clearLoginFailures,
    isLoginBlocked,
    loginRetryAfterSeconds,
    recordLoginFailure,
} from "@/lib/rateLimit";
import { errorResponse } from "@/lib/errors";

export async function POST(request: Request) {
    try {
        const { username, password } = await request.json();

        if (!username || !password) {
            return Response.json(
                { success: false, message: "Username and password are required" },
                { status: 400 }
            );
        }

        const forwarded = request.headers.get("x-forwarded-for");
        const ip = forwarded ? forwarded.split(",")[0].trim() : "unknown";

        if (isLoginBlocked(String(username), ip)) {
            const retryAfter = loginRetryAfterSeconds(String(username), ip);
            return Response.json(
                {
                    success: false,
                    message: "Too many failed login attempts. Try again later.",
                },
                {
                    status: 429,
                    headers: { "Retry-After": String(retryAfter) },
                }
            );
        }

        const result = await db.query(
            `SELECT
                User_ID,
                Username,
                Password_Hash,
                User_Type,
                Customer_ID,
                Staff_ID
             FROM USER_ACCOUNT
             WHERE Username = $1`,
            [username]
        );

        if (result.rows.length === 0) {
            recordLoginFailure(String(username), ip);
            return Response.json(
                { success: false, message: "Invalid username or password" },
                { status: 401 }
            );
        }

        const user = result.rows[0];

        const passwordMatch = await bcrypt.compare(
            password,
            user.password_hash
        );

        if (!passwordMatch) {
            recordLoginFailure(String(username), ip);
            return Response.json(
                { success: false, message: "Invalid username or password" },
                { status: 401 }
            );
        }

        clearLoginFailures(String(username), ip);

        await createSession(
            user.user_id,
            user.user_type,
            user.customer_id,
            user.staff_id
        );

        return Response.json({
            success: true,
            message: "Login successful",
            user: {
                id: user.user_id,
                username: user.username,
                userType: user.user_type,
            },
        });
    } catch (error) {
        return errorResponse(error, "Login failed.");
    }
}
