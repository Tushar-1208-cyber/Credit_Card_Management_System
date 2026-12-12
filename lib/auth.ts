import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { UserRole } from "./types";
import { assertRequiredEnv } from "./env";

function getSecret(): Uint8Array {
    assertRequiredEnv();
    return new TextEncoder().encode(process.env.SESSION_SECRET);
}

export async function createSession(
    userId: number,
    userType: UserRole,
    customerId?: string,
    staffId?: string
) {
    const token = await new SignJWT({
        userId,
        userType,
        customerId,
        staffId,
    })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuedAt()
        .setExpirationTime("1d")
        .sign(getSecret());

    const cookieStore = await cookies();

    cookieStore.set("session", token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 60 * 60 * 24,
        path: "/",
    });
}

export async function getSession() {
    const cookieStore = await cookies();
    const token = cookieStore.get("session")?.value;

    if (!token) return null;

    try {
        const { payload } = await jwtVerify(token, getSecret());

        return {
            userId: Number(payload.userId),
            userType: String(payload.userType) as UserRole,
            customerId: payload.customerId
                ? String(payload.customerId)
                : undefined,
            staffId: payload.staffId
                ? String(payload.staffId)
                : undefined,
        };
    } catch {
        return null;
    }
}

export async function logout() {
    const cookieStore = await cookies();
    cookieStore.delete("session");
}