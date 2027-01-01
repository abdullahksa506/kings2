"use client";

/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * كلود حط لخالد مهمة وحدة بس
 * قال خالد: "وبعدها؟" قال: "بعدها تكتشف إن العمادة كلها مهام 😂📋👑"
 */

import { useEffect, useState } from "react";
import { ScrollText } from "lucide-react";
import { services } from "@/lib/services";

/** مهمة خالد الأولى: يحدّث الدستور. تختفي أول ما ينحفظ دستور جديد. */
export default function DeanTaskCard({ editorOpen, onStart }: { editorOpen: boolean; onStart: () => void }) {
    const [pending, setPending] = useState(false);

    // تنفحص عند الفتح، وبعد كل مرة ينقفل فيها المحرر.
    useEffect(() => {
        if (editorOpen) return;
        let alive = true;
        services.getConstitution()
            .then((c) => { if (alive) setPending(!c); })
            .catch(() => { /* ما نعرض مهمة إذا ما تأكدنا */ });
        return () => { alive = false; };
    }, [editorOpen]);

    if (!pending) return null;
    return (
        <section className="mb-8 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5 text-right" aria-label="مهمة العميد">
            <h2 className="flex items-center gap-2 text-lg font-bold text-amber-300">
                <ScrollText className="h-5 w-5 shrink-0" /> مهمتك يا عميد: حدّث الدستور
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-slate-300">
                الدستور للحين حق 2026 ومكتوب فيه إن شوكا العميد. عدّله لسنة 2027، والمهمة تختفي لما تحفظه.
            </p>
            <button type="button" onClick={onStart} className="mt-4 w-full rounded-xl bg-amber-500 px-5 py-3 font-bold text-slate-950 hover:bg-amber-400 sm:w-auto">
                ابدأ التحرير
            </button>
        </section>
    );
}
