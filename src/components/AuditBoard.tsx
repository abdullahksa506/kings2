"use client";

/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * السجل قال لكلود: "أنا أشوف كل شي"
 * قال: "وأنا بعد... بس أنا أنسى، وأنت تفضح 😂📟"
 */

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ScrollText, SearchCheck } from "lucide-react";
import { invokeRpc, VALID_NAMES } from "@/lib/services";
import { RatingsCheckResult } from "@/components/SeasonControls";
import type { AuditEntry } from "@/lib/audit.server";
import type { RatingsCheck } from "@/lib/ratingsAudit.server";

const TINT: Record<string, string> = {
    "خالد": "text-blue-300", "طلال": "text-emerald-300", "شوكا": "text-violet-300",
    "حكير": "text-rose-300", "هشام": "text-orange-300", "نواف": "text-teal-300",
};
const DENIED = "محاولات مرفوضة";
const LOCALE = "ar-SA-u-ca-gregory-nu-latn";
const dayOf = (ms: number) => new Date(ms).toLocaleDateString(LOCALE, { weekday: "long", day: "numeric", month: "long" });
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString(LOCALE, { hour: "2-digit", minute: "2-digit" });
const errorText = (e: unknown) => (e instanceof Error ? e.message : "تعذّر التحميل");

/** 📜 سجل الموقع: كل تعديل ومين سوّاه، مثل شات الأوامر. للعميد ونائبه فقط (السيرفر يتحقق). */
export default function AuditBoard() {
    const [rows, setRows] = useState<AuditEntry[]>([]);
    const [filter, setFilter] = useState("الكل");
    const [more, setMore] = useState(false);
    const [busy, setBusy] = useState(true);
    const [note, setNote] = useState("");
    const [check, setCheck] = useState<RatingsCheck | null>(null);
    const [checking, setChecking] = useState(false);

    const load = useCallback(async (before?: number) => {
        setBusy(true);
        try {
            const next = (await invokeRpc("getAuditLog", { before })) as AuditEntry[];
            setMore(next.length === 150);
            // التحديث الدوري ما يمسح الأقدم اللي انفتح من قبل
            setRows((old) => {
                const byId = new Map([...old, ...next].map((r) => [r.id, r]));
                return [...byId.values()].sort((a, b) => b.at - a.at);
            });
            setNote("");
        } catch (e) {
            setNote(errorText(e));
        } finally {
            setBusy(false);
        }
    }, []);

    useEffect(() => {
        const tick = () => { if (document.visibilityState === "visible") load(); };
        const first = setTimeout(load, 0);
        const timer = setInterval(tick, 30000);
        document.addEventListener("visibilitychange", tick);
        return () => { clearTimeout(first); clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
    }, [load]);

    const runCheck = async () => {
        setChecking(true);
        try {
            setCheck((await invokeRpc("checkRatings")) as RatingsCheck);
        } catch (e) {
            setNote(errorText(e));
        } finally {
            setChecking(false);
        }
    };

    const shown = rows.filter((r) => filter === "الكل" || (filter === DENIED ? r.outcome === "denied" : r.actor === filter));

    return (
        <section className="mb-6 rounded-3xl border border-slate-700 bg-slate-950 p-4 text-right" aria-label="سجل الموقع">
            <div className="mb-3 flex items-center gap-2">
                <ScrollText className="h-5 w-5 text-emerald-400" />
                <h3 className="flex-1 text-base font-bold text-slate-100">سجل الموقع</h3>
                <button type="button" onClick={() => load()} disabled={busy} aria-label="تحديث السجل" className="rounded-lg border border-slate-700 p-2.5 text-slate-300 disabled:opacity-50">
                    <RefreshCw className={`h-4 w-4 ${busy ? "animate-spin" : ""}`} />
                </button>
            </div>

            <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
                {["الكل", DENIED, ...VALID_NAMES].map((n) => (
                    <button key={n} type="button" onClick={() => setFilter(n)} aria-pressed={filter === n}
                        className={`shrink-0 rounded-lg border px-3 py-2 text-xs font-bold ${filter === n ? "border-emerald-500 bg-emerald-500/20 text-emerald-200" : "border-slate-700 text-slate-300"}`}>
                        {n}
                    </button>
                ))}
            </div>

            <ol className="max-h-96 space-y-1.5 overflow-y-auto rounded-2xl border border-slate-800 bg-black/40 p-3 text-sm">
                {shown.map((r, i) => (
                    <li key={r.id}>
                        {(i === 0 || dayOf(shown[i - 1].at) !== dayOf(r.at)) && <p className="py-2 text-center text-xs text-slate-400">{dayOf(r.at)}</p>}
                        <div className={`rounded-xl px-3 py-2 ${r.outcome === "denied" ? "bg-rose-500/15" : "bg-slate-900"}`}>
                            <p className="leading-relaxed text-slate-100">
                                <span className={`font-bold ${TINT[r.actor] || "text-slate-300"}`}>{r.actor}</span>{" "}
                                {r.outcome === "denied" && <span className="font-bold text-rose-300">حاول وانرفض: </span>}
                                {r.text}
                            </p>
                            <p className="text-xs text-slate-400">{timeOf(r.at)}{r.device ? ` · ${r.device}` : ""}{r.error ? ` · ${r.error}` : ""}</p>
                        </div>
                    </li>
                ))}
                {!shown.length && !busy && <li className="py-6 text-center text-slate-400">{rows.length ? "ما فيه شي بهذا الفلتر" : "السجل فاضي. أول تعديل بيطلع هنا"}</li>}
            </ol>

            <div className="mt-3 flex flex-wrap gap-2">
                {more && <button type="button" disabled={busy} onClick={() => load(rows[rows.length - 1]?.at)} className="rounded-xl border border-slate-700 px-4 py-2.5 text-sm text-slate-200 disabled:opacity-50">أقدم</button>}
                <button type="button" onClick={runCheck} disabled={checking} className="flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white disabled:opacity-50">
                    <SearchCheck className="h-4 w-4" /> {checking ? "يفحص..." : "افحص التقييمات"}
                </button>
            </div>
            {check && <div className="mt-3 space-y-2 rounded-2xl border border-slate-800 p-3 text-sm leading-relaxed text-slate-200"><RatingsCheckResult result={check} /></div>}
            <p role="status" className="mt-2 text-sm text-rose-300">{note}</p>
        </section>
    );
}
