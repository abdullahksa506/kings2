/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "تقدر تحفظ كل شي صار؟"
 * قال: "أنا؟ أنسى وش كتبت قبل شوي! عشان كذا سوّيت سجل 😂📜"
 */

import { adminDb } from "@/lib/firebase-admin";
import { isCurrentSeason } from "@/lib/season";

/** سجل الموقع: مين سوّى وش ومتى. للكل بنفس الطريقة، وما ينحذف من الواجهة. */
export type AuditEntry = {
    id?: string;
    at: number;
    actor: string;
    action: string;
    text: string;
    outcome: "ok" | "denied";
    error?: string;
    device?: string;
    weekId?: string;
};

type Payload = Record<string, unknown>;
type Week = { restaurant?: string | null; king?: string | null } & Payload;

const str = (v: unknown, max = 60) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const show = (v: unknown) => (v === null || v === undefined || v === "" ? "فاضي" : String(v).slice(0, 60));

/** الإجراءات اللي تنكتب في السجل. القراءة العادية ما تنكتب. */
const LABELS: Record<string, (p: Payload, by: string, w: Week | null) => string> = {
    startNewWeek: (p) => (p.isRandom ? "بدأ أسبوع عشوائي" : `بدأ أسبوع جديد، ملكه ${show(p.kingName)}`),
    setCurrentCycle: (p) => `غيّر الدورة الحالية إلى ${show(p.currentCycle)}`,
    toggleAttendance: (p, by) => {
        const what = p.isAbsent ? "الاعتذار" : "الحضور";
        return p.userName === by ? `سجّل ${what}` : `سجّل ${what} نيابة عن ${show(p.userName)}`;
    },
    setWeekChoices: (p) => `اختار المطعم: ${show(p.restaurant)}، واليوم: ${show(p.day)}`,
    toggleDayVoting: (p) => (p.enabled ? "فتح تصويت اليوم" : "قفل تصويت اليوم"),
    submitDayVote: () => "صوّت على اليوم",
    applyDayVoteResult: () => "اعتمد نتيجة تصويت اليوم",
    startRestaurantVoting: () => "بدأ تصويت المطعم",
    submitRestaurantVote: () => "صوّت على المطعم",
    endRestaurantVoting: () => "أنهى تصويت المطعم",
    overrideRestaurantResult: (p) => `ألغى نتيجة التصويت وحط: ${show(p.restaurant)}`,
    cancelRestaurantVoting: () => "ألغى تصويت المطعم",
    secretlyChangeKing: (p, _by, w) => `غيّر الملك من ${show(w?.king)} إلى ${show(p.newKingName)}`,
    toggleRatingEnabled: (p) => (p.enabled ? "فتح التقييم" : "قفل التقييم"),
    completeWeek: () => "أنهى الأسبوع",
    uncompleteWeek: () => "رجّع الأسبوع جاري",
    resetCycleLeaderboard: (p) => `نقل الأسبوع للدورة ${show(p.newCycleNumber)}`,
    setWeekCycle: (p) => `نقل الأسبوع للدورة ${show(p.cycleNumber)}`,
    bulkSetWeekCycle: (p) => `نقل ${Array.isArray(p.weekIds) ? p.weekIds.length : 0} أسابيع للدورة ${show(p.cycleNumber)}`,
    updateWeekMeta: (p, _by, w) => {
        const names: Record<string, string> = {
            cycleNumber: "الدورة", weekNumber: "رقم الأسبوع", king: "الملك", isRandom: "عشوائي",
            status: "الحالة", restaurant: "المطعم", restaurantMapsUrl: "رابط الخريطة", day: "اليوم",
        };
        const u = (p.updates && typeof p.updates === "object" ? p.updates : {}) as Payload;
        const diff = Object.keys(u).filter((k) => names[k] && show(u[k]) !== show(w?.[k]))
            .map((k) => `${names[k]} من ${show(w?.[k])} إلى ${show(u[k])}`);
        return diff.length ? `عدّل ${diff.join("، ")}` : "حفظ الأسبوع بدون تغيير";
    },
    deleteWeekById: () => "حذف الأسبوع وتقييماته",
    deleteWeek: (p) => `حذف الأسبوع رقم ${show(p.weekNumber)} وتقييماته`,
    submitRating: () => "أرسل تقييمه",
    submitBathroomRating: (p) => `قيّم حمام ${show(p.bathroomName || p.restaurantName)}`,
    submitBathroomReview: (p) => `كتب ريفيو عن حمام ${show(p.label)}`,
    closeRatings: (p) => `قفل تقييم ${Array.isArray(p.weekIds) ? p.weekIds.length : 0} أسابيع`,
    listOpenRatings: () => "فتح لوحة التقييمات المفتوحة",
    setRecusedPairs: (p) => `عدّل أزواج التنحّي: ${Array.isArray(p.pairs) && p.pairs.length ? p.pairs.map((x) => (Array.isArray(x) ? x.join(" و") : "")).join("، ") : "ولا أحد"}`,
    setMaintenance: (p) => (p.active ? "شغّل وضع الصيانة" : "طفّى وضع الصيانة"),
    backupCreate: () => "حفظ نسخة من التقييمات",
    backupRestore: () => "رجّع التقييمات من نسخة محفوظة",
    backupDelete: () => "حذف نسخة محفوظة من التقييمات",
    importHistory: () => "استورد طلعات قديمة",
    mergeRestaurantNames: (p) => `وحّد أسماء مطاعم إلى ${show(p.toName)}`,
    setRestaurantLocation: (p) => `حدد موقع ${show(p.name)}`,
    deleteRestaurantLocation: (p) => `حذف موقع ${show(p.name)}`,
    changePassword: () => "غيّر كلمة مروره",
    resetPasswordWithCode: (p) => `استرجع حساب ${show(p.userName)} بكود`,
    requestPasswordReset: (p) => `طلب كود استرجاع لحساب ${show(p.userName)}`,
    register: (p) => `سجّل حساب جديد باسم ${show(p.name)}`,
    login: (p) => `سجّل دخول باسم ${show(p.name)}`,
    updateProfileCustomization: () => "عدّل ملفه الشخصي",
    startImpromptuMeetup: () => "بدأ لقاء مفاجئ",
    cancelImpromptuMeetup: () => "ألغى لقاء مفاجئ",
    // طلعة السبت سرّية: نسجّل إنه صار تعديل، بدون أسماء ولا تفاصيل.
    saturdaySetAccess: () => "عدّل إعدادات طلعة السبت",
    saturdaySetConstitution: () => "عدّل إعدادات طلعة السبت",
    saturdaySetNote: () => "عدّل إعدادات طلعة السبت",
    saturdaySetStatus: () => "عدّل إعدادات طلعة السبت",
    // محاولات لوحة العميد من غير العميد تطلع مرفوضة
    getAllUsers: () => "فتح بيانات الأعضاء",
    getUsersWithResetCodes: () => "فتح أكواد الاسترجاع",
    getPushSubscriptions: () => "فتح اشتراكات الإشعارات",
    getAuditLog: () => "فتح سجل الموقع",
    setConstitution: () => "عدّل الدستور",
    getConstitutionHistory: () => "فتح نسخ الدستور السابقة",
    checkRatings: () => "فحص سلامة التقييمات",
};

/** قراءات: تهمنا إذا انرفضت بس، عشان ما يمتلي السجل من فتح اللوحة. */
const READS = new Set(["listOpenRatings", "getAllUsers", "getUsersWithResetCodes", "getPushSubscriptions", "getAuditLog", "getConstitutionHistory"]);
const NOISE = /Too many requests/;

export function deviceOf(request: Request): string {
    const ua = request.headers.get("user-agent") || "";
    if (/iPhone|iPad/.test(ua)) return "آيفون";
    if (/Android/.test(ua)) return "أندرويد";
    if (/Windows/.test(ua)) return "ويندوز";
    if (/Macintosh/.test(ua)) return "ماك";
    return "برنامج غير معروف";
}

/** ينحسب قبل التنفيذ عشان نلقط القيم القديمة واسم الأسبوع قبل ما ينحذف. */
export async function describeAction(action: string, payload: unknown, actor: string): Promise<{ text: string; weekId?: string; archived?: boolean } | null> {
    const label = LABELS[action];
    if (!label) return null;
    const p = (payload && typeof payload === "object" ? payload : {}) as Payload;
    const weekId = str(p.weekId, 200);
    let week: Week | null = null;
    if (weekId && !weekId.includes("/")) {
        const snap = await adminDb.collection("weeks").doc(weekId).get().catch(() => null);
        week = snap?.exists ? (snap.data() as Week) : null;
    }
    const where = week ? ` · طلعة ${show(week.restaurant)}${week.king ? ` (${week.king})` : ""}` : "";
    return { text: label(p, actor, week) + where, ...(weekId ? { weekId } : {}), archived: !!week && !isCurrentSeason(week) };
}

// سقف للمرفوض: عضو يكرر نفس المحاولة ما يغرّق السجل.
const deniedSeen = new Map<string, { at: number; n: number }>();

export function shouldRecord(action: string, actor: string, outcome: "ok" | "denied", error?: string): boolean {
    if (outcome === "ok") return !READS.has(action);
    if (error && NOISE.test(error)) return false;
    const key = `${actor}:${action}`;
    const seen = deniedSeen.get(key);
    if (deniedSeen.size > 1000) deniedSeen.clear();
    if (!seen || Date.now() - seen.at > 60_000) {
        deniedSeen.set(key, { at: Date.now(), n: 1 });
        return true;
    }
    seen.n += 1;
    return seen.n <= 5;
}

/** ما يوقف الطلب الأصلي أبداً لو تعطّل السجل. */
export async function writeAudit(entry: Omit<AuditEntry, "at" | "id">): Promise<void> {
    try {
        const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined));
        await adminDb.collection("auditLog").add({ at: Date.now(), ...clean });
    } catch (e) {
        console.error("audit write failed", e);
    }
}

export async function readAudit(before?: number): Promise<AuditEntry[]> {
    let q = adminDb.collection("auditLog").orderBy("at", "desc");
    if (before && Number.isFinite(before)) q = q.where("at", "<", before);
    const snap = await q.limit(150).get();
    return snap.docs.map((d) => ({ id: d.id, ...(d.data() as AuditEntry) }));
}
