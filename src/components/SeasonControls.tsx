"use client";

/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * زر التسليم سأل كلود: "وش أسوي إذا ضغطني شوكا؟"
 * قال: "ابكِ شوي، بعدها أرسل إشعار لخالد وطلال 😂🥲🔔"
 */

import { useCallback, useEffect, useState } from "react";
import SeasonAnnounceButton from "./SeasonAnnounceButton";
import s from "./SeasonFarewell.module.css";

type Status = { phase: "closed" | "handover" | "open"; accepted: string[]; me: string | null };
type Check = { total: number; imported: number; flags: { who: string; outing: string; score: number | null; reasons: string[]; changedAt: number | null }[] };

const OUTGOING = "شوكا";
const INCOMING: Record<string, string> = { "خالد": "العميد", "طلال": "نائب العميد" };
const MUST_ACCEPT = "خالد"; // استلامه لحاله يفتح الموقع
const INSIDERS = [OUTGOING, ...Object.keys(INCOMING)];

function stored() {
    try {
        return { name: localStorage.getItem("king_user_name") || "", token: localStorage.getItem("king_user_token") || "" };
    } catch {
        return { name: "", token: "" };
    }
}

async function call(path: string, init: RequestInit = {}) {
    const { name, token } = stored();
    const res = await fetch(path, {
        ...init,
        cache: "no-store",
        headers: { "Content-Type": "application/json", ...(name && token ? { "x-user-name": encodeURIComponent(name), "x-user-token": token } : {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "صار خطأ، جرّب مرة ثانية");
    return data;
}

async function rpc(action: string, payload: unknown = {}) {
    const data = await call("/api/rpc", { method: "POST", body: JSON.stringify({ action, payload, auth: stored() }) });
    return data.result;
}

const message = (e: unknown) => (e instanceof Error ? e.message : "صار خطأ، جرّب مرة ثانية");

/** أدوات صفحة الختام: التسليم لشوكا، والاستلام لخالد وطلال. الباقين ما يطلع لهم شي. */
export default function SeasonControls() {
    const [status, setStatus] = useState<Status | null>(null);
    const [loginOpen, setLoginOpen] = useState(false);
    const [who, setWho] = useState("");

    const refresh = useCallback(async () => {
        try {
            const next = (await call("/api/season/handover")) as Status;
            if (next.phase === "open") { window.location.replace("/"); return; }
            setStatus(next);
            if (!next.me) setWho((w) => w || (INSIDERS.includes(stored().name) ? stored().name : ""));
        } catch { /* الصفحة تكمل عادي بدون الأدوات */ }
    }, []);

    // يتابع الحالة عشان الصفحة تنفتح لحالها أول ما يستلم خالد.
    useEffect(() => {
        const first = setTimeout(refresh, 0);
        const timer = setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 20000);
        document.addEventListener("visibilitychange", refresh);
        return () => { clearTimeout(first); clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
    }, [refresh]);

    if (!status) return null;
    const { me, phase, accepted } = status;

    if (!me) {
        // العضو العادي يشوف الصفحة بس. الدخول ينفتح لحاله للي جهازه محفوظ باسمه من الثلاثة.
        if (!loginOpen && !who) return <button type="button" className={s.quiet} onClick={() => setLoginOpen(true)}>دخول العميد ونائبه</button>;
        return <Login name={who} onDone={refresh} />;
    }
    if (me === OUTGOING) return <Outgoing phase={phase} accepted={accepted} onChange={refresh} />;
    if (me in INCOMING && phase === "handover") return <Accept me={me} accepted={accepted} onChange={refresh} />;
    return null;
}

function Login({ name, onDone }: { name: string; onDone: () => void }) {
    const [who, setWho] = useState(name);
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setNote("");
        try {
            const r = await rpc("login", { name: who, password });
            localStorage.setItem("king_user_name", who);
            localStorage.setItem("king_user_token", r.token);
            onDone();
        } catch (err) {
            setNote(message(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className={s.panel} onSubmit={submit}>
            <h3>{name ? `أكد إنك ${name}` : "دخول العميد ونائبه"}</h3>
            {!name && (
                <div className={s.pick} role="group" aria-label="مين أنت؟">
                    {INSIDERS.map((n) => <button type="button" key={n} aria-pressed={who === n} onClick={() => setWho(n)}>{n}</button>)}
                </div>
            )}
            <label htmlFor="season-password">كلمة المرور</label>
            <input id="season-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button type="submit" disabled={busy || !who}>{busy ? "لحظة..." : "دخول"}</button>
            <p role="status">{note || "غيّرنا طريقة الدخول عشان الأمان، فتحتاج تدخل مرة وحدة من جديد."}</p>
        </form>
    );
}

function Outgoing({ phase, accepted, onChange }: { phase: Status["phase"]; accepted: string[]; onChange: () => void }) {
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");

    const send = async (op: "offer" | "cancel") => {
        setBusy(true);
        setNote("");
        try {
            const r = await call("/api/season/handover", { method: "POST", body: JSON.stringify({ op }) });
            if (op === "offer") {
                const missed = Object.keys(INCOMING).filter((n) => !r.reached.includes(n));
                setNote(missed.length ? `ما وصل الإشعار لـ ${missed.join(" و")}. كلّمهم يفتحون الموقع` : "وصل الإشعار لخالد وطلال");
            }
            onChange();
        } catch (e) {
            setNote(message(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <div className={s.panel}>
                {phase === "closed" ? (
                    <>
                        <h3>تسليم المنصب</h3>
                        <p>يجي خالد وطلال إشعار. لما يستلم خالد ينفتح الموقع للكل، وتنتقل الصلاحيات له ولطلال، وترجع أنت عضو عادي.</p>
                        <button type="button" disabled={busy} onClick={() => send("offer")}>{busy ? "لحظة..." : "سلّم المنصب لخالد وطلال"}</button>
                    </>
                ) : (
                    <>
                        <h3>بانتظار الاستلام</h3>
                        <ul>{Object.keys(INCOMING).map((n) => <li key={n}>{n}: {accepted.includes(n) ? "استلم" : n === MUST_ACCEPT ? "ما استلم بعد، والموقع ينتظره" : "مو لازم يستلم، صلاحياته تجي مع خالد"}</li>)}</ul>
                        <button type="button" disabled={busy} onClick={() => send("cancel")}>{busy ? "لحظة..." : "تراجع عن التسليم"}</button>
                    </>
                )}
                <p role="status">{note}</p>
            </div>
            <RatingsCheck />
            <SeasonAnnounceButton />
        </>
    );
}

function Accept({ me, accepted, onChange }: { me: string; accepted: string[]; onChange: () => void }) {
    const [password, setPassword] = useState("");
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");

    if (accepted.includes(me)) {
        return <div className={s.panel}><h3>استلمت منصب {INCOMING[me]}</h3><p role="status">باقي {MUST_ACCEPT} يستلم، وينفتح الموقع لحاله.</p></div>;
    }

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        setNote("");
        try {
            await call("/api/season/handover", { method: "POST", body: JSON.stringify({ op: "accept", newPassword: password }) });
            onChange();
        } catch (err) {
            setNote(message(err));
        } finally {
            setBusy(false);
        }
    };

    return (
        <form className={s.panel} onSubmit={submit}>
            <h3>مبروك يا {me}، صرت {INCOMING[me]}</h3>
            <p>اختر كلمة مرور جديدة لحسابك، لأن القديمة ممكن تكون انكشفت.</p>
            <input type="text" autoComplete="username" value={me} readOnly hidden />
            <label htmlFor="season-new-password">كلمة المرور الجديدة (8 أحرف أو أكثر)</label>
            <input id="season-new-password" type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} required />
            <button type="submit" disabled={busy}>{busy ? "لحظة..." : "استلام المسؤوليات"}</button>
            <p role="status">{note}</p>
        </form>
    );
}

function RatingsCheck() {
    const [result, setResult] = useState<Check | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");

    const run = async () => {
        setBusy(true);
        setNote("");
        try {
            setResult((await rpc("checkRatings")) as Check);
        } catch (e) {
            setNote(message(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className={s.panel}>
            <h3>فحص التقييمات</h3>
            <p>يكشف أي تقييم تغيّر من برّا الموقع بعد ما انحفظ.</p>
            <button type="button" disabled={busy} onClick={run}>{busy ? "يفحص..." : "افحص الحين"}</button>
            {result && <RatingsCheckResult result={result} />}
            <p role="status">{note}</p>
        </div>
    );
}

export function RatingsCheckResult({ result }: { result: Check }) {
    const { total, imported, flags } = result;
    if (!flags.length) return <p>سليم: {total - imported} تقييم، وما فيه ولا واحد عليه ملاحظة.</p>;
    return (
        <>
            <p>{flags.length} من {total - imported} عليها ملاحظة:</p>
            <ul>
                {flags.map((f, i) => (
                    <li key={i}>
                        <strong>{f.who} · {f.outing}{f.score !== null ? ` · ${f.score}` : ""}</strong>{" "}
                        {f.reasons.join("، ")}
                        {f.changedAt ? ` (${new Date(f.changedAt).toLocaleString("ar-SA-u-ca-gregory-nu-latn", { dateStyle: "medium", timeStyle: "short" })})` : ""}
                    </li>
                ))}
            </ul>
        </>
    );
}
