/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "كيف تقفل موقع كامل بدون ما تحذف سطر؟"
 * قال: "كلمة وحدة: true... أغلى أربع حروف كتبتها هالسنة 😂🔐"
 */

/**
 * 🏁 صفحة ختام السنة تطلع لكل الروابط لين يستلم خالد وطلال المنصب، وبعدها ينفتح الموقع لحاله
 * (الحالة في Firestore: governance/state). ما ينحذف شي من البيانات أو الصفحات.
 *
 * false = يلغي الصفحة تماماً بغض النظر عن الاستلام.
 */
export const SEASON_CLOSED: boolean = true;

/** نص الإشعار الوحيد اللي يرسله العميد من صفحة الختام. */
export const SEASON_NEWS = {
    title: "👑 خالد العميد الجديد",
    body: "انتهى دستور 2026 برئاسة شوكا. من السنة الجاية خالد العميد، وطلال نائبه. مبروك علينا!",
};

/**
 * 📅 سنة الموقع. كل أسبوع سنته من تاريخ إنشائه بتوقيت الرياض، فالسنة الجديدة تبدأ من الصفر
 * بدون حذف ولا نقل: أسابيع 2026 وتقييماتها محفوظة مثل ما هي، بس ما تنعرض ولا تنحسب ولا تتعدل.
 */
export const SEASON_YEAR = 2027;
const SEASON_START_MS = Date.UTC(SEASON_YEAR, 0, 1) - 3 * 60 * 60 * 1000;

export function isCurrentSeason(week: unknown): boolean {
    const at = (week as { createdAt?: { toMillis?: () => number } } | null)?.createdAt?.toMillis?.();
    return typeof at === "number" && at >= SEASON_START_MS;
}

/** رقم الدورة المحفوظ يخص سنته. سنة جديدة = الدورة 1. */
export function cycleFromConfig(config: unknown): number {
    const c = (config || {}) as { currentCycle?: unknown; cycleSeason?: unknown };
    const n = Number(c.currentCycle);
    return c.cycleSeason === SEASON_YEAR && Number.isInteger(n) && n > 0 ? n : 1;
}
