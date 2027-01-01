/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "ليش تكتب كود حلو؟"
 * قال: "لأن عندي tokens أكثر من المبرمجين عندهم قهوة ☕😂"
 */

import { NextResponse } from "next/server";
import { createHash, randomInt } from "node:crypto";
import { adminDb } from "@/lib/firebase-admin";
import * as admin from 'firebase-admin';
import { hashPassword, verifyPassword, needsUpgrade } from "@/lib/passwords.server";
import { createSession, verifySession, revokeSessions } from "@/lib/sessions.server";
import { getGovernance } from "@/lib/governance.server";
import { describeAction, deviceOf, readAudit, shouldRecord, writeAudit } from "@/lib/audit.server";
import { checkRatings } from "@/lib/ratingsAudit.server";
import { isCurrentSeason, SEASON_YEAR } from "@/lib/season";
import { cleanConstitution, changedArticles } from "@/lib/constitution";
import { sendPushNotification } from "@/lib/pushHelper";
import { createNextWeek } from "@/lib/weekLifecycle.server";
// 💾 نسخ احتياطية للتقييمات. للحذف الكامل: REMOVED_FEATURES.md
import { createBackup, listBackups, restoreBackup, deleteBackup } from "@/lib/ratingsBackup.server";
// 📊 القائمة المصححة (مواد الدستور v12). للحذف: REMOVED_FEATURES.md
import { computeCorrectedRanking } from "@/lib/correctedRanking.server";
// 🔒 إدارة التقييمات المفتوحة. للحذف: REMOVED_FEATURES.md
import { listOpenRatingWeeks, closeRatingForWeeks } from "@/lib/openRatings.server";
import { planOuting } from "@/lib/outingPlanner";
import { SATURDAY_DEAN, currentSaturdayKey, isValidTime } from "@/lib/saturday";

const VALID_NAMES_RPC = ["خالد", "طلال", "شوكا", "حكير", "هشام", "نواف"];

/*
 * 🤖 الروبوت كان يحسب المحاولة الخاطئة ثم يرمي الخطأ ويلغي الحسبة!
 * علّمناه يحفظ العداد أولاً، عشان ذاكرته ما تصير ذاكرة سمكة 😂
 */
function requirePassword(value: unknown): asserts value is string {
    if (typeof value !== "string" || !value.trim() || value.length > 1024) {
        throw new Error("كلمة المرور مطلوبة ويجب ألا تتجاوز 1024 حرفاً");
    }
}
const WEEK_DAYS = ["السبت", "الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة"] as const;
const STANDARD_OUTING_DAYS = ["الخميس", "الجمعة"] as const;
const DAY_VOTE_OPTIONS = ["الخميس", "الجمعة", "الخميس والجمعة"] as const;
const Timestamp = admin.firestore.Timestamp;

type RateLimitRule = { limit: number; windowMs: number };
type RateLimitBucket = { count: number; windowStart: number };

const RATE_LIMIT_RULES: Record<string, RateLimitRule> = {
    login: { limit: 12, windowMs: 60 * 1000 },
    requestPasswordReset: { limit: 5, windowMs: 15 * 60 * 1000 },
    resetPasswordWithCode: { limit: 8, windowMs: 15 * 60 * 1000 },
    submitRating: { limit: 8, windowMs: 60 * 1000 },
    submitBathroomRating: { limit: 8, windowMs: 60 * 1000 },
    submitDayVote: { limit: 12, windowMs: 60 * 1000 },
    startRestaurantVoting: { limit: 5, windowMs: 60 * 1000 },
    submitRestaurantVote: { limit: 10, windowMs: 60 * 1000 },
    endRestaurantVoting: { limit: 5, windowMs: 60 * 1000 },
    overrideRestaurantResult: { limit: 5, windowMs: 60 * 1000 },
    cancelRestaurantVoting: { limit: 5, windowMs: 60 * 1000 },
    submitBathroomReview: { limit: 30, windowMs: 60 * 1000 },
    recordActivity: { limit: 40, windowMs: 60 * 1000 },
    setRestaurantLocation: { limit: 20, windowMs: 60 * 1000 },
    deleteRestaurantLocation: { limit: 20, windowMs: 60 * 1000 },
    mergeRestaurantNames: { limit: 30, windowMs: 60 * 1000 },
    startImpromptuMeetup: { limit: 3, windowMs: 10 * 60 * 1000 },
    respondImpromptuMeetup: { limit: 20, windowMs: 60 * 1000 },
    cancelImpromptuMeetup: { limit: 5, windowMs: 60 * 1000 },
    planOuting: { limit: 30, windowMs: 60 * 1000 },
    voteStylePreference: { limit: 10, windowMs: 60 * 1000 },
};

const rateLimitStore = new Map<string, RateLimitBucket>();

function getClientIp(request: Request): string {
    const fwd = request.headers.get("x-forwarded-for");
    if (fwd) return fwd.split(",")[0].trim();
    const realIp = request.headers.get("x-real-ip");
    if (realIp) return realIp.trim();
    return "unknown";
}

function enforceRateLimit(action: string, actorKey: string) {
    const rule = RATE_LIMIT_RULES[action];
    if (!rule) return;

    const now = Date.now();
    const key = `${action}:${actorKey}`;
    const bucket = rateLimitStore.get(key);

    if (!bucket || now - bucket.windowStart >= rule.windowMs) {
        rateLimitStore.set(key, { count: 1, windowStart: now });
    } else if (bucket.count >= rule.limit) {
        throw new Error("Too many requests, please wait and try again.");
    } else {
        bucket.count += 1;
        rateLimitStore.set(key, bucket);
    }

    // Keep memory bounded on long-lived processes.
    if (rateLimitStore.size > 5000) {
        for (const [k, v] of rateLimitStore) {
            if (now - v.windowStart >= 60 * 60 * 1000) {
                rateLimitStore.delete(k);
            }
        }
    }
}

function asTrimmedString(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** الدور من السيرفر (مين العميد الحين)، مو من الحقل القديم في وثيقة العضو. */
function normalizeAuthProfile(name: string, data: any, isDean: boolean) {
    return {
        name,
        role: isDean ? "dean" : "user",
        registered: Boolean(data?.registered),
        phoneNumber: typeof data?.phoneNumber === "string" ? data.phoneNumber : undefined,
        nickName: typeof data?.nickName === "string" ? data.nickName : undefined,
        profileImage: typeof data?.profileImage === "string" ? data.profileImage : null,
        showProfileImage: typeof data?.showProfileImage === "boolean" ? data.showProfileImage : true,
    };
}

function isStandardOutingDay(value: unknown): value is (typeof STANDARD_OUTING_DAYS)[number] {
    return typeof value === "string" && STANDARD_OUTING_DAYS.includes(value as (typeof STANDARD_OUTING_DAYS)[number]);
}

function isDayVoteOption(value: unknown): value is (typeof DAY_VOTE_OPTIONS)[number] {
    return typeof value === "string" && DAY_VOTE_OPTIONS.includes(value as (typeof DAY_VOTE_OPTIONS)[number]);
}

const RESTAURANT_VOTING_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

/** Auto-end restaurant voting if 24h have passed (lazy expiration check) */
async function autoEndExpiredRestaurantVoting(weekRef: FirebaseFirestore.DocumentReference): Promise<void> {
    const weekSnap = await weekRef.get();
    if (!weekSnap.exists) return;

    const weekData = weekSnap.data() as any;
    if (!weekData.restaurantVotingActive) return;

    const startedAt = weekData.restaurantVotingStartedAt;
    if (!startedAt) return;

    const startMs = startedAt.toMillis ? startedAt.toMillis() : (startedAt.seconds || 0) * 1000;
    const now = Date.now();

    if (now - startMs < RESTAURANT_VOTING_DURATION_MS) return; // Not expired yet

    // Voting has expired - auto-end it
    const votes = weekData.restaurantVotes || {};
    const candidates: string[] = weekData.restaurantCandidates || [];
    const voteCounts: Record<string, number> = {};

    for (const candidate of candidates) {
        voteCounts[candidate] = 0;
    }
    for (const vote of Object.values(votes)) {
        if (typeof vote === "string" && voteCounts[vote] !== undefined) {
            voteCounts[vote]++;
        }
    }

    const maxVotes = Math.max(...Object.values(voteCounts), 0);
    const winners = candidates.filter((c: string) => voteCounts[c] === maxVotes);

    let winner: string;
    if (maxVotes === 0 && candidates.length > 0) {
        winner = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (winners.length > 1) {
        winner = winners[Math.floor(Math.random() * winners.length)];
    } else if (winners.length === 1) {
        winner = winners[0];
    } else {
        return; // No candidates, nothing to do
    }

    await weekRef.update({
        restaurantVotingActive: false,
        restaurantVotingEndedAt: Timestamp.now(),
        restaurantVotingResult: winner,
        restaurant: winner,
    });
}

// Deterministic, path-safe doc id for the restaurantLocations collection.
function restaurantSlug(name: string): string {
    return name.normalize("NFKC").replace(/[\/\.\#\$\[\]]/g, "_").trim().slice(0, 120) || "restaurant";
}

type RpcContext = { action?: string; actor?: string; note?: Awaited<ReturnType<typeof describeAction>> };

/** يلف كل طلب بالسجل: وش صار، ومين، وهل انقبل أو انرفض. */
export async function POST(request: Request) {
    const ctx: RpcContext = {};
    const response = await handleRpc(request, ctx);
    if (ctx.action && ctx.note) {
        const ok = response.status < 400;
        const error = ok ? undefined : String((await response.clone().json().catch(() => ({})))?.error || "");
        const actor = ctx.actor || "مجهول";
        const outcome = ok ? "ok" : "denied";
        if (shouldRecord(ctx.action, actor, outcome, error)) {
            await writeAudit({ actor, action: ctx.action, text: ctx.note.text, weekId: ctx.note.weekId, outcome, error, device: deviceOf(request) });
        }
    }
    return response;
}

async function handleRpc(request: Request, ctx: RpcContext) {
    try {
        const body = await request.json();
        const { action, payload, auth } = body;
        const clientIp = getClientIp(request);

        // Skip auth check for public actions
        const publicActions = [
            "register",
            "requestPasswordReset",
            "resetPasswordWithCode",
            "recordVisit",
            "login",
            "getRegisteredNamesCount",
            "getPublicUserProfiles"
        ];
        
        let userDocData: any = null;
        let authName = auth?.name;

        if (publicActions.includes(action)) {
            // Public actions can't verify identity yet, so limit by IP, never a claimed name.
            // Brute-forceable actions (login/reset) are additionally protected by
            // non-spoofable per-account counters/lockouts inside their handlers.
            enforceRateLimit(action, `ip:${clientIp}`);
        } else {
            if (!auth || !auth.name || !auth.token) {
                return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
            }
            authName = auth.name; // Set authName for all authenticated requests
            const userRef = adminDb.collection("users").doc(String(auth.name));
            const userSnap = await userRef.get();
            if (typeof auth.name !== "string" || !userSnap.exists || !(await verifySession(auth.name, auth.token))) {
                return NextResponse.json({ error: "Unauthorized - Invalid Token" }, { status: 401 });
            }
            userDocData = userSnap.data();
            // Rate-limit on the VERIFIED identity so a caller can't spoof another
            // member's name to drain their bucket (or rotate names for fresh ones).
            enforceRateLimit(action, `user:${authName}`);
        }

        const governance = await getGovernance();
        const verifiedName = publicActions.includes(action) ? undefined : (authName as string);
        const isAdmin = !!verifiedName && governance.deans.includes(verifiedName);

        ctx.action = action;
        ctx.actor = verifiedName;
        ctx.note = await describeAction(action, payload, verifiedName || "");

        // الموقع مقفل: الواجهة مخفية، ونقفل السيرفر معها عشان ما أحد يعدّل من ورا الصفحة.
        const allowedWhileClosed = [...publicActions, "validateSession", "getMyProfile", "changePassword"];
        if (governance.phase !== "open" && !isAdmin && !allowedWhileClosed.includes(action)) {
            return NextResponse.json({ error: "الموقع مقفل حالياً" }, { status: 403 });
        }

        // سنة محفوظة: ما أحد يعدّلها من الموقع، حتى العميد.
        if (ctx.note?.archived) {
            return NextResponse.json({ error: "هذي الطلعة من سنة 2026، وهي محفوظة وما تتعدل" }, { status: 409 });
        }

        const normalizeNickName = (value: unknown, fallback: string): string => {
            if (typeof value !== "string") return fallback;
            const cleaned = value.trim().replace(/\s+/g, " ");
            return cleaned || fallback;
        };

        switch (action) {
            // --- WEEKS ---
            case "startNewWeek": {
                if (!isAdmin) throw new Error("Dean only");
                // Shared logic (also used by the auto-advance automation) — single
                // source of truth for cycle/week numbering + stale-pending cleanup.
                const result = await createNextWeek(payload.kingName, payload.isRandom);
                return NextResponse.json({ result });
            }

            case "setCurrentCycle": {
                if (!isAdmin) throw new Error("Dean only");
                const c = Number(payload?.currentCycle);
                if (!Number.isInteger(c) || c < 1 || c > 999) throw new Error("رقم دورة غير صالح");
                const applyToCurrent = payload?.applyToCurrentWeek === true;
                await adminDb.collection("appConfig").doc("main").set({ currentCycle: c, cycleSeason: SEASON_YEAR, updatedAt: Timestamp.now() }, { merge: true });
                // Optionally retag the active pending week into the new cycle.
                if (applyToCurrent) {
                    const pendingSnap = await adminDb.collection("weeks").where("status", "==", "pending").get();
                    const batch = adminDb.batch();
                    pendingSnap.forEach((d) => { if (isCurrentSeason(d.data())) batch.update(d.ref, { cycleNumber: c }); });
                    await batch.commit();
                }
                return NextResponse.json({ result: { currentCycle: c } });
            }

            case "checkDataIntegrity": {
                if (!isAdmin) throw new Error("Dean only");
                // Read-only health scan. Surfaces the silent data problems (they
                // never throw, they just quietly skew stats) so the dean can see &
                // fix them before the friends notice. Returns a list of issues.
                const wSnap = await adminDb.collection("weeks").get();
                const weeks = wSnap.docs.filter((d) => isCurrentSeason(d.data())).map((d) => ({ id: d.id, ...(d.data() as any) }));
                const archivedIds = new Set(wSnap.docs.filter((d) => !isCurrentSeason(d.data())).map((d) => d.id));
                const rSnap = await adminDb.collection("ratings").get();
                const ratings = rSnap.docs.map((d) => ({ id: d.id, ...(d.data() as any) })).filter((r) => !archivedIds.has(r.weekId));

                const issues: { type: string; severity: "high" | "medium" | "low"; message: string; weekId?: string }[] = [];

                // 1) More than one pending week (should always be exactly one).
                const pending = weeks.filter((w) => w.status === "pending");
                if (pending.length > 1) {
                    issues.push({ type: "multiple_pending", severity: "high", message: `فيه ${pending.length} أسابيع معلّقة (المفروض واحد فقط) — الزايد يصير stale ويشوّش` });
                }

                // 2) Junk numbering (mirrors the client isJunk rule).
                for (const w of weeks) {
                    const wn = Number(w.weekNumber ?? 0);
                    const cn = Number(w.cycleNumber ?? 0);
                    // A large weekNumber (1001+) is NOT junk — real weeks got those.
                    if (cn <= 0 || cn >= 100) issues.push({ type: "junk_cycle", severity: "medium", message: `رقم دورة غير طبيعي (${cn}) — أسبوع ${wn} · ${w.king || "عشوائي"}`, weekId: w.id });
                    if (!w.isRandom && w.king && !VALID_NAMES_RPC.includes(w.king)) {
                        issues.push({ type: "fake_king", severity: "medium", message: `ملك غير معروف "${w.king}" — دورة ${cn}`, weekId: w.id });
                    }
                    // 3) Completed non-random week with no king.
                    if (!w.isRandom && w.status === "completed" && !w.king) {
                        issues.push({ type: "missing_king", severity: "low", message: `أسبوع مكتمل بدون ملك — دورة ${cn} أسبوع ${wn}`, weekId: w.id });
                    }
                }

                // 4) Duplicate ratings (same week + same user).
                const seen = new Map<string, number>();
                for (const r of ratings) {
                    const key = `${r.weekId}__${r.userName}`;
                    seen.set(key, (seen.get(key) || 0) + 1);
                }
                for (const [key, count] of seen) {
                    if (count > 1) {
                        const [wid, uname] = key.split("__");
                        issues.push({ type: "duplicate_rating", severity: "high", message: `تقييم مكرر (${count}×) للعضو ${uname} في نفس الأسبوع`, weekId: wid });
                    }
                }

                issues.sort((a, b) => {
                    const rank = { high: 0, medium: 1, low: 2 } as const;
                    return rank[a.severity] - rank[b.severity];
                });

                return NextResponse.json({
                    result: {
                        healthy: issues.length === 0,
                        totalWeeks: weeks.length,
                        totalRatings: ratings.length,
                        pendingCount: pending.length,
                        issues,
                    },
                });
            }

            case "toggleAttendance": {
                if (authName !== payload.userName && !isAdmin) throw new Error("Can only change your own attendance");
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);
                // Atomic read-modify-write: two members toggling at the same instant
                // used to clobber each other (last full-array write wins). The
                // transaction re-reads inside the commit so both updates survive.
                const requiredCount = VALID_NAMES_RPC.length - 1;
                const justCompleted = await adminDb.runTransaction(async (tx) => {
                    const snap = await tx.get(weekRef);
                    if (!snap.exists) throw new Error("Week not found");
                    const data = snap.data() as any;
                    let absentees: string[] = Array.isArray(data.absentees) ? [...data.absentees] : [];
                    const responded: string[] = Array.isArray(data.responded) ? [...data.responded] : [];
                    const dayVotes = { ...(data.dayVotes || {}) } as Record<string, string>;

                    if (payload.isAbsent && !absentees.includes(payload.userName)) {
                        absentees.push(payload.userName);
                        delete dayVotes[payload.userName];
                    } else if (!payload.isAbsent) {
                        absentees = absentees.filter((n) => n !== payload.userName);
                    }
                    if (!responded.includes(payload.userName)) responded.push(payload.userName);

                    tx.update(weekRef, { absentees, responded, dayVotes });
                    const prevResponded = Array.isArray(data.responded) ? data.responded.length : 0;
                    return responded.length >= requiredCount && prevResponded < requiredCount;
                });
                return NextResponse.json({ result: justCompleted });
            }

            case "setWeekChoices": {
                const weekChoicesRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekChoicesSnap = await weekChoicesRef.get();
                if (!weekChoicesSnap.exists || (weekChoicesSnap.data() as any).king !== authName) {
                    if (!isAdmin) throw new Error("Only the King can make choices");
                }
                if (payload.day !== null && !WEEK_DAYS.includes(payload.day)) {
                    throw new Error("Invalid day");
                }
                // Only the Dean may PICK a non-standard day. But a King may keep a
                // non-standard day the Dean already set (e.g. while only changing the
                // restaurant) — otherwise the King gets locked out of editing.
                const existingDay = (weekChoicesSnap.data() as any).day ?? null;
                if (
                    !isAdmin &&
                    payload.day !== null &&
                    !STANDARD_OUTING_DAYS.includes(payload.day) &&
                    payload.day !== existingDay
                ) {
                    throw new Error("Only the Dean can pick a non-standard day");
                }
                await weekChoicesRef.update({
                    day: payload.day,
                    restaurant: payload.restaurant,
                    activity: payload.activity,
                    dayVotingEnabled: payload.day ? false : true
                });
                return NextResponse.json({ result: true });
            }

            case "toggleDayVoting": {
                const weekVotingRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekVotingSnap = await weekVotingRef.get();
                if (!weekVotingSnap.exists) throw new Error("Week not found");

                const weekData = weekVotingSnap.data() as any;
                // Random outings: any signed-in member can toggle. Otherwise, king-only.
                const allowAny = Boolean(weekData?.isRandom);
                if (!allowAny && weekData.king !== authName && !isAdmin) throw new Error("Only the King can control day voting");

                const enabled = Boolean(payload.enabled);
                const resetVotes = Boolean(payload.resetVotes);
                const updatePayload: Record<string, unknown> = { dayVotingEnabled: enabled };
                if (resetVotes || !enabled) {
                    updatePayload.dayVotes = {};
                }
                await weekVotingRef.update(updatePayload);
                return NextResponse.json({ result: true });
            }

            case "submitDayVote": {
                if (authName !== payload.userName) throw new Error("Identity mismatch");
                if (!isDayVoteOption(payload.day)) throw new Error("Invalid day vote");

                const weekVoteRef = adminDb.collection("weeks").doc(payload.weekId);
                let autoAppliedDay: string | null = null;
                await adminDb.runTransaction(async (tx) => {
                    const weekVoteSnap = await tx.get(weekVoteRef);
                    if (!weekVoteSnap.exists) throw new Error("Week not found");
                    const weekData = weekVoteSnap.data() as any;

                    if (weekData?.day) throw new Error("تم اعتماد يوم الطلعة بالفعل");
                    if (weekData?.king === authName) throw new Error("الملك يعتمد القرار ولا يصوّت");
                    if ((weekData?.absentees || []).includes(authName)) throw new Error("التصويت متاح للحاضرين فقط");
                    if (!(weekData?.responded || []).includes(authName)) throw new Error("أكد حضورك أولاً ثم صوّت");

                    const currentVotes = { ...(weekData?.dayVotes || {}) } as Record<string, string>;
                    currentVotes[authName] = payload.day;

                    const updatePayload: Record<string, unknown> = {
                        dayVotes: currentVotes,
                        dayVotingEnabled: true,
                    };

                    // Auto-apply for random outings when 4+ valid votes exist.
                    if (weekData?.isRandom) {
                        const responded: string[] = Array.isArray(weekData.responded) ? weekData.responded : [];
                        const absentees: string[] = Array.isArray(weekData.absentees) ? weekData.absentees : [];
                        let thursday = 0;
                        let friday = 0;
                        let validCount = 0;
                        for (const [name, day] of Object.entries(currentVotes)) {
                            const eligible = responded.includes(name) && !absentees.includes(name);
                            if (!eligible) continue;
                            validCount += 1;
                            if (day === "الخميس") thursday += 1;
                            if (day === "الجمعة") friday += 1;
                            if (day === "الخميس والجمعة") { thursday += 1; friday += 1; }
                        }
                        // Threshold: 4 of 6 = consensus. Tie → don't auto-apply.
                        if (validCount >= 4 && thursday !== friday) {
                            const chosen = thursday > friday ? "الخميس" : "الجمعة";
                            updatePayload.day = chosen;
                            updatePayload.dayVotingEnabled = false;
                            autoAppliedDay = chosen;
                        }
                    }

                    tx.update(weekVoteRef, updatePayload);
                });
                return NextResponse.json({ result: true, autoAppliedDay });
            }

            case "applyDayVoteResult": {
                const weekApplyRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekApplySnap = await weekApplyRef.get();
                if (!weekApplySnap.exists) throw new Error("Week not found");

                const weekData = weekApplySnap.data() as any;
                // Approving the day is the dean's call alone. The button stays visible
                // and pressable for everyone (the client just no-ops for non-deans);
                // this is the real gate so it can't be bypassed via the API.
                if (!isAdmin) {
                    return NextResponse.json({ result: weekData?.day ?? null });
                }

                const responded = Array.isArray(weekData.responded) ? weekData.responded : [];
                const absentees = Array.isArray(weekData.absentees) ? weekData.absentees : [];
                const votes = { ...(weekData.dayVotes || {}) } as Record<string, string>;

                let thursday = 0;
                let friday = 0;
                for (const [name, day] of Object.entries(votes)) {
                    const eligible = responded.includes(name) && !absentees.includes(name) && name !== weekData.king;
                    if (!eligible) continue;
                    if (day === "الخميس") thursday += 1;
                    if (day === "الجمعة") friday += 1;
                    if (day === "الخميس والجمعة") {
                        thursday += 1;
                        friday += 1;
                    }
                }

                if (thursday === 0 && friday === 0) throw new Error("لا توجد أصوات صالحة لاعتماد اليوم");

                let chosen: "الخميس" | "الجمعة";
                if (thursday === friday) {
                    if (!isStandardOutingDay(payload.preferredDay)) {
                        throw new Error("تعادل الأصوات، اختر اليوم يدويًا من قائمة الملك ثم احفظ");
                    }
                    chosen = payload.preferredDay;
                } else {
                    chosen = thursday > friday ? "الخميس" : "الجمعة";
                }

                await weekApplyRef.update({ day: chosen, dayVotingEnabled: false });
                return NextResponse.json({ result: chosen });
            }

            // --- RESTAURANT VOTING ---
            case "startRestaurantVoting": {
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekSnap = await weekRef.get();
                if (!weekSnap.exists) throw new Error("Week not found");

                const weekData = weekSnap.data() as any;
                if (weekData.king !== authName && !isAdmin) {
                    throw new Error("Only the King can start restaurant voting");
                }

                // Validate 3 unique restaurant names
                const candidates = payload.candidates;
                if (!Array.isArray(candidates) || candidates.length !== 3) {
                    throw new Error("يجب اختيار 3 مطاعم مختلفة");
                }
                const trimmed = candidates.map((c: string) => (typeof c === "string" ? c.trim() : "")).filter(Boolean);
                if (trimmed.length !== 3 || new Set(trimmed).size !== 3) {
                    throw new Error("يجب أن تكون المطاعم الثلاثة مختلفة وغير فارغة");
                }

                // Check if voting is already active
                if (weekData.restaurantVotingActive) {
                    throw new Error("التصويت مفعّل بالفعل");
                }

                await weekRef.update({
                    restaurantVotingMode: "democratic",
                    restaurantCandidates: trimmed,
                    restaurantVotes: {},
                    restaurantVotingStartedAt: Timestamp.now(),
                    restaurantVotingEndedAt: null,
                    restaurantVotingActive: true,
                    restaurantVotingResult: null,
                    restaurantOverridden: false,
                    restaurantOverrideValue: null,
                    restaurant: null, // Clear any previous direct selection
                });

                // Send push notification to all members (fire-and-forget)
                sendPushNotification(
                    {
                        title: "التصويت على المطعم بدأ! 🗳️",
                        body: "صوّت الآن على مطعم الطلعة القادمة",
                        type: "voting",
                        tag: `restaurant-voting-${payload.weekId}`,
                        url: "/?tab=week",
                        payload: { weekId: payload.weekId },
                    },
                    {} // Send to all members including king
                ).catch((err) => {
                    console.error("Failed to send voting start notification:", err);
                });

                return NextResponse.json({ result: true });
            }

            case "submitRestaurantVote": {
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);

                // Auto-end if voting expired (lazy check)
                await autoEndExpiredRestaurantVoting(weekRef);

                await adminDb.runTransaction(async (tx) => {
                    const weekSnap = await tx.get(weekRef);
                    if (!weekSnap.exists) throw new Error("Week not found");

                    const weekData = weekSnap.data() as any;

                    // Validation checks
                    if (!weekData.restaurantVotingActive) {
                        throw new Error("التصويت غير مفعّل حالياً");
                    }
                    if (weekData.king === authName) {
                        throw new Error("الملك لا يصوّت على المطعم");
                    }

                    const candidates = weekData.restaurantCandidates || [];
                    if (!candidates.includes(payload.restaurant)) {
                        throw new Error("خيار المطعم غير صالح");
                    }

                    const currentVotes = { ...(weekData.restaurantVotes || {}) };

                    // Check if user already voted (votes are final)
                    if (currentVotes[authName]) {
                        throw new Error("صوتك محفوظ ولا يمكن تغييره");
                    }

                    // Note: Absent members CAN vote (per requirements)
                    currentVotes[authName] = payload.restaurant;
                    tx.update(weekRef, { restaurantVotes: currentVotes });
                });

                return NextResponse.json({ result: true });
            }

            case "endRestaurantVoting": {
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);

                // Auto-end if voting expired (lazy check)
                await autoEndExpiredRestaurantVoting(weekRef);

                const weekSnap = await weekRef.get();
                if (!weekSnap.exists) throw new Error("Week not found");

                const weekData = weekSnap.data() as any;
                if (weekData.king !== authName && !isAdmin) {
                    throw new Error("Only the King can end voting");
                }
                if (!weekData.restaurantVotingActive) {
                    throw new Error("لا يوجد تصويت نشط لإنهائه");
                }

                // Count votes
                const votes = weekData.restaurantVotes || {};
                const candidates: string[] = weekData.restaurantCandidates || [];
                const voteCounts: Record<string, number> = {};

                for (const candidate of candidates) {
                    voteCounts[candidate] = 0;
                }
                for (const vote of Object.values(votes)) {
                    if (typeof vote === "string" && voteCounts[vote] !== undefined) {
                        voteCounts[vote]++;
                    }
                }

                // Find winner(s)
                const maxVotes = Math.max(...Object.values(voteCounts), 0);
                const winners = candidates.filter((c: string) => voteCounts[c] === maxVotes);

                // Tie breaker: random selection
                let winner: string;
                if (maxVotes === 0) {
                    // No votes cast - pick randomly from candidates
                    winner = candidates[Math.floor(Math.random() * candidates.length)];
                } else if (winners.length > 1) {
                    winner = winners[Math.floor(Math.random() * winners.length)];
                } else {
                    winner = winners[0];
                }

                await weekRef.update({
                    restaurantVotingActive: false,
                    restaurantVotingEndedAt: Timestamp.now(),
                    restaurantVotingResult: winner,
                    restaurant: winner, // Set the week's restaurant to the winner
                });

                return NextResponse.json({ result: { winner } });
            }

            case "overrideRestaurantResult": {
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekSnap = await weekRef.get();
                if (!weekSnap.exists) throw new Error("Week not found");

                const weekData = weekSnap.data() as any;
                if (weekData.king !== authName && !isAdmin) {
                    throw new Error("Only the King can override");
                }

                // Can only override after voting ended
                if (weekData.restaurantVotingActive) {
                    throw new Error("لا يمكن استخدام القمع إلا بعد انتهاء التصويت");
                }
                if (!weekData.restaurantVotingResult) {
                    throw new Error("لم يتم إجراء تصويت لقمعه");
                }

                const overrideRestaurant = asTrimmedString(payload.restaurant);
                if (!overrideRestaurant) {
                    throw new Error("اسم المطعم مطلوب");
                }

                await weekRef.update({
                    restaurantOverridden: true,
                    restaurantOverrideValue: overrideRestaurant,
                    restaurant: overrideRestaurant, // Override the week's restaurant
                });

                return NextResponse.json({ result: true });
            }

            case "cancelRestaurantVoting": {
                const weekRef = adminDb.collection("weeks").doc(payload.weekId);
                const weekSnap = await weekRef.get();
                if (!weekSnap.exists) throw new Error("Week not found");

                const weekData = weekSnap.data() as any;
                if (weekData.king !== authName && !isAdmin) {
                    throw new Error("Only the King can cancel voting");
                }

                await weekRef.update({
                    restaurantVotingMode: "dictatorial",
                    restaurantCandidates: null,
                    restaurantVotes: {},
                    restaurantVotingStartedAt: null,
                    restaurantVotingEndedAt: null,
                    restaurantVotingActive: false,
                    restaurantVotingResult: null,
                    restaurantOverridden: false,
                    restaurantOverrideValue: null,
                });

                return NextResponse.json({ result: true });
            }

            case "secretlyChangeKing":
            case "toggleRatingEnabled":
            case "completeWeek":
            case "uncompleteWeek":
            case "resetCycleLeaderboard":
                if (!isAdmin) throw new Error("Dean only");
                const adminWeekRef = adminDb.collection("weeks").doc(payload.weekId);
                if (action === "secretlyChangeKing") await adminWeekRef.update({ king: payload.newKingName, isRandom: payload.newKingName === null });
                if (action === "toggleRatingEnabled") await adminWeekRef.update({ ratingEnabled: payload.enabled, ...(payload.enabled ? { ratingEnabledAt: Timestamp.now() } : {}) });
                if (action === "completeWeek") await adminWeekRef.update({ status: "completed" });
                if (action === "uncompleteWeek") await adminWeekRef.update({ status: "pending" });
                if (action === "resetCycleLeaderboard") await adminWeekRef.update({ cycleNumber: payload.newCycleNumber });
                return NextResponse.json({ result: true });

            case "setWeekCycle": {
                if (!isAdmin) throw new Error("Dean only");
                const weekId = asTrimmedString(payload?.weekId);
                if (!weekId) throw new Error("Missing weekId");
                const newCycle = Number(payload?.cycleNumber);
                if (!Number.isInteger(newCycle) || newCycle < 1) {
                    throw new Error("Invalid cycle number");
                }
                await adminDb.collection("weeks").doc(weekId).update({ cycleNumber: newCycle });
                return NextResponse.json({ result: true });
            }

            case "bulkSetWeekCycle": {
                if (!isAdmin) throw new Error("Dean only");
                const weekIds: unknown = payload?.weekIds;
                const newCycle = Number(payload?.cycleNumber);
                if (!Array.isArray(weekIds) || weekIds.length === 0) {
                    throw new Error("Missing weekIds");
                }
                if (!Number.isInteger(newCycle) || newCycle < 1) {
                    throw new Error("Invalid cycle number");
                }
                const batch = adminDb.batch();
                let count = 0;
                for (const id of weekIds) {
                    if (typeof id !== "string" || !id.trim()) continue;
                    batch.update(adminDb.collection("weeks").doc(id.trim()), { cycleNumber: newCycle });
                    count++;
                }
                await batch.commit();
                return NextResponse.json({ result: { updated: count } });
            }

            // Cycle Organizer — edit any subset of a week's metadata in one call.
            case "updateWeekMeta": {
                if (!isAdmin) throw new Error("Dean only");
                const weekId = asTrimmedString(payload?.weekId);
                if (!weekId) throw new Error("Missing weekId");
                const u = (payload?.updates && typeof payload.updates === "object") ? payload.updates : {};
                const patch: Record<string, unknown> = {};

                if (u.cycleNumber !== undefined) {
                    const c = Number(u.cycleNumber);
                    if (!Number.isInteger(c) || c < 1 || c > 999) throw new Error("رقم دورة غير صالح");
                    patch.cycleNumber = c;
                }
                if (u.weekNumber !== undefined) {
                    const w = Number(u.weekNumber);
                    if (!Number.isInteger(w) || w < 1 || w > 9999) throw new Error("رقم أسبوع غير صالح");
                    patch.weekNumber = w;
                }
                if (u.isRandom !== undefined) {
                    patch.isRandom = Boolean(u.isRandom);
                    // A random week has no king.
                    if (patch.isRandom === true) patch.king = null;
                }
                if (u.king !== undefined) {
                    const k = u.king === null ? null : asTrimmedString(u.king);
                    if (k !== null && !VALID_NAMES_RPC.includes(k)) throw new Error("ملك غير معروف");
                    patch.king = k;
                    if (k !== null) patch.isRandom = false;
                }
                if (u.status !== undefined) {
                    const s = asTrimmedString(u.status);
                    if (s !== "completed" && s !== "pending" && s !== "skipped") throw new Error("حالة غير صالحة");
                    patch.status = s;
                }
                // Dean can override the restaurant/day of ANY week at ANY time —
                // even after the choice deadline or once the week is completed.
                if (u.restaurant !== undefined) {
                    patch.restaurant = u.restaurant === null ? null : (asTrimmedString(u.restaurant).slice(0, 200) || null);
                }
                if (u.restaurantMapsUrl !== undefined) {
                    patch.restaurantMapsUrl = u.restaurantMapsUrl === null ? null : (asTrimmedString(u.restaurantMapsUrl).slice(0, 600) || null);
                }
                if (u.day !== undefined) {
                    const VALID_DAYS = ["السبت", "الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة"];
                    const dv = u.day === null ? null : asTrimmedString(u.day);
                    if (dv !== null && !VALID_DAYS.includes(dv)) throw new Error("يوم غير صالح");
                    patch.day = dv;
                }
                if (Object.keys(patch).length === 0) {
                    return NextResponse.json({ result: true });
                }
                await adminDb.collection("weeks").doc(weekId).update(patch);
                return NextResponse.json({ result: true });
            }

            // Cycle Organizer — delete a week by its document id (+ its ratings).
            case "deleteWeekById": {
                if (!isAdmin) throw new Error("Dean only");
                const weekId = asTrimmedString(payload?.weekId);
                if (!weekId) throw new Error("Missing weekId");
                const ratingsSnap = await adminDb.collection("ratings").where("weekId", "==", weekId).get();
                const batch = adminDb.batch();
                let deletedRatings = 0;
                ratingsSnap.forEach((d) => { batch.delete(d.ref); deletedRatings++; });
                batch.delete(adminDb.collection("weeks").doc(weekId));
                await batch.commit();
                return NextResponse.json({ result: { deletedRatings } });
            }

            // --- RATINGS ---
            case "submitRating":
                // Note: authName is now reliably set for all authenticated requests
                if (!Number.isInteger(payload.score) || payload.score < 1 || payload.score > 5) throw new Error("Invalid score");
                if (typeof payload.weekId !== "string" || !payload.weekId.trim()) throw new Error("Invalid week");

                const submitWeekRef = adminDb.collection("weeks").doc(payload.weekId);
                const submitWeekSnap = await submitWeekRef.get();
                if (!submitWeekSnap.exists) throw new Error("Week not found");

                const submitWeekData = submitWeekSnap.data() as any;
                if (!submitWeekData?.ratingEnabled) throw new Error("التقييم غير مفتوح حالياً");
                if (submitWeekData?.king === authName) throw new Error("الملك لا يصوّت لنفسه");
                if ((submitWeekData?.absentees || []).includes(authName)) throw new Error("لا يمكن للغائب التصويت");
                if (!(submitWeekData?.responded || []).includes(authName)) throw new Error("يجب تسجيل الحضور أولاً");

                // Legacy ratings were stored under random ids — a field query still
                // catches those to prevent a duplicate.
                const existingRatingSnap = await adminDb
                    .collection("ratings")
                    .where("weekId", "==", payload.weekId)
                    .where("userName", "==", authName)
                    .limit(1)
                    .get();
                if (!existingRatingSnap.empty) throw new Error("تم إرسال تقييمك مسبقاً");

                // Deterministic id (weekId_userName) + transactional create makes a
                // double-tap race impossible: the second concurrent submit collides on
                // the same doc id and is rejected instead of inserting a 2nd rating.
                const ratingId = `${payload.weekId}_${authName}`;
                const ratingRef = adminDb.collection("ratings").doc(ratingId);
                await adminDb.runTransaction(async (tx) => {
                    const existing = await tx.get(ratingRef);
                    if (existing.exists) throw new Error("تم إرسال تقييمك مسبقاً");
                    // reviewText was being collected by the form but silently dropped
                    // here — that's why no reviews ever existed to display.
                    const reviewText = asTrimmedString(payload?.reviewText).slice(0, 1000);
                    tx.set(ratingRef, {
                        weekId: payload.weekId,
                        userName: authName,
                        score: payload.score,
                        reviewText: reviewText || null,
                        createdAt: Timestamp.now(),
                    });
                });

                return NextResponse.json({ result: ratingRef.id });

            case "submitBathroomRating":
                if (authName !== payload.userName) throw new Error("Identity mismatch");
                if (authName !== "هشام") throw new Error("تقييم الحمامات لهشام فقط");
                if (!Number.isInteger(payload.score) || payload.score < 1 || payload.score > 5) throw new Error("Invalid score");

                const bathroomWeekId = typeof payload.weekId === "string" && payload.weekId.trim()
                    ? payload.weekId.trim()
                    : "general";

                const normalizedBathroomName = normalizeNickName(
                    payload.bathroomName,
                    typeof payload.restaurantName === "string" && payload.restaurantName.trim()
                        ? `حمام ${payload.restaurantName.trim()}`
                        : "حمام غير مسمى"
                );

                if (normalizedBathroomName.length > 60) {
                    throw new Error("اسم الحمام طويل جدًا");
                }

                const bathroomKey = createHash("sha256").update(JSON.stringify([bathroomWeekId, authName, normalizedBathroomName])).digest("hex");
                const bathroomRef = adminDb.collection("bathroomRatings").doc(bathroomKey);
                await adminDb.runTransaction(async tx => {
                    // يشمل المستندات القديمة ذات المعرّفات العشوائية؛ لا نحذفها.
                    const existing = await tx.get(adminDb.collection("bathroomRatings")
                        .where("weekId", "==", bathroomWeekId).where("userName", "==", authName));
                    if (existing.docs.some(d => {
                        const r = d.data();
                        const label = normalizeNickName(r.bathroomName, r.restaurantName ? `حمام ${r.restaurantName}` : "حمام غير مسمى");
                        return label === normalizedBathroomName;
                    })) throw new Error("تم إرسال تقييم هذا الحمام مسبقاً");
                    tx.set(bathroomRef, {
                    weekId: bathroomWeekId,
                    userName: payload.userName,
                    score: payload.score,
                    bathroomName: normalizedBathroomName,
                    restaurantName: typeof payload.restaurantName === "string" && payload.restaurantName.trim()
                        ? payload.restaurantName.trim()
                        : null,
                    createdAt: Timestamp.now()
                    });
                });
                return NextResponse.json({ result: bathroomRef.id });

            case "login": {
                if (!VALID_NAMES_RPC.includes(payload.name)) throw new Error("اسم غير مصرح به");
                if (typeof payload.password !== "string" || !payload.password) throw new Error("كلمة المرور مطلوبة");

                const loginRef = adminDb.collection("users").doc(payload.name);
                const loginSnap = await loginRef.get();
                if (!loginSnap.exists) throw new Error("المستخدم غير مسجل بعد");

                const loginData = loginSnap.data() as any;
                const storedPassword = typeof loginData?.password === "string" ? loginData.password : "";
                if (!storedPassword) throw new Error("بيانات الحساب ناقصة. تواصل مع العميد.");

                // Per-account lockout — non-spoofable (bound to the username, not IP).
                // After MAX_LOGIN_FAILS wrong tries the account locks for LOCK_MS.
                const MAX_LOGIN_FAILS = 8;
                const LOCK_MS = 15 * 60 * 1000;
                const lockedUntil = Number(loginData?.loginLockedUntil || 0);
                if (lockedUntil && Date.now() < lockedUntil) {
                    const mins = Math.ceil((lockedUntil - Date.now()) / 60000);
                    throw new Error(`الحساب مقفل مؤقتاً — حاول بعد ${mins} دقيقة`);
                }

                if (await verifyPassword(storedPassword, payload.password)) {
                    await loginRef.update({
                        loginFailedAttempts: 0,
                        loginLockedUntil: null,
                        ...(needsUpgrade(storedPassword) ? { password: await hashPassword(payload.password) } : {}),
                    });
                    ctx.actor = payload.name;
                } else {
                    const fails = Number(loginData?.loginFailedAttempts || 0) + 1;
                    if (fails >= MAX_LOGIN_FAILS) {
                        await loginRef.update({ loginFailedAttempts: 0, loginLockedUntil: Date.now() + LOCK_MS });
                        throw new Error("تجاوزت عدد المحاولات — الحساب مقفل ١٥ دقيقة");
                    }
                    await loginRef.update({ loginFailedAttempts: fails });
                    throw new Error(`كلمة المرور غير صحيحة (${MAX_LOGIN_FAILS - fails} محاولات متبقية)`);
                }

                return NextResponse.json({
                    result: {
                        profile: normalizeAuthProfile(payload.name, loginData, governance.deans.includes(payload.name)),
                        token: await createSession(payload.name),
                    }
                });
            }

            case "validateSession":
                if (!authName || !userDocData) throw new Error("Unauthorized");
                return NextResponse.json({
                    result: {
                        profile: normalizeAuthProfile(authName, userDocData, isAdmin),
                        token: auth.token,
                    }
                });

            case "getMyProfile":
                if (!authName || !userDocData) throw new Error("Unauthorized");
                return NextResponse.json({ result: normalizeAuthProfile(authName, userDocData, isAdmin) });

            case "getRegisteredNamesCount":
                const registeredUsersSnap = await adminDb
                    .collection("users")
                    .where("registered", "==", true)
                    .get();
                return NextResponse.json({ result: registeredUsersSnap.size });

            case "getPublicUserProfiles":
                const publicUsersSnap = await adminDb.collection("users").get();
                return NextResponse.json({
                    result: publicUsersSnap.docs.map((d) => {
                        const data = d.data() as any;
                        return {
                            userName: d.id,
                            nickName: typeof data.nickName === "string" ? data.nickName : d.id,
                            profileImage: typeof data.profileImage === "string" ? data.profileImage : null,
                            showProfileImage: typeof data.showProfileImage === "boolean" ? data.showProfileImage : true,
                        };
                    })
                });

            case "getAllUsers":
                if (!isAdmin) throw new Error("Dean only");
                const allUsersSnap = await adminDb.collection("users").get();
                return NextResponse.json({
                    result: allUsersSnap.docs.map((d) => {
                        const data = d.data() as any;
                        return {
                            id: d.id,
                            name: typeof data.name === "string" ? data.name : d.id,
                            registered: Boolean(data.registered),
                            role: governance.deans.includes(d.id) ? "dean" : "user",
                            phoneNumber: typeof data.phoneNumber === "string" ? data.phoneNumber : null,
                            nickName: typeof data.nickName === "string" ? data.nickName : d.id,
                            profileImage: typeof data.profileImage === "string" ? data.profileImage : null,
                            showProfileImage: typeof data.showProfileImage === "boolean" ? data.showProfileImage : true,
                            isStandalone: data.isStandalone === true,
                            pushSubscription: typeof data.pushSubscription === "string" ? data.pushSubscription : null,
                            resetCode: typeof data.resetCode === "string" ? data.resetCode : null,
                            resetCodeTimestamp: typeof data.resetCodeTimestamp === "number" ? data.resetCodeTimestamp : null,
                        };
                    })
                });

            case "getUsersWithResetCodes":
                if (!isAdmin) throw new Error("Dean only");
                const resetSnap = await adminDb.collection("users").get();
                const now = Date.now();
                const FIFTEEN_MINUTES = 15 * 60 * 1000;
                const requests: { id: string; name: string; resetCode: string }[] = [];

                for (const d of resetSnap.docs) {
                    const data = d.data() as any;
                    const resetCode = asTrimmedString(data.resetCode);
                    if (!resetCode) continue;

                    const ts = typeof data.resetCodeTimestamp === "number" ? data.resetCodeTimestamp : 0;
                    if (ts && now - ts > FIFTEEN_MINUTES) {
                        await adminDb.collection("users").doc(d.id).update({ resetCode: null, resetCodeTimestamp: null });
                        continue;
                    }

                    requests.push({
                        id: d.id,
                        name: typeof data.name === "string" ? data.name : d.id,
                        resetCode,
                    });
                }
                return NextResponse.json({ result: requests });

            case "getPushSubscriptions":
                if (!isAdmin) throw new Error("Dean only");
                const usernames: string[] = Array.isArray(payload.usernames)
                    ? payload.usernames.filter((v: unknown) => typeof v === "string" && v.trim())
                    : [];

                let pushUsersSnap: admin.firestore.QuerySnapshot;
                if (usernames.length > 0) {
                    pushUsersSnap = await adminDb.collection("users").where(admin.firestore.FieldPath.documentId(), "in", usernames).get();
                } else {
                    pushUsersSnap = await adminDb.collection("users").get();
                }

                const subscriptions: any[] = [];
                for (const d of pushUsersSnap.docs) {
                    const data = d.data() as any;
                    if (typeof data.pushSubscription !== "string" || !data.pushSubscription) continue;
                    try {
                        subscriptions.push(JSON.parse(data.pushSubscription));
                    } catch {
                        // Ignore invalid subscriptions.
                    }
                }
                return NextResponse.json({ result: subscriptions });

            // --- USERS & AUTH ---
            case "updateUserStandaloneStatus":
            case "updatePushSubscription":
                if (authName !== payload.userName) throw new Error("Identity mismatch");
                const uRef = adminDb.collection("users").doc(payload.userName);
                if (action === "updateUserStandaloneStatus") await uRef.update({ isStandalone: payload.isStandalone });
                if (action === "updatePushSubscription") await uRef.update({ pushSubscription: JSON.stringify(payload.subscription) });
                return NextResponse.json({ result: true });

            case "updateProfileCustomization":
                if (authName !== payload.userName) throw new Error("Identity mismatch");
                const profileRef = adminDb.collection("users").doc(payload.userName);
                const profileSnap = await profileRef.get();
                if (!profileSnap.exists) throw new Error("المستخدم غير موجود");

                const nextNick = normalizeNickName(payload.nickName, payload.userName);
                if (nextNick.length < 2 || nextNick.length > 24) {
                    throw new Error("الاسم المستعار يجب أن يكون بين 2 و 24 حرف");
                }

                let nextImage: string | null = null;
                if (payload.profileImage === null || payload.profileImage === "") {
                    nextImage = null;
                } else if (typeof payload.profileImage === "string") {
                    if (!payload.profileImage.startsWith("data:image/")) {
                        throw new Error("صيغة الصورة غير مدعومة");
                    }
                    if (payload.profileImage.length > 450000) {
                        throw new Error("حجم الصورة كبير، استخدم صورة أصغر");
                    }
                    nextImage = payload.profileImage;
                } else {
                    throw new Error("بيانات الصورة غير صالحة");
                }

                const nextShowProfileImage = typeof payload.showProfileImage === "boolean"
                    ? payload.showProfileImage
                    : true;

                await profileRef.update({ nickName: nextNick, profileImage: nextImage, showProfileImage: nextShowProfileImage });
                return NextResponse.json({ result: { nickName: nextNick, profileImage: nextImage, showProfileImage: nextShowProfileImage } });

            case "requestPasswordReset":
                if (!VALID_NAMES_RPC.includes(payload.userName)) throw new Error("اسم غير مصرح به");
                const prRef = adminDb.collection("users").doc(payload.userName);
                const prSnap = await prRef.get();
                if (!prSnap.exists) throw new Error("المستخدم غير مسجل بعد");
                // 6-digit code (1,000,000 space vs the old 9,000) + a fresh per-account
                // attempt counter so each new request resets the lockout window.
                const code = randomInt(100000, 1000000).toString();
                await prRef.update({
                    resetCode: code,
                    resetCodeTimestamp: Date.now(),
                    resetCodeAttempts: 0,
                });
                return NextResponse.json({ result: true });

            case "resetPasswordWithCode": {
                if (!VALID_NAMES_RPC.includes(payload.userName)) throw new Error("اسم غير مصرح به");
                requirePassword(payload.newPassword);
                const rpRef = adminDb.collection("users").doc(payload.userName);
                // Atomic: verify + count attempts + lockout inside one transaction so a
                // scripted F12 caller can't race unlimited guesses (IP throttling is
                // spoofable; this per-account counter is not).
                const MAX_RESET_ATTEMPTS = 5;
                const newHashed = await hashPassword(payload.newPassword);
                const resetError = await adminDb.runTransaction(async (tx) => {
                    const snap = await tx.get(rpRef);
                    if (!snap.exists) throw new Error("المستخدم غير مسجل");
                    const d = snap.data() as any;
                    if (!d.resetCode) throw new Error("ما فيه طلب استرجاع نشط — اطلب كود جديد");
                    if (Date.now() - (d.resetCodeTimestamp || 0) > 15 * 60 * 1000) {
                        tx.update(rpRef, { resetCode: null, resetCodeTimestamp: null, resetCodeAttempts: 0 });
                        return "انتهت صلاحية الكود";
                    }
                    const attempts = Number(d.resetCodeAttempts || 0);
                    if (attempts >= MAX_RESET_ATTEMPTS) {
                        tx.update(rpRef, { resetCode: null, resetCodeTimestamp: null, resetCodeAttempts: 0 });
                        return "تجاوزت عدد المحاولات — اطلب كود جديد";
                    }
                    if (String(d.resetCode) !== String(payload.code)) {
                        tx.update(rpRef, { resetCodeAttempts: attempts + 1,
                            ...(attempts + 1 >= MAX_RESET_ATTEMPTS ? { resetCode: null, resetCodeTimestamp: null } : {}) });
                        return `رمز الاسترجاع خاطئ (${MAX_RESET_ATTEMPTS - attempts - 1} محاولات متبقية)`;
                    }
                    tx.update(rpRef, { password: newHashed, resetCode: null, resetCodeTimestamp: null, resetCodeAttempts: 0 });
                    return null;
                });
                if (resetError) throw new Error(resetError);
                await revokeSessions(payload.userName);
                return NextResponse.json({ result: true });
            }

            case "changePassword":
                if (authName !== payload.userName) throw new Error("Identity mismatch");
                requirePassword(payload.newPassword);
                requirePassword(payload.currentPassword);
                const cpRef = adminDb.collection("users").doc(payload.userName);
                const cpSnap = await cpRef.get();
                const validCp = await verifyPassword((cpSnap.data() as any)?.password, payload.currentPassword);
                if (!validCp) throw new Error("كلمة المرور الحالية خاطئة");
                await cpRef.update({ password: await hashPassword(payload.newPassword) });
                await revokeSessions(authName, auth.token);
                return NextResponse.json({ result: true });
                
            case "register":
                if (!VALID_NAMES_RPC.includes(payload.name)) throw new Error("اسم غير مصرح به");
                requirePassword(payload.password);
                const regRef = adminDb.collection("users").doc(payload.name);
                const regSnap = await regRef.get();
                if (regSnap.exists) throw new Error("المستخدم مسجل مسبقاً");
                // حساب عميد انحذف ما يرجع بتسجيل جديد، وإلا ياخذ المنصب أول من يسجّل الاسم.
                if (governance.deans.includes(payload.name)) throw new Error("هذا الحساب ما ينسجّل من هنا");
                const role = "user";
                const hp = await hashPassword(payload.password);
                await regRef.set({ name: payload.name, password: hp, role, registered: true, nickName: payload.name, profileImage: null, showProfileImage: true });
                return NextResponse.json({ result: { name: payload.name, role, registered: true, token: await createSession(payload.name), nickName: payload.name, profileImage: null, showProfileImage: true } });

            case "revokeDeanDevice":
                if (!isAdmin) throw new Error("Dean only");
                const deanRef = adminDb.collection("users").doc("شوكا");
                const deanDoc = await deanRef.get();
                if (!deanDoc.exists) return NextResponse.json({ result: true });
                
                let trustedDevices = (deanDoc.data() as any).trustedDevices || [];
                trustedDevices = trustedDevices.filter((d: any) => d.id !== payload.deviceId);
                await deanRef.update({ trustedDevices });
                return NextResponse.json({ result: true });

            case "submitBathroomReview": {
                // Hisham is the group's official bathroom critic 🚽📝
                if (authName !== "هشام") throw new Error("ريفيوهات الحمامات لهشام فقط 🚽");
                const label = asTrimmedString(payload?.label).slice(0, 200);
                if (!label) throw new Error("اسم الحمام مطلوب");
                const review = asTrimmedString(payload?.review).slice(0, 2000);
                await adminDb.collection("bathroomReviews").doc(restaurantSlug(label)).set({
                    label,
                    review,
                    by: authName,
                    updatedAt: Timestamp.now(),
                }, { merge: true });
                return NextResponse.json({ result: true });
            }

            // Self-diagnostics: lets a member verify their OWN account state without
            // exposing the users collection (which is locked down in firestore.rules).
            case "selfCheck": {
                if (!authName || !userDocData) throw new Error("Unauthorized");
                const sub = userDocData.pushSubscription;
                return NextResponse.json({
                    result: {
                        name: authName,
                        role: isAdmin ? "dean" : "user",
                        registered: Boolean(userDocData.registered),
                        hasPushSubscription: typeof sub === "string" && sub.length > 0,
                        serverTimeMs: Date.now(),
                    },
                });
            }

            // Ratings are SECRET: the client may no longer read the collection directly
            // (firestore.rules denies it). Members get aggregates + who-rated names.
            // Only the dean gets the per-person scores.
            case "getRatingsData": {
                if (!authName) throw new Error("Unauthorized");
                const snap = await adminDb.collection("ratings").get();
                // ما دام التقييم مفتوح، العضو ما يشوف المتوسط ولا مين قيّم. قبل كان يقدر يراقب
                // المجموع وهو يتغير ويطلّع رقم كل واحد بالضبط قبل ما ينقفل التقييم.
                const openWeeks = new Set<string>();
                const seasonWeeks = new Set<string>();
                const allWeeksSnap = await adminDb.collection("weeks").get();
                allWeeksSnap.forEach((d) => {
                    if (isCurrentSeason(d.data())) seasonWeeks.add(d.id);
                    if (!isAdmin && (d.data() as { ratingEnabled?: boolean }).ratingEnabled) openWeeks.add(d.id);
                });
                const weeks: Record<string, { sum: number; count: number; raters: string[] }> = {};
                const byUser: Record<string, { sum: number; count: number }> = {};
                const detail: { weekId: string; userName: string; score: number }[] = [];
                const mine: { weekId: string; score: number; reviewText?: string }[] = []; // your own — always allowed
                // Written reviews. Members read them ANONYMOUSLY (no author, no score)
                // so the "تقييمك سري" promise holds; the dean sees who wrote what.
                const reviews: { weekId: string; text: string; userName?: string; score?: number }[] = [];

                snap.forEach((d) => {
                    const r = d.data() as { weekId?: string; userName?: string; score?: number; reviewText?: string };
                    const weekId = typeof r.weekId === "string" ? r.weekId : "";
                    const who = typeof r.userName === "string" ? r.userName : "";
                    const score = Number(r.score);
                    const review = typeof r.reviewText === "string" ? r.reviewText.trim() : "";
                    if (!weekId || !Number.isFinite(score) || score < 1 || score > 5) return;
                    if (openWeeks.has(weekId)) {
                        if (who === authName) mine.push({ weekId, score, reviewText: review || undefined });
                        return;
                    }

                    if (review) {
                        reviews.push(
                            isAdmin
                                ? { weekId, text: review, userName: who, score }
                                : { weekId, text: review },
                        );
                    }

                    if (!weeks[weekId]) weeks[weekId] = { sum: 0, count: 0, raters: [] };
                    weeks[weekId].sum += score;
                    weeks[weekId].count += 1;
                    if (who && !weeks[weekId].raters.includes(who)) weeks[weekId].raters.push(who);

                    if (who && who !== "System_Import" && seasonWeeks.has(weekId)) {
                        if (!byUser[who]) byUser[who] = { sum: 0, count: 0 };
                        byUser[who].sum += score;
                        byUser[who].count += 1;
                    }
                    if (who === authName) mine.push({ weekId, score, reviewText: review || undefined });
                    if (isAdmin) detail.push({ weekId, userName: who, score });
                });

                if (!isAdmin) {
                    // مقيّم أو اثنين: الاسم مع المتوسط يكشف الرقم، فنخفي الأسماء.
                    Object.values(weeks).forEach((w) => { if (w.count < 3) w.raters = []; });
                    // متوسط كل مقيّم مقرّب، عشان الفرق قبل القفل وبعده ما يكشف آخر تقييم.
                    Object.values(byUser).forEach((u) => { u.sum = (Math.round((u.sum / u.count) * 10) / 10) * u.count; });
                }

                return NextResponse.json({
                    result: { weeks, byUser, mine, reviews, isDean: isAdmin, detail: isAdmin ? detail : undefined },
                });
            }

            // "Did I already rate this week?" — about YOURSELF only.
            case "haveIRated": {
                if (!authName) throw new Error("Unauthorized");
                const weekId = asTrimmedString(payload?.weekId);
                if (!weekId) throw new Error("weekId required");
                const snap = await adminDb
                    .collection("ratings")
                    .where("weekId", "==", weekId)
                    .where("userName", "==", authName)
                    .limit(1)
                    .get();
                return NextResponse.json({ result: !snap.empty });
            }

            // ═══════════ 🔒 التقييمات المفتوحة ═══════════
            // لا شيء يُغلق التقييم تلقائياً، فتبقى أسابيع قديمة مفتوحة للأبد
            // ويُقيّمها الأعضاء بعد شهور. هذي أدوات العميد ليراها ويقفلها.
            // 📜 سجل الموقع وفحص التقييمات: للعميد ونائبه
            case "getAuditLog": {
                if (!isAdmin) throw new Error("Dean only");
                return NextResponse.json({ result: await readAudit(Number(payload?.before) || undefined) });
            }

            // 📜 الدستور: العميد ونائبه يحررونه، وكل نسخة قديمة تنحفظ
            case "setConstitution": {
                if (!isAdmin) throw new Error("Dean only");
                const next = cleanConstitution(payload);
                const currentRef = adminDb.collection("appConfig").doc("constitution");
                const saved = await adminDb.runTransaction(async (tx) => {
                    const snap = await tx.get(currentRef);
                    const current = snap.exists ? (snap.data() as any) : null;
                    const rev = Number(current?.rev || 0);
                    if (Number(payload?.rev) !== rev) throw new Error("الدستور تعدّل وأنت تكتب. انسخ تعديلك، وافتح الدستور من جديد");
                    if (current) tx.set(adminDb.collection("constitutionHistory").doc(String(rev)), current);
                    tx.set(currentRef, { ...next, rev: rev + 1, updatedAt: Date.now(), updatedBy: authName });
                    return { rev: rev + 1, changed: changedArticles(current?.articles, next.articles) };
                });
                ctx.note = { text: saved.changed.length ? `عدّل الدستور: ${saved.changed.slice(0, 5).join("، ")}${saved.changed.length > 5 ? ` و${saved.changed.length - 5} غيرها` : ""}` : "حفظ الدستور" };
                return NextResponse.json({ result: { rev: saved.rev } });
            }

            case "getConstitutionHistory": {
                if (!isAdmin) throw new Error("Dean only");
                const old = await adminDb.collection("constitutionHistory").orderBy("rev", "desc").limit(20).get();
                return NextResponse.json({ result: old.docs.map((d) => d.data()) });
            }

            case "checkRatings": {
                if (!isAdmin) throw new Error("Dean only");
                return NextResponse.json({ result: await checkRatings() });
            }

            case "listOpenRatings": {
                if (!isAdmin) throw new Error("Dean only");
                return NextResponse.json({ result: await listOpenRatingWeeks() });
            }

            case "closeRatings": {
                if (!isAdmin) throw new Error("Dean only");
                const ids = Array.isArray(payload?.weekIds) ? payload.weekIds : [];
                return NextResponse.json({ result: await closeRatingForWeeks(ids) });
            }

            // ═══════════ 📊 القائمة المصححة ═══════════
            // تُحسب في السيرفر لأن المادة (13) تحتاج هوية المقيّمين وهي سرّية.
            // المخرَج أرقام مجمّعة فقط. 🗑️ للحذف: REMOVED_FEATURES.md
            case "getCorrectedLeaderboard": {
                if (!authName) throw new Error("Unauthorized");
                return NextResponse.json({ result: await computeCorrectedRanking(isAdmin) });
            }

            // إعلان/إلغاء زوج تنحٍّ (المادة 13) — العميد فقط
            case "setRecusedPairs": {
                if (!isAdmin) throw new Error("Dean only");
                const raw = Array.isArray(payload?.pairs) ? payload.pairs : [];
                const pairs = raw
                    .filter((p: unknown) => Array.isArray(p) && p.length === 2
                        && p.every((n: unknown) => typeof n === "string" && VALID_NAMES_RPC.includes(n)))
                    .filter((p: string[]) => p[0] !== p[1])
                    .slice(0, 10);
                await adminDb.collection("appConfig").doc("main")
                    .set({ recusedPairs: pairs, updatedAt: Timestamp.now() }, { merge: true });
                return NextResponse.json({ result: { pairs } });
            }

            // ═══════════ 🔧 وضع الصيانة ═══════════
            // العلم يُخزَّن في appConfig/main.maintenance — وهي مقروءة من العميل
            // (بقواعد Firestore) عشان الصفحة تتحدّث فوراً عند كل واحد بدون تحديث.
            // الكتابة للعميد فقط عبر هنا. 🗑️ للحذف: REMOVED_FEATURES.md
            case "setMaintenance": {
                if (!isAdmin) throw new Error("Dean only");
                const active = Boolean(payload?.active);
                const note = asTrimmedString(payload?.note).slice(0, 300);
                await adminDb.collection("appConfig").doc("main").set({
                    maintenance: {
                        active,
                        note: note || null,
                        startedAt: active ? Timestamp.now() : null,
                        startedBy: active ? (authName as string) : null,
                    },
                    updatedAt: Timestamp.now(),
                }, { merge: true });
                return NextResponse.json({ result: { active } });
            }

            // ═══════════ 💾 النسخ الاحتياطية للتقييمات ═══════════
            // للعميد فقط. 🗑️ للحذف: REMOVED_FEATURES.md
            case "backupCreate": {
                if (!isAdmin) throw new Error("Dean only");
                const label = asTrimmedString(payload?.label) || "نسخة يدوية";
                return NextResponse.json({ result: await createBackup(authName as string, label) });
            }

            case "backupList": {
                if (!isAdmin) throw new Error("Dean only");
                return NextResponse.json({ result: await listBackups() });
            }

            case "backupRestore": {
                if (!isAdmin) throw new Error("Dean only");
                const id = asTrimmedString(payload?.backupId);
                if (!id) throw new Error("Missing backupId");
                return NextResponse.json({ result: await restoreBackup(id, authName as string) });
            }

            case "backupDelete": {
                if (!isAdmin) throw new Error("Dean only");
                const id = asTrimmedString(payload?.backupId);
                if (!id) throw new Error("Missing backupId");
                return NextResponse.json({ result: await deleteBackup(id) });
            }

            // ═══════════ طلعة السبت السرّية ═══════════
            // Everything is server-gated: the collections are closed to clients, so
            // a member with no access can't even read that an outing exists.
            case "saturdayGetState": {
                if (!authName) throw new Error("Unauthorized");
                const cfgRef = adminDb.collection("saturdayConfig").doc("main");
                const cfgSnap = await cfgRef.get();
                const cfg = (cfgSnap.exists ? cfgSnap.data() : {}) as {
                    allowedMembers?: string[]; constitution?: string; introSeenBy?: string[];
                };
                const allowedMembers = Array.isArray(cfg.allowedMembers) ? cfg.allowedMembers : [];
                const isSaturdayDean = authName === SATURDAY_DEAN;
                const hasAccess = isSaturdayDean || allowedMembers.includes(authName);

                if (!hasAccess) {
                    return NextResponse.json({
                        result: { hasAccess: false, isSaturdayDean: false, allowedMembers: [], constitution: "", introSeen: true, current: null, history: [] },
                    });
                }

                // Auto-create this week's Saturday (idempotent — the key IS the doc id).
                const key = currentSaturdayKey();
                const outRef = adminDb.collection("saturdayOutings").doc(key);
                const outSnap = await outRef.get();
                if (!outSnap.exists) {
                    await outRef.set({ key, status: "open", responses: {}, note: "", createdAtMs: Date.now() });
                }
                const current = (await outRef.get()).data();

                const histSnap = await adminDb.collection("saturdayOutings").get();
                const history = histSnap.docs
                    .map((d) => d.data())
                    .filter((o) => o?.key && o.key !== key)
                    .sort((a, b) => String(b.key).localeCompare(String(a.key)))
                    .slice(0, 20);

                return NextResponse.json({
                    result: {
                        hasAccess: true,
                        isSaturdayDean,
                        allowedMembers,
                        constitution: typeof cfg.constitution === "string" ? cfg.constitution : "",
                        introSeen: Array.isArray(cfg.introSeenBy) ? cfg.introSeenBy.includes(authName) : false,
                        current,
                        history,
                    },
                });
            }

            case "saturdaySetAccess": {
                if (authName !== SATURDAY_DEAN) throw new Error("عميد السبت فقط");
                const list = Array.isArray(payload?.allowedMembers) ? payload.allowedMembers : [];
                const clean = list
                    .map((n: unknown) => asTrimmedString(n))
                    .filter((n: string) => VALID_NAMES_RPC.includes(n) && n !== SATURDAY_DEAN);
                await adminDb.collection("saturdayConfig").doc("main").set(
                    { allowedMembers: clean, updatedAt: Timestamp.now() }, { merge: true },
                );
                return NextResponse.json({ result: clean });
            }

            case "saturdaySetConstitution": {
                if (authName !== SATURDAY_DEAN) throw new Error("عميد السبت فقط");
                const text = asTrimmedString(payload?.constitution).slice(0, 8000);
                await adminDb.collection("saturdayConfig").doc("main").set(
                    { constitution: text, updatedAt: Timestamp.now() }, { merge: true },
                );
                return NextResponse.json({ result: true });
            }

            case "saturdayMarkIntroSeen": {
                if (!authName) throw new Error("Unauthorized");
                await adminDb.collection("saturdayConfig").doc("main").set(
                    { introSeenBy: admin.firestore.FieldValue.arrayUnion(authName) }, { merge: true },
                );
                return NextResponse.json({ result: true });
            }

            // Each member says whether they're coming AND the time THEY will arrive.
            case "saturdayRespond": {
                if (!authName) throw new Error("Unauthorized");
                const cfgSnap = await adminDb.collection("saturdayConfig").doc("main").get();
                const allowed = (cfgSnap.exists ? (cfgSnap.data()?.allowedMembers as string[]) : []) || [];
                if (authName !== SATURDAY_DEAN && !allowed.includes(authName)) throw new Error("ما عندك وصول لطلعة السبت");

                const key = asTrimmedString(payload?.key) || currentSaturdayKey();
                const coming = Boolean(payload?.coming);
                const rawTime = payload?.time;
                const time = coming && isValidTime(rawTime) ? rawTime : null;
                if (coming && !time) throw new Error("حدد الساعة (مثال 20:30)");

                // Nested-map merge (not a dotted key — that would create a literal
                // field named "responses.NAME"), and set() also creates the doc if
                // this is the first response of the week.
                await adminDb.collection("saturdayOutings").doc(key).set(
                    {
                        key,
                        status: "open",
                        responses: { [authName]: { coming, time, atMs: Date.now() } },
                    },
                    { merge: true },
                );
                return NextResponse.json({ result: true });
            }

            case "saturdaySetNote": {
                if (authName !== SATURDAY_DEAN) throw new Error("عميد السبت فقط");
                const key = asTrimmedString(payload?.key);
                if (!key) throw new Error("key required");
                const note = asTrimmedString(payload?.note).slice(0, 2000);
                await adminDb.collection("saturdayOutings").doc(key).set({ key, note }, { merge: true });
                return NextResponse.json({ result: true });
            }

            case "saturdaySetStatus": {
                if (authName !== SATURDAY_DEAN) throw new Error("عميد السبت فقط");
                const key = asTrimmedString(payload?.key) || currentSaturdayKey();
                const status = asTrimmedString(payload?.status);
                if (status !== "open" && status !== "cancelled") throw new Error("حالة غير صالحة");
                await adminDb.collection("saturdayOutings").doc(key).set({ key, status }, { merge: true });
                return NextResponse.json({ result: true });
            }

            case "recordVisit":
                const today = new Date().toISOString().split("T")[0];
                await adminDb.collection("siteVisits").add({ date: today, timestamp: Timestamp.now() });
                return NextResponse.json({ result: true });

            case "recordActivity": {
                if (!authName) throw new Error("Unauthorized");
                const tab = asTrimmedString(payload?.tab);
                const seconds = Number(payload?.seconds);
                const VALID_TABS = ["week", "leaderboard", "bathroom", "map", "more"];
                if (!VALID_TABS.includes(tab)) {
                    throw new Error("Invalid tab");
                }
                // Cap a single flush at 15 minutes to guard against bad clients.
                if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 900) {
                    throw new Error("Invalid seconds");
                }
                const monthKey = new Date().toISOString().slice(0, 7); // YYYY-MM
                const increment = admin.firestore.FieldValue.increment(Math.round(seconds));
                const activityRef = adminDb.collection("userActivity").doc(authName);
                await activityRef.set(
                    {
                        userName: authName,
                        lastSeenAt: Timestamp.now(),
                        monthly: {
                            [monthKey]: {
                                totalSeconds: increment,
                                tabSeconds: {
                                    [tab]: increment,
                                },
                            },
                        },
                    },
                    { merge: true }
                );
                return NextResponse.json({ result: true });
            }
                
            case "importHistory":
                if (!isAdmin) throw new Error("Dean only");
                const { weeksToImport } = payload;
                // Cleanup existing
                const wSnap = await adminDb.collection("weeks").get();
                for (const d of wSnap.docs) if (d.id.startsWith("history_week_")) await adminDb.collection("weeks").doc(d.id).delete();
                const rSnap = await adminDb.collection("ratings").get();
                for (const r of rSnap.docs) if (r.id.startsWith("rating_history_week_")) await adminDb.collection("ratings").doc(r.id).delete();
                // Import new
                let added = 0;
                for (const w of weeksToImport) {
                    const cAt = Timestamp.fromDate(new Date(`2025-01-0${w.weekNumber}T00:00:00Z`));
                    await adminDb.collection("weeks").doc(w.id).set({ ...w, createdAt: cAt });
                    await adminDb.collection("ratings").doc(`rating_${w.id}`).set({ weekId: w.id, userName: "System_Import", score: w.historicalAverageRating, createdAt: cAt });
                    added++;
                }
                return NextResponse.json({ result: added });

            case "deleteWeek": {
                if (!isAdmin) throw new Error("Dean only");
                const { weekNumber } = payload;
                if (!Number.isInteger(weekNumber)) throw new Error("Invalid week number");

                // weekNumber is NOT unique (junk/manual edits duplicate it), so
                // deleting "the first match" could nuke the wrong week + its ratings.
                // Refuse when ambiguous — the dean deletes by id via deleteWeekById.
                const weekQuery = await adminDb.collection("weeks").where("weekNumber", "==", weekNumber).get();
                const inSeason = weekQuery.docs.filter((d) => isCurrentSeason(d.data()));
                if (inSeason.length === 0) {
                    return NextResponse.json({ error: `Week ${weekNumber} not found` }, { status: 404 });
                }
                if (inSeason.length > 1) {
                    return NextResponse.json({ error: `أكثر من أسبوع يحمل الرقم ${weekNumber} — احذف بالمعرّف (id) من منظّم الدورات` }, { status: 409 });
                }

                const weekDoc = inSeason[0];
                const weekId = weekDoc.id;

                const ratingsQuery = await adminDb.collection("ratings").where("weekId", "==", weekId).get();
                
                const batch = adminDb.batch();
                let deletedRatingsCount = 0;
                ratingsQuery.forEach(doc => {
                    batch.delete(doc.ref);
                    deletedRatingsCount++;
                });

                batch.delete(weekDoc.ref);
                await batch.commit();

                return NextResponse.json({ result: { deletedWeekId: weekId, deletedRatingsCount } });
            }


            // ---------- RESTAURANT MAP ----------
            case "setRestaurantLocation": {
                if (!authName) throw new Error("Unauthorized");
                const name = asTrimmedString(payload?.name);
                const lat = Number(payload?.lat);
                const lng = Number(payload?.lng);
                if (!name) throw new Error("اسم المطعم مطلوب");
                if (!Number.isFinite(lat) || Math.abs(lat) > 90) throw new Error("خط عرض غير صالح");
                if (!Number.isFinite(lng) || Math.abs(lng) > 180) throw new Error("خط طول غير صالح");

                const address = asTrimmedString(payload?.address).slice(0, 300) || null;
                const mapsUrl = asTrimmedString(payload?.mapsUrl).slice(0, 600) || null;

                const slug = restaurantSlug(name);

                await adminDb.collection("restaurantLocations").doc(slug).set(
                    {
                        name,
                        lat,
                        lng,
                        address,
                        mapsUrl,
                        addedBy: authName,
                        updatedAt: Timestamp.now(),
                    },
                    { merge: true }
                );
                return NextResponse.json({ result: true });
            }

            case "deleteRestaurantLocation": {
                if (!authName) throw new Error("Unauthorized");
                const name = asTrimmedString(payload?.name);
                if (!name) throw new Error("اسم المطعم مطلوب");
                const slug = restaurantSlug(name);
                const ref = adminDb.collection("restaurantLocations").doc(slug);
                const snap = await ref.get();
                if (!snap.exists) return NextResponse.json({ result: true });
                const data = snap.data() as any;
                if (data?.addedBy !== authName && !isAdmin) {
                    throw new Error("غير مصرح لك بحذف هذا الموقع");
                }
                await ref.delete();
                return NextResponse.json({ result: true });
            }

            case "mergeRestaurantNames": {
                if (!isAdmin) throw new Error("Dean only");
                const toName = asTrimmedString(payload?.toName);
                const rawFrom: unknown = payload?.fromNames;
                if (!toName) throw new Error("الاسم الجديد مطلوب");
                if (!Array.isArray(rawFrom)) throw new Error("قائمة الأسماء مطلوبة");

                // Normalize + dedupe the source names; drop any equal to the target.
                const fromNames = Array.from(
                    new Set(
                        rawFrom
                            .map((n) => asTrimmedString(n))
                            .filter((n) => n && n !== toName)
                    )
                ).slice(0, 100);
                if (fromNames.length === 0) throw new Error("لا يوجد أسماء لدمجها");

                // Update every week whose restaurant matches one of the source names.
                // Firestore "in" allows max 30 values, so query in chunks.
                const matchedDocs: admin.firestore.QueryDocumentSnapshot[] = [];
                for (let i = 0; i < fromNames.length; i += 30) {
                    const chunk = fromNames.slice(i, i + 30);
                    const snap = await adminDb.collection("weeks").where("restaurant", "in", chunk).get();
                    snap.forEach((d) => matchedDocs.push(d));
                }

                let updatedWeeks = 0;
                for (let i = 0; i < matchedDocs.length; i += 400) {
                    const batch = adminDb.batch();
                    for (const doc of matchedDocs.slice(i, i + 400)) {
                        batch.update(doc.ref, { restaurant: toName });
                        updatedWeeks++;
                    }
                    await batch.commit();
                }

                // Migrate the map location: keep the target's location if it has one,
                // otherwise adopt the first source location; then delete the source docs.
                const toLocRef = adminDb.collection("restaurantLocations").doc(restaurantSlug(toName));
                const toLocSnap = await toLocRef.get();
                let targetHasLocation = toLocSnap.exists;
                for (const fromName of fromNames) {
                    const fromRef = adminDb.collection("restaurantLocations").doc(restaurantSlug(fromName));
                    const fromSnap = await fromRef.get();
                    if (!fromSnap.exists) continue;
                    if (!targetHasLocation) {
                        const d = fromSnap.data() as any;
                        await toLocRef.set(
                            {
                                name: toName,
                                lat: d?.lat,
                                lng: d?.lng,
                                address: d?.address ?? null,
                                mapsUrl: d?.mapsUrl ?? null,
                                addedBy: d?.addedBy ?? authName,
                                updatedAt: Timestamp.now(),
                            },
                            { merge: true }
                        );
                        targetHasLocation = true;
                    }
                    await fromRef.delete();
                }

                return NextResponse.json({ result: { updatedWeeks, mergedNames: fromNames.length } });
            }

            // ---------- IMPROMPTU MEETUP ("أنا فاضي") ----------
            case "startImpromptuMeetup": {
                if (!authName) throw new Error("Unauthorized");
                const message = asTrimmedString(payload?.message).slice(0, 120);

                // Auto-fail any stale "open" meetups (past expiry) so we don't block new ones.
                const now = Date.now();
                const staleSnap = await adminDb
                    .collection("impromptuMeetups")
                    .where("status", "==", "open")
                    .get();
                const staleBatch = adminDb.batch();
                let staleCount = 0;
                staleSnap.forEach((d) => {
                    const data = d.data() as any;
                    if (data.expiresAtMs < now) {
                        staleBatch.update(d.ref, { status: "failed", resolvedAt: now });
                        staleCount++;
                    }
                });
                if (staleCount > 0) await staleBatch.commit();

                // Reject if a fresh "open" meetup already exists.
                const freshSnap = await adminDb
                    .collection("impromptuMeetups")
                    .where("status", "==", "open")
                    .limit(1)
                    .get();
                if (!freshSnap.empty) {
                    throw new Error("في لقاء مفاجئ مفتوح حالياً — انتظر يخلص");
                }

                const newRef = adminDb.collection("impromptuMeetups").doc();
                await newRef.set({
                    initiator: authName,
                    message,
                    createdAtMs: now,
                    expiresAtMs: now + 15 * 60 * 1000,
                    status: "open",
                    responses: {},
                    threshold: 3,
                    resolvedAt: null,
                });

                // Fire-and-forget push notification to all members.
                sendPushNotification(
                    {
                        title: `🚨 ${authName} فاضي!`,
                        body: message
                            ? `"${message}" — مين معاه؟ ردّ خلال 15 دقيقة`
                            : "فاضي بكير، مين معاه؟ ردّ خلال 15 دقيقة",
                        type: "impromptu-meetup",
                        tag: `impromptu-${newRef.id}`,
                        url: "/?tab=week",
                        payload: { meetupId: newRef.id },
                    },
                    {}
                ).catch((err) => {
                    console.error("Failed to send impromptu start notification:", err);
                });

                return NextResponse.json({ result: { meetupId: newRef.id } });
            }

            case "respondImpromptuMeetup": {
                if (!authName) throw new Error("Unauthorized");
                const meetupId = asTrimmedString(payload?.meetupId);
                const status = asTrimmedString(payload?.status);
                if (!meetupId) throw new Error("missing meetupId");
                if (!["free", "busy", "maybe"].includes(status)) throw new Error("invalid status");

                const ref = adminDb.collection("impromptuMeetups").doc(meetupId);
                const beforeWasOpen = await adminDb.runTransaction(async (tx) => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw new Error("Meetup not found");
                    const data = snap.data() as any;

                    if (data.initiator === authName) throw new Error("أنت اللي بدا اللقاء");
                    if (data.status !== "open") throw new Error("اللقاء انتهى");
                    if (Date.now() > data.expiresAtMs) {
                        tx.update(ref, { status: "failed", resolvedAt: Date.now() });
                        throw new Error("انتهى الوقت");
                    }

                    const responses = { ...(data.responses || {}) };
                    responses[authName] = { status, atMs: Date.now() };

                    // Recompute free count (initiator counts as 1).
                    let freeCount = 1;
                    for (const [n, r] of Object.entries(responses)) {
                        if (n !== data.initiator && (r as any).status === "free") freeCount++;
                    }

                    const updates: Record<string, unknown> = { responses };
                    if (freeCount >= (data.threshold || 3)) {
                        updates.status = "succeeded";
                        updates.resolvedAt = Date.now();
                    }
                    tx.update(ref, updates);
                    return data.status === "open" && updates.status === "succeeded";
                });

                if (beforeWasOpen) {
                    sendPushNotification(
                        {
                            title: "🎉 اللقاء تأكد!",
                            body: "3+ أعضاء فاضيين. نسّقوا في الواتساب",
                            type: "impromptu-meetup",
                            tag: `impromptu-success-${meetupId}`,
                            url: "/?tab=week",
                            payload: { meetupId },
                        },
                        {}
                    ).catch((err) => console.error("impromptu success push failed:", err));
                }

                return NextResponse.json({ result: true });
            }

            case "cancelImpromptuMeetup": {
                if (!authName) throw new Error("Unauthorized");
                const meetupId = asTrimmedString(payload?.meetupId);
                if (!meetupId) throw new Error("missing meetupId");
                const ref = adminDb.collection("impromptuMeetups").doc(meetupId);
                const snap = await ref.get();
                if (!snap.exists) throw new Error("Meetup not found");
                const data = snap.data() as any;
                if (data.initiator !== authName && !isAdmin) {
                    throw new Error("اللي بدا اللقاء يقدر يلغيه فقط");
                }
                if (data.status !== "open") return NextResponse.json({ result: true });
                await ref.update({ status: "canceled", resolvedAt: Date.now() });
                return NextResponse.json({ result: true });
            }

            // ---------- AI OUTING PLANNER ----------
            case "planOuting": {
                if (!authName) throw new Error("Unauthorized");
                const query = asTrimmedString(payload?.query).slice(0, 200);

                // Build the set of restaurant names the group has already visited
                // (completed weeks) so the planner can prefer new / familiar places.
                const visitedNames = new Set<string>();
                const weeksSnap = await adminDb
                    .collection("weeks")
                    .where("status", "==", "completed")
                    .get();
                weeksSnap.forEach((d) => {
                    const r = (d.data() as any)?.restaurant;
                    if (typeof r === "string" && r.trim()) {
                        visitedNames.add(r.normalize("NFKC").replace(/ـ/g, "").replace(/\s+/g, " ").trim().toLowerCase());
                    }
                });

                const result = planOuting(query, visitedNames, 175);
                return NextResponse.json({ result });
            }

            // ---------- STYLE PREFERENCE VOTE ----------
            case "voteStylePreference": {
                if (!authName) throw new Error("Unauthorized");
                const style = asTrimmedString(payload?.style);
                const VALID_STYLES = ["minimal", "glass", "editorial", "pastel", "current", "neon", "brutalist", "luxe", "comic", "aurora", "stories", "console", "bento"];
                if (!VALID_STYLES.includes(style)) throw new Error("ستايل غير معروف");
                await adminDb.collection("stylePreferences").doc(authName).set({
                    userName: authName,
                    style,
                    votedAt: Timestamp.now(),
                });
                return NextResponse.json({ result: true });
            }

        }
        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    } catch (error: any) {
        console.error(`RPC Error (${(error as any)?.action || 'unknown'}):`, error);
        return NextResponse.json({ error: error.message || "An unexpected error occurred." }, { status: 500 });
    }
}
