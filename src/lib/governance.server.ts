/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "مين العميد الحين؟"
 * قال: "لحظة أسأل السيرفر... تعلّمت ما أكتب اسم أحد في الكود بعد ما تقاعد 😂👑"
 */

import { adminDb } from "@/lib/firebase-admin";

/** مراحل الموسم: مقفل، ثم عرض التسليم، ثم مفتوح بعد ما يستلم العميد. */
export type SeasonPhase = "closed" | "handover" | "open";
export type Governance = { phase: SeasonPhase; deans: string[]; accepted: string[] };

export const OUTGOING_DEAN = "شوكا";
export const INCOMING: Record<string, string> = { "خالد": "العميد", "طلال": "نائب العميد" };
export const INCOMING_NAMES = Object.keys(INCOMING);
/** استلامه لحاله يفتح الموقع. النائب ياخذ صلاحياته معه بدون ما يستلم. */
export const MUST_ACCEPT = "خالد";

const START: Governance = { phase: "closed", deans: [OUTGOING_DEAN], accepted: [] };
const TTL_MS = 5000;
// على globalThis لأن Next يبني كل مسار لحاله، ولازم الكل يشوف نفس الحالة لحظة ما تتغير.
const store = globalThis as unknown as { __governance?: { at: number; value: Governance } | null };

export const governanceRef = () => adminDb.collection("governance").doc("state");

export function parseGovernance(data: unknown): Governance {
    const d = (data || {}) as { phase?: unknown; accepted?: unknown };
    const accepted = Array.isArray(d.accepted)
        ? d.accepted.filter((n): n is string => typeof n === "string" && n in INCOMING)
        : [];
    const phase: SeasonPhase =
        d.phase === "open" || (d.phase === "handover" && accepted.includes(MUST_ACCEPT)) ? "open"
            : d.phase === "handover" ? "handover" : "closed";
    // الصلاحية تنتقل للاثنين مرة وحدة لحظة استلام العميد، مو قبل.
    return { phase, deans: phase === "open" ? INCOMING_NAMES : [OUTGOING_DEAN], accepted };
}

export async function getGovernance(fresh = false): Promise<Governance> {
    const cached = store.__governance;
    if (!fresh && cached && Date.now() - cached.at < TTL_MS) return cached.value;
    try {
        const snap = await governanceRef().get();
        const value = snap.exists ? parseGovernance(snap.data()) : START;
        store.__governance = { at: Date.now(), value };
        return value;
    } catch (e) {
        // تعطّل القراءة ما يفتح الموقع ولا يعطي أحد صلاحية: نستخدم آخر حالة معروفة.
        console.error("governance read failed", e);
        return cached?.value ?? { ...START, deans: [] };
    }
}

export function clearGovernanceCache() {
    store.__governance = null;
}
