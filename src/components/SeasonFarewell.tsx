/*
 * 🤖 نكتة الذكاء الاصطناعي:
 * سألوا كلود: "وش شعورك والعميد يسلّم التاج؟"
 * قال: "عادي، أنا كل محادثة جديدة أسلّم الذاكرة كلها وما أحد سوّى لي حفل 😂👑"
 */

import { Lalezar, Readex_Pro } from "next/font/google";
import SeasonAnnounceButton from "./SeasonAnnounceButton";
import s from "./SeasonFarewell.module.css";

const display = Lalezar({ subsets: ["arabic", "latin"], weight: "400", variable: "--farewell-display" });
const text = Readex_Pro({ subsets: ["arabic", "latin"], weight: ["400", "600"], variable: "--farewell-text" });

const NUMBERS = [
    ["39", "طلعة"],
    ["33", "مكان"],
    ["190", "حضور"],
];

/** ختم مسنّن مثل طوابع عرض الحفل */
function seal(cx: number, cy: number, r: number, teeth = 22) {
    return Array.from({ length: teeth * 2 }, (_, i) => {
        const a = (Math.PI * i) / teeth;
        const d = i % 2 ? r * 0.92 : r;
        return `${(cx + d * Math.cos(a)).toFixed(1)},${(cy + d * Math.sin(a)).toFixed(1)}`;
    }).join(" ");
}

function Crown() {
    return (
        <>
            <path d="M-46 30 L-58 -26 L-24 4 L0 -42 L24 4 L58 -26 L46 30Z" fill="#F9B233" />
            <path d="M0 -42 L24 4 L58 -26 L46 30 L0 30Z" fill="#E39A1B" />
            <rect x="-47" y="34" width="94" height="14" rx="4" fill="#F9B233" />
            <circle cx="-58" cy="-30" r="7" fill="#FBDDB0" />
            <circle cx="0" cy="-47" r="8" fill="#FBDDB0" />
            <circle cx="58" cy="-30" r="7" fill="#FBDDB0" />
        </>
    );
}

export default function SeasonFarewell() {
    return (
        <div role="main" className={`${s.page} ${display.variable} ${text.variable}`}>
            <div className={s.stage}>
                <svg viewBox="8 28 772 378" className={s.art} role="img" aria-label="التاج ينتقل من العميد شوكا إلى العميد خالد، ومعه طلال نائب العميد">
                    <path d="M640 150 C 590 20, 370 20, 322 118" fill="none" stroke="#FBDDB0" strokeWidth="5" strokeLinecap="round" strokeDasharray="2 16" />

                    <polygon points={seal(646, 268, 126)} fill="#0AA77E" />
                    <circle cx="646" cy="268" r="98" fill="none" stroke="#FBDDB0" strokeWidth="3" />
                    <text x="646" y="284" className={s.name}>شوكا</text>
                    <text x="646" y="322" className={s.year}>عميد 2026</text>

                    <polygon points={seal(316, 268, 126)} fill="#FBDDB0" />
                    <circle cx="316" cy="268" r="98" fill="none" stroke="#17224D" strokeWidth="3" />
                    <text x="316" y="284" className={`${s.name} ${s.dark}`}>خالد</text>
                    <text x="316" y="322" className={`${s.year} ${s.dark}`}>عميد 2027</text>

                    <polygon points={seal(106, 306, 94, 18)} fill="#EE402B" />
                    <circle cx="106" cy="306" r="73" fill="none" stroke="#FBDDB0" strokeWidth="3" />
                    <text x="106" y="316" className={`${s.name} ${s.deputy}`}>طلال</text>
                    <text x="106" y="345" className={`${s.year} ${s.deputyYear}`}>نائب العميد</text>

                    <g className={s.crown}><g transform="scale(1.15)"><Crown /></g></g>
                </svg>
            </div>

            <section className={s.words}>
                <h1>مبروك علينا، خلصنا سنة 2026</h1>
                <p>
                    انتهى دستور هالسنة برئاسة العميد <strong>شوكا</strong>. شكراً لكل ملك اختار، ولكل واحد حضر،
                    ولكل واحد قيّم بضمير.
                </p>
                <dl className={s.numbers}>
                    {NUMBERS.map(([n, l]) => (
                        <div key={l}><dt>{l}</dt><dd>{n}</dd></div>
                    ))}
                </dl>
            </section>

            <section className={s.next}>
                <h2>الدستور بيد خالد، ونائبه طلال</h2>
                <p>من السنة الجاية العميد خالد الزير، ونائب العميد طلال التميمي. انتظروا النقلة الجاية، وشكراً لكم.</p>
                <SeasonAnnounceButton />
            </section>
        </div>
    );
}
