/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * كلمة المرور قالت لكلود: "أنا مشفّرة SHA-256!"
 * قال: "يا حبيبتي بدون ملح؟ حتى الكبسة ما تنأكل كذا 😂🧂"
 */

import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

function derive(password: string, salt: Buffer): Promise<Buffer> {
    return new Promise((ok, bad) => scrypt(password, salt, 32, (e, key) => (e ? bad(e) : ok(key))));
}

const sha256 = (v: string) => createHash("sha256").update(v).digest();

/** كلمات المرور القديمة (بصمة بدون ملح) تترقى تلقائياً مع أول دخول ناجح. */
export const needsUpgrade = (stored: string) => !stored.startsWith("scrypt$");

export async function hashPassword(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(password, salt);
    return ["scrypt", salt.toString("hex"), key.toString("hex")].join("$");
}

/** يقبل كلمة المرور نفسها فقط. البصمة المخزنة ما تنقبل أبداً كأنها كلمة مرور. */
export async function verifyPassword(stored: unknown, input: unknown): Promise<boolean> {
    if (typeof stored !== "string" || typeof input !== "string" || !stored || !input) return false;
    let expected: Buffer;
    let actual: Buffer;
    if (stored.startsWith("scrypt$")) {
        const [, salt, key] = stored.split("$");
        if (!salt || !key) return false;
        expected = Buffer.from(key, "hex");
        actual = await derive(input, Buffer.from(salt, "hex"));
    } else {
        expected = /^[a-f0-9]{64}$/i.test(stored) ? Buffer.from(stored, "hex") : sha256(stored);
        actual = sha256(input);
    }
    return expected.length === actual.length && timingSafeEqual(expected, actual);
}
