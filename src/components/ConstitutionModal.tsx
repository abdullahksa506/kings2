"use client";

/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * العميد الجديد فتح الدستور وقال: "بعدّل مادة وحدة بس"
 * كلود قال: "هذا بالضبط كلام اللي قبلك، وشوف وصلنا لـ v12 😂📜✏️"
 */

import { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, ScrollText, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { services } from "@/lib/services";
import { cleanConstitution, DEFAULT_CONSTITUTION, type Article, type Constitution } from "@/lib/constitution";
import ConstitutionOriginal from "./ConstitutionOriginal";

type Draft = { title: string; articles: (Article & { key: number })[]; rev: number };
let nextKey = 1;
const toDraft = (c: Constitution, rev = c.rev): Draft => ({ title: c.title, rev, articles: c.articles.map((a) => ({ ...a, key: nextKey++ })) });
const field = "w-full rounded-xl border border-slate-600 bg-slate-950 px-3 py-2.5 text-base text-slate-100 focus:border-amber-400 focus:outline-none";
const button = "rounded-xl px-4 py-2.5 text-sm font-bold disabled:opacity-50";

export default function ConstitutionModal({ isOpen, onClose, canEdit = false, startEditing = false }: { isOpen: boolean; onClose: () => void; canEdit?: boolean; startEditing?: boolean }) {
    const [saved, setSaved] = useState<Constitution | null>(null);
    const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
    const [draft, setDraft] = useState<Draft | null>(null);
    const [dirty, setDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [history, setHistory] = useState<Constitution[] | null>(null);

    // كل فتحة تقرا آخر نسخة محفوظة.
    useEffect(() => {
        if (!isOpen) return;
        let alive = true;
        services.getConstitution()
            .then((c) => {
                if (!alive) return;
                setSaved(c);
                setState("ready");
                if (canEdit && startEditing) setDraft((d) => d ?? toDraft(c || DEFAULT_CONSTITUTION));
            })
            .catch(() => { if (alive) setState("failed"); });
        return () => { alive = false; };
    }, [isOpen, canEdit, startEditing]);

    if (!isOpen) return null;

    const change = (fn: (d: Draft) => Draft) => { setDirty(true); setDraft((d) => (d ? fn(d) : d)); };
    const edit = (key: number, patch: Partial<Article>) => change((d) => ({ ...d, articles: d.articles.map((a) => (a.key === key ? { ...a, ...patch } : a)) }));
    const move = (i: number, by: number) => change((d) => {
        const next = [...d.articles];
        [next[i], next[i + by]] = [next[i + by], next[i]];
        return { ...d, articles: next };
    });
    const leaveEdit = () => {
        if (dirty && !window.confirm("فيه تعديلات ما انحفظت. تطلع بدون حفظ؟")) return false;
        setDraft(null);
        setDirty(false);
        setHistory(null);
        return true;
    };
    const close = () => { if (!draft || leaveEdit()) onClose(); };

    const save = async () => {
        if (!draft) return;
        setBusy(true);
        try {
            const next = cleanConstitution(draft);
            const { rev } = await services.saveConstitution({ ...next, rev: draft.rev });
            setSaved({ ...next, rev });
            setDraft(null);
            setDirty(false);
            setHistory(null);
            toast.success("انحفظ الدستور، والكل يشوفه الحين");
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "ما انحفظ، جرّب مرة ثانية");
        } finally {
            setBusy(false);
        }
    };

    const loadHistory = async () => {
        setBusy(true);
        try {
            setHistory(await services.getConstitutionHistory());
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "تعذّر تحميل النسخ");
        } finally {
            setBusy(false);
        }
    };
    const restore = (c: Constitution) => {
        if (dirty && !window.confirm("بتنحط النسخة القديمة مكان اللي تكتبه الحين. تكمل؟")) return;
        setDirty(true);
        setDraft((d) => (d ? toDraft(c, d.rev) : d));
        toast.info("انفتحت النسخة للتعديل. ما تتغير عند الكل إلا لما تحفظ");
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md sm:p-6" role="dialog" aria-modal="true" aria-label="الدستور">
            <div className="relative flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700/50 bg-slate-900 shadow-2xl">
                <div className="flex items-center justify-between gap-3 border-b border-slate-800 p-5 sm:p-6">
                    <h2 className="flex min-w-0 items-center gap-3 text-xl font-bold text-amber-500 sm:text-2xl">
                        <ScrollText className="h-6 w-6 shrink-0" />
                        {draft ? "تحرير الدستور" : (saved || DEFAULT_CONSTITUTION).title}
                    </h2>
                        <button type="button" onClick={close} aria-label="إغلاق الدستور" className="shrink-0 rounded-full bg-slate-800 p-2.5 text-slate-300 hover:bg-slate-700">
                            <X className="h-5 w-5" />
                        </button>
                </div>

                <div className="flex-1 space-y-5 overflow-y-auto p-4 text-sm leading-relaxed text-slate-300 sm:p-8 sm:text-base">
                    {draft ? (
                        <>
                            <p className="text-slate-400">كل سطر في النص يصير بند لحاله. ولو كتبت «كلمة: شرح»، الكلمة تطلع بخط عريض.</p>
                            <label className="block space-y-1.5"><span className="font-bold text-slate-200">عنوان الدستور</span>
                                <input className={field} maxLength={120} value={draft.title} onChange={(e) => change((d) => ({ ...d, title: e.target.value }))} />
                            </label>
                            {draft.articles.map((a, i) => (
                                <fieldset key={a.key} className="space-y-2.5 rounded-xl border border-slate-700 p-3 sm:p-4">
                                    <legend className="px-2 text-xs text-slate-400">{i + 1} من {draft.articles.length}</legend>
                                    <input className={`${field} font-bold`} maxLength={160} aria-label={`عنوان المادة ${i + 1}`} placeholder="عنوان المادة" value={a.title} onChange={(e) => edit(a.key, { title: e.target.value })} />
                                    <textarea className={field} maxLength={5000} rows={Math.min(12, Math.max(4, a.body.split("\n").length * 2))} aria-label={`نص المادة ${i + 1}`} placeholder="نص المادة" value={a.body} onChange={(e) => edit(a.key, { body: e.target.value })} />
                                    <div className="flex gap-2">
                                        <button type="button" aria-label="قدّم المادة" disabled={i === 0} onClick={() => move(i, -1)} className={`${button} bg-slate-800`}><ArrowUp className="h-4 w-4" /></button>
                                        <button type="button" aria-label="أخّر المادة" disabled={i === draft.articles.length - 1} onClick={() => move(i, 1)} className={`${button} bg-slate-800`}><ArrowDown className="h-4 w-4" /></button>
                                        <button type="button" onClick={() => change((d) => ({ ...d, articles: d.articles.filter((x) => x.key !== a.key) }))} className={`${button} ms-auto flex items-center gap-1.5 bg-rose-500/20 text-rose-300`}><Trash2 className="h-4 w-4" /> شيل المادة</button>
                                    </div>
                                </fieldset>
                            ))}
                            <button type="button" onClick={() => change((d) => ({ ...d, articles: [...d.articles, { title: "", body: "", key: nextKey++ }] }))} className={`${button} flex w-full items-center justify-center gap-2 border border-dashed border-slate-500 text-slate-200`}>
                                <Plus className="h-4 w-4" /> أضف مادة
                            </button>
                            {history === null ? (
                                <button type="button" disabled={busy} onClick={loadHistory} className={`${button} bg-slate-800 text-slate-200`}>النسخ السابقة</button>
                            ) : (
                                <ul className="space-y-2">
                                    {[...history, DEFAULT_CONSTITUTION].map((h) => (
                                        <li key={h.rev} className="flex items-center justify-between gap-3 rounded-xl bg-slate-800 p-3">
                                            <span className="min-w-0">{h.title}{h.updatedAt ? ` · ${h.updatedBy}، ${new Date(h.updatedAt).toLocaleString("ar-SA-u-ca-gregory-nu-latn", { dateStyle: "medium", timeStyle: "short" })}` : " · الأصلي"}</span>
                                            <button type="button" onClick={() => restore(h)} className={`${button} shrink-0 bg-slate-700`}>افتحها</button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </>
                    ) : state === "loading" ? (
                        <p className="py-10 text-center text-slate-400">يفتح الدستور...</p>
                    ) : state === "failed" ? (
                        <p className="py-10 text-center text-rose-300">ما قدرنا نحمّل الدستور. اقفله وافتحه مرة ثانية.</p>
                    ) : !saved ? (
                        <ConstitutionOriginal />
                    ) : (
                        saved.articles.map((a, i) => (
                            <section key={i} className="space-y-3 rounded-xl border border-amber-500/20 bg-amber-900/10 p-4 sm:p-5">
                                <h3 className="text-base font-bold leading-snug text-amber-500 sm:text-lg">{a.title}</h3>
                                {a.body.split("\n").filter((l) => l.trim()).map((line, k) => {
                                    const m = /^([^:：]{2,40}):\s+(.+)$/.exec(line.trim());
                                    return <p key={k} className="break-words">{m ? <><strong className="text-amber-300">{m[1]}:</strong> {m[2]}</> : line}</p>;
                                })}
                            </section>
                        ))
                    )}
                </div>

                <div className="flex justify-end gap-3 border-t border-slate-800 bg-slate-900/80 p-4 sm:p-5">
                    {draft ? (
                        <>
                            <button type="button" disabled={busy} onClick={leaveEdit} className={`${button} bg-slate-800 text-slate-200`}>إلغاء</button>
                            <button type="button" disabled={busy || !dirty} onClick={save} className={`${button} bg-amber-500 text-slate-950`}>{busy ? "لحظة..." : "احفظ للكل"}</button>
                        </>
                    ) : (
                        <>
                            {canEdit && state === "ready" && (
                                <button type="button" onClick={() => setDraft(toDraft(saved || DEFAULT_CONSTITUTION))} className={`${button} flex items-center gap-1.5 bg-amber-500 text-slate-950`}>
                                    <Pencil className="h-4 w-4" /> تحرير الدستور
                                </button>
                            )}
                            <button type="button" onClick={close} className="rounded-xl bg-slate-800 px-6 py-2.5 font-medium text-slate-200 hover:bg-slate-700">فهمت الدستور</button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
