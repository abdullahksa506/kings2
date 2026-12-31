/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * قالوا لكلود: "الزر ينضغط مرة وحدة بس"
 * قال: "زي ردي على (متأكد؟)... أول مرة واثق، وبعدها أعتذر وأغيّر كلامي 😂🔔"
 */

import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { authenticateServerRequest } from "@/lib/serverRequestAuth";
import { sendPushNotification } from "@/lib/pushHelper";
import { SEASON_NEWS } from "@/lib/season";
import { getGovernance, OUTGOING_DEAN } from "@/lib/governance.server";
import { deviceOf, writeAudit } from "@/lib/audit.server";

export const dynamic = "force-dynamic";

const stateRef = () => adminDb.collection("seasonState").doc("farewell-2026");

/** نفس قاعدة العميد في /api/rpc: الاسم بعد التحقق من الرمز. */
async function requireDean(request: Request) {
    const auth = await authenticateServerRequest(request, { allowClosed: true });
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
    if (auth.user.name !== OUTGOING_DEAN) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if ((await getGovernance()).phase === "open") return NextResponse.json({ error: "الموسم مفتوح" }, { status: 409 });
    return null;
}

/** هل انرسل الخبر من قبل؟ الزر يظهر بس إذا الجواب لا. */
export async function GET(request: Request) {
    const denied = await requireDean(request);
    if (denied) return denied;
    const snap = await stateRef().get();
    return NextResponse.json({ sent: snap.exists });
}

/** يرسل الخبر للكل مرة وحدة. create() تفشل لو الوثيقة موجودة، فما يصير إرسال مزدوج. */
export async function POST(request: Request) {
    const denied = await requireDean(request);
    if (denied) return denied;

    try {
        await stateRef().create({ startedAt: new Date().toISOString() });
    } catch (e) {
        if ((e as { code?: number }).code === 6) {
            return NextResponse.json({ sent: true, error: "الخبر انرسل من قبل" }, { status: 409 });
        }
        return NextResponse.json({ sent: false, error: "ما قدرنا نرسل، جرّب بعد شوي" }, { status: 500 });
    }

    try {
        const r = await sendPushNotification({ ...SEASON_NEWS, tag: "season-farewell-2026", url: "/" });
        if (r.sentCount === 0) {
            // ما وصل لأحد: نرجّع الفرصة
            await stateRef().delete();
            return NextResponse.json({ sent: false, error: "ما وصل الإشعار لأي جهاز" }, { status: 502 });
        }
        // انرسل فعلاً: أي خطأ في التسجيل بعدها ما يلغي المرة الوحيدة
        await writeAudit({ actor: OUTGOING_DEAN, action: "seasonNews", text: "أرسل خبر العميد الجديد للكل", outcome: "ok", device: deviceOf(request) });
        await stateRef().update({ sentCount: r.sentCount, failedCount: r.failedCount }).catch(() => {});
        return NextResponse.json({ sent: true, sentCount: r.sentCount, failedCount: r.failedCount });
    } catch {
        await stateRef().delete().catch(() => {});
        return NextResponse.json({ sent: false, error: "ما قدرنا نرسل، جرّب بعد شوي" }, { status: 500 });
    }
}
