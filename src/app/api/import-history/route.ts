/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * الباب كان مكتوب عليه "للعميد" بس مفتوح للكل!
 * كلود قال: "اللوحة مو قفل يا جماعة 😂🚪"
 */
import { NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import * as admin from 'firebase-admin';
import { authenticateServerRequest } from '@/lib/serverRequestAuth';

// Expected input structure from the JSON
interface HistoricalWeekInput {
    id: string; // E.g., "week_1", "week_2" to keep order
    cycleNumber: number;
    weekNumber: number;
    king: string | null;
    isRandom: boolean;
    day: "الخميس" | "الجمعة" | null;
    restaurant: string | null;
    activity: string | null;
    absentees: string[]; // List of names that did NOT attend
    ratingScore?: number; // Optional, to inject historical ratings if wanted later, though simplified here.
    dateStr: string; // ISO date string or timestamp approximation to preserve sorting
}

export async function POST(req: Request) {
    try {
        const auth = await authenticateServerRequest(req, { allowAdminKey: true, allowedRoles: ["dean"] });
        if (!auth.ok) {
            return NextResponse.json({ error: auth.error }, { status: auth.status });
        }

        const body = await req.json();
        const { weeks } = body;

        if (!Array.isArray(weeks)) {
            return NextResponse.json({ error: "Weeks must be an array" }, { status: 400 });
        }

        const stats: { added: number; errors: string[] } = { added: 0, errors: [] };

        for (const weekData of weeks as HistoricalWeekInput[]) {
            try {
                // Ensure the date is parsed as a Timestamp for Firestore sorting
                const dateParsed = new Date(weekData.dateStr);
                const createdAt = admin.firestore.Timestamp.fromDate(isNaN(dateParsed.getTime()) ? new Date() : dateParsed);
                
                // Construct the WeekSession object matching services.ts
                const newWeek = {
                    king: weekData.king,
                    isRandom: weekData.isRandom,
                    cycleNumber: weekData.cycleNumber,
                    weekNumber: weekData.weekNumber,
                    day: weekData.day,
                    restaurant: weekData.restaurant,
                    activity: weekData.activity,
                    status: "completed", // Always completed for history
                    ratingEnabled: false,
                    absentees: weekData.absentees || [],
                    responded: [], // Historical, so response array doesn't matter much
                    createdAt: createdAt
                };

                await adminDb.collection("weeks").doc(weekData.id).set(newWeek);
                stats.added++;

                // Optional: We could also inject average ratings into the 'ratings' collection 
                // if they provide a 'ratingScore', but keeping it simple for now as requested.

            } catch (err: any) {
                stats.errors.push(`Error on week ${weekData.weekNumber}: ${err.message}`);
            }
        }

        return NextResponse.json({ success: true, stats });

    } catch (e: any) {
        return NextResponse.json({ error: e.message || "Failed to parse JSON" }, { status: 500 });
    }
}
