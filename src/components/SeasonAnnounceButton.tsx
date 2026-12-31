"use client";

/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * الزر سأل كلود: "ليش ما أحد يشوفني غير شوكا؟"
 * قال: "لأنك VIP... أنا حتى المستخدم ما يشوف وش أفكر فيه 😂🕶️"
 */

import { useEffect, useState } from "react";
import { SEASON_NEWS } from "@/lib/season";
import s from "./SeasonFarewell.module.css";

function authHeaders(): Record<string, string> | null {
    try {
        const name = localStorage.getItem("king_user_name");
        const token = localStorage.getItem("king_user_token");
        // إخفاء للواجهة فقط؛ التحقق الحقيقي في السيرفر.
        if (name !== "شوكا" || !token) return null;
        return { "x-user-name": encodeURIComponent(name), "x-user-token": token };
    } catch {
        return null;
    }
}

/** يظهر للعميد فقط، وينتهي بعد أول إرسال ناجح. */
export default function SeasonAnnounceButton() {
    const [state, setState] = useState<"hidden" | "ready" | "sending" | "done">("hidden");
    const [message, setMessage] = useState("");

    useEffect(() => {
        const headers = authHeaders();
        if (!headers) return;
        let alive = true;
        fetch("/api/season/announce", { headers, cache: "no-store" })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => { if (alive && d && d.sent === false) setState("ready"); })
            .catch(() => {});
        return () => { alive = false; };
    }, []);

    const send = async () => {
        const headers = authHeaders();
        if (!headers || state !== "ready") return;
        setState("sending");
        setMessage("");
        try {
            const r = await fetch("/api/season/announce", { method: "POST", headers });
            const d = await r.json();
            if (d.sent) {
                setState("done");
                setMessage(d.sentCount
                    ? `انرسل الخبر. وصل: ${d.sentCount}${d.failedCount ? `، وما وصل: ${d.failedCount}` : ""}`
                    : d.error || "انرسل الخبر");
            } else {
                setState("ready");
                setMessage(d.error || "ما قدرنا نرسل، جرّب بعد شوي");
            }
        } catch {
            // انقطع الرد: ما ندري انرسل أو لا، والسيرفر يمنع التكرار لو انرسل.
            setState("ready");
            setMessage("انقطع الاتصال. جرّب مرة ثانية، وما راح يتكرر لو انرسل");
        }
    };

    if (state === "hidden") return null;
    return (
        <div className={s.announce}>
            {state !== "done" && (
                <>
                    <p className={s.preview}><strong>{SEASON_NEWS.title}</strong>{SEASON_NEWS.body}</p>
                    <button type="button" onClick={send} disabled={state === "sending"}>
                        {state === "sending" ? "يرسل..." : "أرسل الخبر للكل"}
                    </button>
                </>
            )}
            <p role="status">{message || (state === "done" ? "" : "يطلع لك أنت بس، ولمرة وحدة")}</p>
        </div>
    );
}
