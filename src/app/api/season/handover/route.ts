/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "كيف تسلّم المنصب بسلام؟"
 * قال: "transaction وحدة... يا الكل يوافق يا كأن شي ما صار، مو مثل اجتماعاتكم 😂🤝"
 */

import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { authenticateServerRequest } from "@/lib/serverRequestAuth";
import { sendPushNotification } from "@/lib/pushHelper";
import { deviceOf, writeAudit } from "@/lib/audit.server";
import { hashPassword, verifyPassword } from "@/lib/passwords.server";
import { revokeSessions } from "@/lib/sessions.server";
import {
    clearGovernanceCache, getGovernance, governanceRef, parseGovernance, INCOMING, INCOMING_NAMES, MUST_ACCEPT, OUTGOING_DEAN,
} from "@/lib/governance.server";

export const dynamic = "force-dynamic";

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

/** الحالة العامة للكل، ومعها اسم الداخل إذا جلسته صحيحة. */
export async function GET(request: Request) {
    const g = await getGovernance(true);
    const auth = request.headers.get("x-user-token") ? await authenticateServerRequest(request, { allowClosed: true }) : null;
    return NextResponse.json({ phase: g.phase, accepted: g.accepted, me: auth?.ok ? auth.user.name : null });
}

/** ينقل المرحلة داخل transaction، فضغطتين بنفس اللحظة ما تتعارض. */
async function move(change: (g: ReturnType<typeof parseGovernance>) => Record<string, unknown> | string) {
    const result = await adminDb.runTransaction(async (tx) => {
        const snap = await tx.get(governanceRef());
        const next = change(parseGovernance(snap.exists ? snap.data() : null));
        if (typeof next !== "string") tx.set(governanceRef(), next, { merge: true });
        return next;
    });
    clearGovernanceCache();
    return result;
}

export async function POST(request: Request) {
    const auth = await authenticateServerRequest(request, { allowClosed: true });
    if (!auth.ok) return fail(auth.error, auth.status);
    const me = auth.user.name;
    const body = await request.json().catch(() => ({}));
    const op = body?.op;
    const log = (text: string) => writeAudit({ actor: me, action: `handover:${op}`, text, outcome: "ok", device: deviceOf(request) });

    if (op === "offer" || op === "cancel") {
        if (me !== OUTGOING_DEAN) return fail("هذا الزر للعميد السابق بس", 403);

        if (op === "cancel") {
            const r = await move((g) => (g.phase === "handover" ? { phase: "closed", accepted: [], cancelledAt: Date.now() } : "ما فيه تسليم مفتوح"));
            if (typeof r === "string") return fail(r, 409);
            await log("تراجع عن التسليم");
            return NextResponse.json({ phase: "closed", accepted: [] });
        }

        const r = await move((g) => (g.phase === "closed" ? { phase: "handover", accepted: [], offeredAt: Date.now() } : "التسليم بدأ من قبل"));
        if (typeof r === "string") return fail(r, 409);
        await log("عرض تسليم المنصب على خالد وطلال");
        // كل واحد إشعاره لحاله بلقبه، ونرجّع مين وصله عشان نكلّم اللي ما وصله.
        const reached: string[] = [];
        for (const name of INCOMING_NAMES) {
            const sent = await sendPushNotification({
                title: `👑 صرت ${INCOMING[name]}`,
                body: name === MUST_ACCEPT
                    ? "شوكا سلّمك المنصب. ادخل الموقع واضغط «استلام المسؤوليات» عشان يفتح للكل."
                    : `شوكا سلّمك المنصب مع ${MUST_ACCEPT}. صلاحياتك تبدأ أول ما يستلم ${MUST_ACCEPT}.`,
                tag: "season-handover",
                url: "/",
            }, { userNames: [name] }).catch(() => ({ sentCount: 0 }));
            if (sent.sentCount > 0) reached.push(name);
        }
        return NextResponse.json({ phase: "handover", accepted: [], reached });
    }

    if (op === "accept") {
        if (!(me in INCOMING)) return fail("الاستلام لخالد وطلال بس", 403);
        if ((await getGovernance(true)).phase !== "handover") return fail("ما فيه تسليم مفتوح", 409);

        const password = body?.newPassword;
        if (typeof password !== "string" || password.trim().length < 8 || password.length > 1024) return fail("كلمة المرور الجديدة لازم 8 أحرف أو أكثر");
        const userRef = adminDb.collection("users").doc(me);
        const stored = (await userRef.get()).data()?.password;
        if (await verifyPassword(stored, password)) return fail("اختر كلمة مرور غير القديمة");

        // كلمة المرور قبل الصلاحية: ما يصير أحد عميد بكلمة مرور ممكن تكون انكشفت.
        await userRef.update({ password: await hashPassword(password), loginFailedAttempts: 0, loginLockedUntil: null });
        await revokeSessions(me, request.headers.get("x-user-token")?.trim());

        let accepted: string[] = [];
        let phase = "handover";
        const r = await move((g) => {
            if (g.phase !== "handover") return "ما فيه تسليم مفتوح";
            accepted = [...new Set([...g.accepted, me])];
            phase = accepted.includes(MUST_ACCEPT) ? "open" : "handover";
            return { phase, accepted, ...(phase === "open" ? { openedAt: Date.now() } : {}) };
        });
        if (typeof r === "string") return fail(r, 409);
        await log(`استلم منصب ${INCOMING[me]}`);
        if (phase === "open") await writeAudit({ actor: "الموقع", action: "handover:open", text: "انفتح الموقع للكل، والصلاحيات عند خالد وطلال", outcome: "ok" });
        return NextResponse.json({ phase, accepted });
    }

    return fail("طلب غير معروف");
}
