/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * المحقق كلود دخل قاعدة البيانات وقال: "محد يطلع!"
 * الوثائق قالت: "إحنا أصلاً ما نتحرك" قال: "وهذا بالضبط اللي بتأكد منه 😂🕵️"
 */

import { adminDb } from "@/lib/firebase-admin";

/**
 * الموقع يكتب كل تقييم مرة وحدة ولا يعدّله أبداً. فأي تقييم تغيّر بعد ما انحفظ
 * تغيّر من برّا الموقع (لوحة Firebase أو مفتاح السيرفر) أو من استرجاع نسخة.
 * يكشف التعديل ووقته. ما يقدر يعرف مين سوّاه.
 */
export type RatingFlag = { who: string; outing: string; score: number | null; reasons: string[]; changedAt: number | null };
export type RatingsCheck = { total: number; imported: number; flags: RatingFlag[] };

const SLACK_MS = 3000;
const minuteOf = (ms: number) => Math.floor(ms / 60_000);

export async function checkRatings(): Promise<RatingsCheck> {
    const [ratings, weeks, submits] = await Promise.all([
        adminDb.collection("ratings").get(),
        adminDb.collection("weeks").get(),
        adminDb.collection("auditLog").where("action", "==", "submitRating").get(),
    ]);

    const weekById = new Map(weeks.docs.map((d) => [d.id, d.data() as { restaurant?: string; king?: string; absentees?: string[] }]));
    const outingOf = (id: string) => {
        const w = weekById.get(id);
        return w ? `${w.restaurant || "بدون مطعم"}${w.king ? ` (${w.king})` : ""}` : "أسبوع محذوف";
    };

    // تعديلات كثيرة بنفس الدقيقة = استرجاع نسخة، مو تلاعب بتقييم واحد.
    const perMinute = new Map<number, number>();
    const changed = (d: FirebaseFirestore.QueryDocumentSnapshot) => d.updateTime.toMillis() - d.createTime.toMillis() > SLACK_MS;
    ratings.docs.filter(changed).forEach((d) => {
        const m = minuteOf(d.updateTime.toMillis());
        perMinute.set(m, (perMinute.get(m) || 0) + 1);
    });

    const flags: RatingFlag[] = [];
    const seen = new Map<string, number>();
    let imported = 0;

    ratings.docs.forEach((d) => {
        const r = d.data() as { weekId?: string; userName?: string; score?: number; createdAt?: { toMillis?: () => number } };
        const who = String(r.userName || "بدون اسم");
        if (who === "System_Import") { imported++; return; }

        const weekId = String(r.weekId || "");
        const week = weekById.get(weekId);
        const score = Number(r.score);
        const reasons: string[] = [];
        const key = `${weekId}|${who}`;
        seen.set(key, (seen.get(key) || 0) + 1);

        if (changed(d)) {
            const batch = perMinute.get(minuteOf(d.updateTime.toMillis())) || 0;
            reasons.push(batch >= 5 ? `انكتب مرة ثانية مع ${batch} تقييم بنفس الدقيقة، والغالب استرجاع نسخة` : "تغيّر بعد ما انحفظ، ومن برّا الموقع");
        }
        const stamped = r.createdAt?.toMillis?.();
        if (typeof stamped === "number" && Math.abs(stamped - d.createTime.toMillis()) > 5 * 60_000) reasons.push("تاريخه ما يطابق وقت حفظه الفعلي");
        if (!Number.isInteger(score) || score < 1 || score > 5) reasons.push("رقمه برّا 1 إلى 5");
        if (week?.king === who) reasons.push("الملك مقيّم نفسه");
        if (week?.absentees?.includes(who)) reasons.push("مسجّل غايب عن الطلعة");
        if (seen.get(key)! > 1) reasons.push("له أكثر من تقييم لنفس الطلعة");

        if (reasons.length) {
            flags.push({ who, outing: outingOf(weekId), score: Number.isFinite(score) ? score : null, reasons, changedAt: changed(d) ? d.updateTime.toMillis() : null });
        }
    });

    // تقييم انرسل من الموقع وما عاد موجود، وأسبوعه للحين موجود.
    submits.docs.forEach((d) => {
        const e = d.data() as { actor?: string; weekId?: string; outcome?: string; at?: number };
        if (e.outcome !== "ok" || !e.actor || !e.weekId || !weekById.has(e.weekId)) return;
        if (!seen.has(`${e.weekId}|${e.actor}`)) {
            flags.push({ who: e.actor, outing: outingOf(e.weekId), score: null, reasons: ["أرسل تقييمه من الموقع والحين مو موجود"], changedAt: e.at ?? null });
        }
    });

    return { total: ratings.size, imported, flags };
}
