/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "ليش غيّرت طريقة الدخول؟"
 * قال: "لأن المفتاح القديم كان نفسه القفل... واحد ياخذ صورة ويدخل 😂🔑"
 */

import { createHash, randomBytes } from "node:crypto";
import { adminDb } from "@/lib/firebase-admin";

const LIFE_MS = 180 * 24 * 60 * 60 * 1000;
const idOf = (token: string) => createHash("sha256").update(token).digest("hex");
const sessionRef = (token: string) => adminDb.collection("sessions").doc(idOf(token));

/** رمز عشوائي لكل جهاز. نخزّن بصمته فقط، فقراءة القاعدة ما تكفي للدخول. */
export async function createSession(name: string): Promise<string> {
    const token = `s1_${randomBytes(32).toString("hex")}`;
    const now = Date.now();
    await sessionRef(token).set({ name, createdAt: now, expiresAt: now + LIFE_MS });
    return token;
}

export async function verifySession(name: unknown, token: unknown): Promise<boolean> {
    if (typeof name !== "string" || typeof token !== "string" || !name || !token.startsWith("s1_")) return false;
    const snap = await sessionRef(token).get();
    if (!snap.exists) return false;
    const d = snap.data() as { name?: string; expiresAt?: number; endedAt?: number };
    return d.name === name && !d.endedAt && Number(d.expiresAt) > Date.now();
}

/** يطلّع كل أجهزة العضو، ما عدا الجهاز الحالي إذا انعطى رمزه. */
export async function revokeSessions(name: string, keepToken?: string): Promise<void> {
    const keep = keepToken ? idOf(keepToken) : "";
    const snap = await adminDb.collection("sessions").where("name", "==", name).get();
    const endedAt = Date.now();
    await Promise.all(snap.docs.filter((d) => d.id !== keep).map((d) => d.ref.update({ endedAt })));
}
