/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * كلود مثّل دور هشام في الاختبار، وانرفض ١٠ مرات
 * قال: "الحين فهمت شعور اللي يطلب إجازة 😂🚫"
 *
 * اختبار كامل للتسليم والجلسات والسجل على محاكي Firestore (ما يلمس البيانات الحقيقية):
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8787 BASE=http://localhost:3111 node tests/handover-e2e.cjs
 */
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("يشتغل على المحاكي فقط");
const admin = require("firebase-admin");
admin.initializeApp({ projectId: "demo-kings" });
const db = admin.firestore();
const BASE = process.env.BASE || "http://localhost:3111";
const sha = (v) => createHash("sha256").update(v).digest("hex");
const TS = admin.firestore.Timestamp;
const NAMES = ["خالد", "طلال", "شوكا", "حكير", "هشام", "نواف"];
const tokens = {};

const rpc = async (action, payload = {}, name, token = tokens[name]) => {
    const r = await fetch(`${BASE}/api/rpc`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, payload, auth: { name, token } }) });
    return { status: r.status, ...(await r.json()) };
};
const route = async (path, body, name, token = tokens[name]) => {
    const r = await fetch(BASE + path, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", ...(name ? { "x-user-name": encodeURIComponent(name), "x-user-token": token } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, ...(await r.json()) };
};
const login = async (name, password = `old-${name}`) => {
    const r = await rpc("login", { name, password });
    if (r.status === 200) tokens[name] = r.result.token;
    return r;
};
const page = async () => (await (await fetch(BASE)).text()).includes("خلصنا سنة 2026");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (label) => console.log("ok  " + label);

(async () => {
    for (const n of NAMES) await db.collection("users").doc(n).set({ name: n, registered: true, role: n === "شوكا" ? "dean" : "user", password: sha(`old-${n}`) });
    await db.collection("weeks").doc("w1").set({ king: "خالد", restaurant: "كوجة", status: "completed", cycleNumber: 7, weekNumber: 1, ratingEnabled: false, absentees: [], responded: NAMES, createdAt: TS.now() });
    await db.collection("weeks").doc("w2").set({ king: "نواف", restaurant: "بوليفارد", status: "completed", cycleNumber: 7, weekNumber: 2, ratingEnabled: true, absentees: [], responded: NAMES, createdAt: TS.now() });
    for (const [n, s] of [["طلال", 4], ["شوكا", 5], ["هشام", 2]]) await db.collection("ratings").doc(`w1_${n}`).set({ weekId: "w1", userName: n, score: s, createdAt: TS.now() });

    await wait(5500); // السيرفر يحفظ حالة الموسم ٥ ثواني

    // سنة 2026 محفوظة: أسبوع مفتوح تقييمه، وأسبوع جاري، ودورة 7
    const OLD = TS.fromMillis(Date.parse("2026-12-26T10:00:00Z"));
    await db.collection("weeks").doc("old1").set({ king: "حكير", restaurant: "ميازو", status: "completed", cycleNumber: 7, weekNumber: 9, ratingEnabled: true, absentees: [], responded: NAMES, createdAt: OLD });
    await db.collection("weeks").doc("old2").set({ king: null, isRandom: true, restaurant: null, status: "pending", cycleNumber: 7, weekNumber: 10, ratingEnabled: false, absentees: [], responded: [], createdAt: OLD });
    await db.collection("ratings").doc("old1_هشام").set({ weekId: "old1", userName: "هشام", score: 1, createdAt: TS.now() });
    await db.collection("appConfig").doc("main").set({ currentCycle: 7 });

    // الثغرة القديمة: بصمة كلمة المرور كانت تكفي للدخول
    assert.equal((await rpc("getRatingsData", {}, "شوكا", sha("old-شوكا"))).status, 401);
    assert.equal((await rpc("login", { name: "شوكا", password: sha("old-شوكا") })).status, 500);
    ok("بصمة كلمة المرور ما عادت تدخّل أحد");

    for (const n of ["شوكا", "خالد", "طلال", "هشام"]) assert.equal((await login(n)).status, 200);
    assert.match((await db.collection("users").doc("هشام").get()).data().password, /^scrypt\$/);
    assert.equal((await login("هشام")).status, 200);
    assert.equal((await rpc("validateSession", {}, "شوكا")).result.profile.role, "dean");
    ok("الدخول بكلمة المرور شغال، وتترقى للتشفير الأقوى");

    // الموقع مقفل
    assert.equal(await page(), true);
    assert.equal((await rpc("toggleAttendance", { weekId: "w1", userName: "هشام", isAbsent: true }, "هشام")).status, 403);
    assert.equal((await route("/api/import-history", { weeks: [{ id: "w1", king: "هشام" }] }, "هشام")).status, 403);
    assert.equal((await db.collection("weeks").doc("w1").get()).data().king, "خالد");
    for (const op of ["offer", "accept", "cancel"]) assert.equal((await route("/api/season/handover", { op, newPassword: "hack-hack" }, "هشام")).status, 403);
    assert.equal((await route("/api/season/handover", { op: "offer" }, "خالد")).status, 403);
    assert.equal((await route("/api/season/handover", { op: "accept", newPassword: "new-khalid" }, "خالد")).status, 409);
    ok("هشام ينرفض في كل شي، وما أحد يستلم قبل ما يسلّم شوكا");

    // تسليم، تراجع، تسليم
    assert.equal((await route("/api/season/handover", { op: "offer" }, "شوكا")).phase, "handover");
    assert.equal((await route("/api/season/handover", { op: "offer" }, "شوكا")).status, 409);
    assert.equal((await route("/api/season/handover", { op: "cancel" }, "شوكا")).phase, "closed");
    assert.equal((await route("/api/season/handover", { op: "offer" }, "شوكا")).phase, "handover");
    assert.equal((await route("/api/season/handover", { op: "accept", newPassword: "short" }, "خالد")).status, 400);
    assert.equal((await route("/api/season/handover", { op: "accept", newPassword: "old-خالد" }, "خالد")).status, 400);
    const other = (await rpc("login", { name: "خالد", password: "old-خالد" })).result.token;
    // طلال لحاله ما يفتح الموقع ولا ياخذ صلاحية
    const early = await route("/api/season/handover", { op: "accept", newPassword: "new-talal1" }, "طلال");
    assert.equal(early.phase, "handover");
    assert.equal((await rpc("validateSession", {}, "طلال")).result.profile.role, "user");
    assert.equal(await page(), true);
    // ولو ما استلم طلال أبداً، خالد لحاله يكفي
    await db.collection("governance").doc("state").set({ phase: "handover", accepted: [] });
    const last = await route("/api/season/handover", { op: "accept", newPassword: "new-khalid" }, "خالد");
    assert.equal(last.phase, "open");
    assert.deepEqual(last.accepted, ["خالد"]);
    assert.equal((await rpc("validateSession", {}, "خالد", other)).status, 401);
    // خالد استلم قبل ما يتغير الشرط: حالته المحفوظة تنفتح لحالها
    await db.collection("governance").doc("state").set({ phase: "handover", accepted: ["خالد"] });
    assert.equal((await route("/api/season/handover")).phase, "open");
    ok("استلام خالد لحاله يفتح الموقع، وطلال لحاله ما يفتحه");

    // بعد الفتح
    assert.equal(await page(), false);
    assert.equal((await rpc("validateSession", {}, "خالد")).result.profile.role, "dean");
    assert.equal((await rpc("validateSession", {}, "طلال")).result.profile.role, "dean");
    assert.equal((await rpc("validateSession", {}, "شوكا")).result.profile.role, "user");
    assert.equal((await rpc("getAuditLog", {}, "شوكا")).status, 500);
    assert.equal((await route("/api/season/handover", { op: "cancel" }, "شوكا")).status, 409);
    assert.equal((await rpc("updateWeekMeta", { weekId: "w1", updates: { king: "نواف" } }, "طلال")).status, 200);
    assert.equal((await rpc("updateWeekMeta", { weekId: "w1", updates: { king: "هشام" } }, "هشام")).status, 500);
    assert.equal((await route("/api/import-history", { weeks: [{ id: "w1", king: "هشام" }] }, "هشام")).status, 403);
    assert.equal((await db.collection("weeks").doc("w1").get()).data().king, "نواف");
    ok("الصلاحيات عند خالد وطلال فقط، وشوكا عضو");

    // التقييم المفتوح ما ينكشف للأعضاء
    assert.equal((await rpc("submitRating", { weekId: "w2", score: 1 }, "هشام")).status, 200);
    assert.equal((await rpc("submitRating", { weekId: "w2", score: 5 }, "شوكا")).status, 200);
    const seen = (await rpc("getRatingsData", {}, "هشام")).result;
    assert.equal(seen.weeks.w2, undefined);
    assert.equal(seen.detail, undefined);
    assert.equal(seen.byUser["شوكا"].count, 1);
    assert.equal(seen.mine.find((m) => m.weekId === "w2").score, 1);
    assert.equal((await rpc("getRatingsData", {}, "خالد")).result.detail.filter((d) => d.weekId === "w2").length, 2);
    ok("هشام ما يشوف تقييمات أسبوع مفتوح، والعميد يشوفها");

    // سنة جديدة من الصفر، و2026 ما تتعدل
    const ranks = (await rpc("getCorrectedLeaderboard", {}, "خالد")).result.rows;
    assert.ok(!ranks.some((r) => r.king === "حكير"));
    assert.equal((await rpc("submitRating", { weekId: "old1", score: 5 }, "نواف", (await rpc("login", { name: "نواف", password: "old-نواف" })).result.token)).status, 409);
    assert.equal((await rpc("updateWeekMeta", { weekId: "old1", updates: { king: "نواف" } }, "خالد")).status, 409);
    assert.equal((await rpc("deleteWeekById", { weekId: "old1" }, "خالد")).status, 409);
    assert.deepEqual((await rpc("listOpenRatings", {}, "خالد")).result.map((w) => w.id), ["w2"]);
    const before = (await db.collection("weeks").doc("old2").get()).data();
    const fresh = (await rpc("startNewWeek", { kingName: "خالد", isRandom: false }, "خالد")).result;
    assert.equal(fresh.cycleNumber, 1);
    assert.equal(fresh.weekNumber, 1);
    assert.deepEqual((await db.collection("weeks").doc("old2").get()).data(), before);
    assert.equal((await db.collection("ratings").doc("old1_هشام").get()).data().score, 1);
    ok("2027 تبدأ من الدورة 1 أسبوع 1، و2026 محفوظة ومقفلة");

    // الدستور
    const law = { title: "دستور 2027", articles: [{ title: "المادة (1)", body: "العميد: خالد\nوالنائب طلال" }], rev: 0 };
    assert.equal((await rpc("setConstitution", law, "هشام")).status, 500);
    assert.equal((await rpc("setConstitution", law, "خالد")).result.rev, 1);
    assert.match((await rpc("setConstitution", law, "طلال")).error, /تعدّل وأنت تكتب/);
    assert.match((await rpc("setConstitution", { title: "x", articles: [{ title: "", body: "" }], rev: 1 }, "طلال")).error, /ناقصها/);
    assert.equal((await rpc("setConstitution", { ...law, title: "دستور 2027 معدل", rev: 1 }, "طلال")).result.rev, 2);
    assert.equal((await rpc("getConstitutionHistory", {}, "خالد")).result[0].title, "دستور 2027");
    assert.equal((await db.collection("appConfig").doc("constitution").get()).data().updatedBy, "طلال");
    ok("الدستور يحرره العميد ونائبه بس، وبدون ما يمسح أحد تعديل الثاني");

    // فحص التقييمات
    assert.equal((await rpc("checkRatings", {}, "خالد")).result.flags.length, 0);
    await wait(3500);
    await db.collection("ratings").doc("w1_هشام").update({ score: 5 });
    await db.collection("ratings").doc("w2_شوكا").delete();
    const flags = (await rpc("checkRatings", {}, "خالد")).result.flags;
    assert.equal(flags.length, 2);
    assert.match(flags.find((f) => f.who === "هشام").reasons[0], /تغيّر بعد ما انحفظ/);
    assert.match(flags.find((f) => f.who === "شوكا").reasons[0], /مو موجود/);
    assert.equal((await rpc("checkRatings", {}, "هشام")).status, 500);
    ok("الفحص يكشف تقييم تعدّل وتقييم انحذف من برّا الموقع");

    // السجل
    const log = (await rpc("getAuditLog", {}, "طلال")).result;
    const texts = log.map((e) => `${e.actor}|${e.outcome}|${e.text}`);
    for (const want of [/^هشام\|denied\|استورد طلعات/, /^هشام\|denied\|عدّل الملك/, /^طلال\|ok\|عدّل الملك من خالد إلى نواف/, /^شوكا\|ok\|عرض تسليم/, /^خالد\|ok\|استلم منصب العميد/, /^هشام\|ok\|أرسل تقييمه/, /^مجهول\|denied\|سجّل دخول باسم شوكا/, /^هشام\|denied\|عدّل الدستور/, /^خالد\|ok\|عدّل الدستور: المادة \(1\)/]) assert.ok(texts.some((t) => want.test(t)), String(want));
    assert.ok(!JSON.stringify(log).includes("new-khalid") && !JSON.stringify(log).includes("s1_"));
    assert.ok(!log.some((e) => e.action === "submitRating" && /\d/.test(e.text)));
    ok("السجل يكتب مين سوّى وش، بدون كلمات مرور ولا أرقام التقييم");
    console.log("\nكل شي ناجح");
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
