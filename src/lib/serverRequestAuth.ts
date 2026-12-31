/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * الحارس سأل: "مين أنت؟" قال: "أنا كلود" قال: "وين رمزك؟"
 * قال: "ضاع مع المحادثة اللي قبل 😂🪪"
 */

import { adminDb } from "@/lib/firebase-admin";
import { verifySession } from "@/lib/sessions.server";
import { getGovernance } from "@/lib/governance.server";
import { deviceOf, writeAudit } from "@/lib/audit.server";

export type ServerAuthUser = {
    name: string;
    role: string;
    viaAdminKey: boolean;
};

export type ServerAuthResult =
    | { ok: true; user: ServerAuthUser }
    | { ok: false; status: number; error: string };

function decodeHeaderValue(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** طلبات خارج /api/rpc تستاهل سطر في السجل. الهمسات والفحص الذاتي خاصة وما تنكتب. */
const ROUTE_LABELS: [RegExp, string][] = [
    [/\/api\/import-history$/, "استورد طلعات"],
    [/\/api\/announcements\//, "أرسل إعلان للكل"],
    [/\/api\/reminders\/postpone-week$/, "أجّل الطلعة"],
    [/\/api\/reminders\/test-push/, "أرسل إشعار تجريبي"],
    [/\/api\/reminders\//, "أرسل تذكير"],
];

export async function authenticateServerRequest(
    request: Request,
    options: { allowedRoles?: string[]; allowAdminKey?: boolean; allowClosed?: boolean } = {}
): Promise<ServerAuthResult> {
    const allowAdminKey = options.allowAdminKey === true;
    const allowedRoles = options.allowedRoles || [];

    const adminKey = request.headers.get("x-admin-key");
    const requiredAdminKey = process.env.ADMIN_API_KEY;
    if (allowAdminKey && requiredAdminKey && adminKey === requiredAdminKey) {
        return { ok: true, user: { name: "__admin_key__", role: "dean", viaAdminKey: true } };
    }

    const rawName = request.headers.get("x-user-name")?.trim() || "";
    const rawToken = request.headers.get("x-user-token")?.trim() || "";
    const name = decodeHeaderValue(rawName);
    const token = decodeHeaderValue(rawToken);

    if (!name || !token) {
        return { ok: false, status: 401, error: "Unauthorized" };
    }

    const userSnap = await adminDb.collection("users").doc(name).get();
    if (!userSnap.exists) {
        return { ok: false, status: 401, error: "Unauthorized" };
    }

    if (!(await verifySession(name, token))) {
        return { ok: false, status: 401, error: "Unauthorized" };
    }

    const governance = await getGovernance();
    const role = governance.deans.includes(name) ? "dean" : "user";
    const wrongRole = allowedRoles.length > 0 && !allowedRoles.includes(role);
    const closed = governance.phase !== "open" && role !== "dean" && !options.allowClosed;
    const label = ROUTE_LABELS.find(([re]) => re.test(new URL(request.url).pathname))?.[1];
    if (label && request.method === "POST") {
        const denied = wrongRole || closed;
        await writeAudit({
            actor: name, action: "route", text: label, device: deviceOf(request),
            outcome: denied ? "denied" : "ok", error: denied ? "ما عنده صلاحية" : undefined,
        });
    }
    if (wrongRole) return { ok: false, status: 403, error: "Forbidden" };
    if (closed) return { ok: false, status: 403, error: "الموقع مقفل حالياً" };

    return { ok: true, user: { name, role, viaAdminKey: false } };
}
