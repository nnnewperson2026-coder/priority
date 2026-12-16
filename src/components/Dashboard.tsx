import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bot,
  CalendarDays,
  CheckSquare,
  GraduationCap,
  Sparkles,
} from 'lucide-react';

export type DashboardPageId =
  | 'dashboard'
  | 'today'
  | 'subjects'
  | 'schedule'
  | 'grades'
  | 'homework'
  | 'flashcards'
  | 'ai';

interface DashboardProps {
  onNavigate?: (page: DashboardPageId) => void;
}

const DATA_SYNC_EVENT = 'priority:data-updated';
const SCHEDULE_HYDRATED_EVENT = 'priority:schedule-hydrated';

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function clampGrade1to10(value: number): number {
  const rounded = Math.round(value);
  if (rounded < 1) return 1;
  if (rounded > 10) return 10;
  return rounded;
}

function roundRb(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  return fraction >= 0.5 - 1e-9
    ? clampGrade1to10(floor + 1)
    : clampGrade1to10(floor);
}

interface StoredSubjectLite {
  id: string;
  name: string;
  q1: number | null;
  q2: number | null;
  q3: number | null;
  q4: number | null;
  yearGrade: number | null;
}

function readDashboardSnapshot() {
  let desiredAverage = 8.0;
  let activeQuarter = 1;
  let completedQuartersCount = 0;
  let yearCalculated = false;
  let subjects: StoredSubjectLite[] = [];

  try {
    const rawSubj = window.localStorage.getItem('priority_subjects_rb_v1');
    if (rawSubj) {
      const parsed = JSON.parse(rawSubj) as {
        desiredAverage?: unknown;
        completedQuarters?: unknown;
        yearCalculated?: unknown;
        subjects?: unknown;
      };

      if (
        typeof parsed.desiredAverage === 'number' &&
        Number.isFinite(parsed.desiredAverage)
      ) {
        desiredAverage = Math.min(
          10,
          Math.max(1, Number(parsed.desiredAverage.toFixed(1)))
        );
      }

      const doneList = Array.isArray(parsed.completedQuarters)
        ? parsed.completedQuarters.filter(
            (q): q is 1 | 2 | 3 | 4 => q === 1 || q === 2 || q === 3 || q === 4
          )
        : [];
      completedQuartersCount = doneList.length;
      activeQuarter = Math.min(4, completedQuartersCount + 1);
      yearCalculated = Boolean(parsed.yearCalculated) && completedQuartersCount === 4;

      if (Array.isArray(parsed.subjects)) {
        subjects = parsed.subjects
          .filter(
            (s): s is Record<string, unknown> => typeof s === 'object' && s !== null
          )
          .map((s, idx) => ({
            id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `s-${idx}`,
            name:
              typeof s.name === 'string' && s.name.trim()
                ? s.name.trim()
                : `Предмет ${idx + 1}`,
            q1:
              typeof s.q1 === 'number' && Number.isFinite(s.q1)
                ? clampGrade1to10(s.q1)
                : null,
            q2:
              typeof s.q2 === 'number' && Number.isFinite(s.q2)
                ? clampGrade1to10(s.q2)
                : null,
            q3:
              typeof s.q3 === 'number' && Number.isFinite(s.q3)
                ? clampGrade1to10(s.q3)
                : null,
            q4:
              typeof s.q4 === 'number' && Number.isFinite(s.q4)
                ? clampGrade1to10(s.q4)
                : null,
            yearGrade:
              typeof s.yearGrade === 'number' && Number.isFinite(s.yearGrade)
                ? clampGrade1to10(s.yearGrade)
                : null,
          }));
      }
    }
  } catch {
    // ignore
  }

  let gradesCount = 0;
  const gradesBySubjectKey = new Map<string, number[]>();

  try {
    const rawGrades = window.localStorage.getItem('priority_grades_rb_v1');
    if (rawGrades) {
      const parsed = JSON.parse(rawGrades);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== 'object' || item === null) continue;
          const obj = item as {
            value?: unknown;
            subjectId?: unknown;
            subjectName?: unknown;
          };
          if (typeof obj.value !== 'number' || !Number.isFinite(obj.value)) continue;

          gradesCount += 1;
          const clampedVal = clampGrade1to10(obj.value);
          const rawId =
            typeof obj.subjectId === 'string' ? obj.subjectId.trim() : '';
          const rawName =
            typeof obj.subjectName === 'string' ? obj.subjectName.trim() : '';

          const matched =
            subjects.find((s) => s.id === rawId) ||
            (rawName
              ? subjects.find((s) => normalizeKey(s.name) === normalizeKey(rawName))
              : undefined);

          const key = matched
            ? matched.id
            : rawId || (rawName ? normalizeKey(rawName) : `raw-${gradesCount}`);

          const list = gradesBySubjectKey.get(key) ?? [];
          list.push(clampedVal);
          gradesBySubjectKey.set(key, list);
        }
      }
    }
  } catch {
    // ignore
  }

  const yearGrades = yearCalculated
    ? subjects
        .map((s) => s.yearGrade)
        .filter((g): g is number => typeof g === 'number' && Number.isFinite(g))
    : [];

  const subjectQuarterGrades: number[] = [];
  gradesBySubjectKey.forEach((vals) => {
    if (vals.length > 0) {
      const avg = vals.reduce((acc, v) => acc + v, 0) / vals.length;
      subjectQuarterGrades.push(roundRb(avg));
    }
  });

  let currentAvg: number | null = null;
  if (yearGrades.length > 0) {
    currentAvg = Number(
      (yearGrades.reduce((a, b) => a + b, 0) / yearGrades.length).toFixed(2)
    );
  } else if (subjectQuarterGrades.length > 0) {
    currentAvg = Number(
      (
        subjectQuarterGrades.reduce((a, b) => a + b, 0) /
        subjectQuarterGrades.length
      ).toFixed(2)
    );
  } else if (completedQuartersCount > 0) {
    const qKey =
      completedQuartersCount === 1
        ? 'q1'
        : completedQuartersCount === 2
          ? 'q2'
          : completedQuartersCount === 3
            ? 'q3'
            : 'q4';
    const closedVals = subjects
      .map((s) => s[qKey])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (closedVals.length > 0) {
      currentAvg = Number(
        (closedVals.reduce((a, b) => a + b, 0) / closedVals.length).toFixed(2)
      );
    }
  }

  let activeHomework: Array<{
    id: string;
    subjectName: string;
    task: string;
    dueDate: string;
  }> = [];
  try {
    const rawHw = window.localStorage.getItem('priority_homework_rb_v1');
    if (rawHw) {
      const parsed = JSON.parse(rawHw);
      if (Array.isArray(parsed)) {
        activeHomework = parsed
          .filter(
            (h): h is Record<string, unknown> =>
              typeof h === 'object' &&
              h !== null &&
              !(h as { completed?: boolean }).completed
          )
          .map((h, idx) => ({
            id: typeof h.id === 'string' && h.id.trim() ? h.id.trim() : `hw-${idx}`,
            subjectName:
              typeof h.subjectName === 'string' && h.subjectName.trim()
                ? h.subjectName.trim()
                : 'Предмет',
            task:
              typeof h.task === 'string' && h.task.trim()
                ? h.task.trim()
                : 'Задание',
            dueDate:
              typeof h.dueDate === 'string' && h.dueDate.trim()
                ? h.dueDate.trim()
                : '',
          }));
      }
    }
  } catch {
    // ignore
  }

  const dayNames = [
    'Воскресенье',
    'Понедельник',
    'Вторник',
    'Среда',
    'Четверг',
    'Пятница',
    'Суббота',
  ];
  const todayName = dayNames[new Date().getDay()] || 'Понедельник';
  let todayLessons: string[] = [];
  try {
    const rawSched = window.localStorage.getItem('priority_schedule_rb_v1');
    if (rawSched) {
      const parsed = JSON.parse(rawSched) as Record<string, unknown>;
      const list = parsed?.[todayName];
      if (Array.isArray(list)) {
        todayLessons = list
          .map((x) => (typeof x === 'string' ? x.trim() : ''))
          .filter(Boolean);
      }
    }
  } catch {
    // ignore
  }

  return {
    desiredAverage,
    activeQuarter,
    currentAvg,
    activeHomework,
    todayName,
    todayLessons,
  };
}

export default function Dashboard({ onNavigate }: DashboardProps) {
  const [snap, setSnap] = useState(() => readDashboardSnapshot());

  useEffect(() => {
    const syncSnapshot = () => {
      setSnap(readDashboardSnapshot());
    };

    window.addEventListener(DATA_SYNC_EVENT, syncSnapshot);
    window.addEventListener(SCHEDULE_HYDRATED_EVENT, syncSnapshot);
    window.addEventListener('storage', syncSnapshot);
    return () => {
      window.removeEventListener(DATA_SYNC_EVENT, syncSnapshot);
      window.removeEventListener(SCHEDULE_HYDRATED_EVENT, syncSnapshot);
      window.removeEventListener('storage', syncSnapshot);
    };
  }, []);

  const diff =
    snap.currentAvg !== null
      ? Number((snap.currentAvg - snap.desiredAverage).toFixed(2))
      : null;

  const go = (page: DashboardPageId) => {
    onNavigate?.(page);
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <header className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:flex-row sm:items-center">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-lg bg-emerald-500/15 px-2.5 py-1 font-medium text-emerald-300">
              {snap.activeQuarter}-я четверть
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-slate-950/60 px-2.5 py-1 text-slate-300">
              <GraduationCap className="h-3.5 w-3.5 text-emerald-400" />
              <span>
                СБ:{' '}
                <strong className="text-white">
                  {snap.currentAvg !== null ? snap.currentAvg.toFixed(2) : '—'}
                </strong>{' '}
                / {snap.desiredAverage.toFixed(1)}
              </span>
              {diff !== null && (
                <span
                  className={
                    diff >= 0
                      ? 'font-medium text-emerald-300'
                      : 'font-medium text-amber-300'
                  }
                >
                  ({diff >= 0 ? `+${diff.toFixed(2)}` : diff.toFixed(2)})
                </span>
              )}
            </span>
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-white">
            Главная
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => go('today')}
            className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-emerald-400 px-4 text-xs font-semibold text-slate-950 transition hover:bg-emerald-300 sm:text-sm"
          >
            <Sparkles className="h-4 w-4 shrink-0" />
            <span>План на сегодня</span>
          </button>

          <button
            type="button"
            onClick={() => go('ai')}
            className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-slate-700/80 bg-slate-800/70 px-4 text-xs font-medium text-slate-100 transition hover:border-slate-600 hover:bg-slate-800 sm:text-sm"
          >
            <Bot className="h-4 w-4 shrink-0 text-emerald-400" />
            <span>ИИ-помощник</span>
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section className="rounded-2xl border border-slate-800/90 bg-slate-900/75 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarDays className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-white">
                Уроки · {snap.todayName}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => go('schedule')}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-emerald-300/90 transition hover:text-emerald-200 hover:underline"
            >
              <span>Расписание</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {snap.todayLessons.length === 0 ? (
            <p className="mt-4 text-xs text-slate-400">
              На сегодня уроков нет.
            </p>
          ) : (
            <ol className="mt-3.5 space-y-2">
              {snap.todayLessons.map((lesson, idx) => (
                <li
                  key={`${idx}-${lesson}`}
                  className="flex items-center gap-3 rounded-xl border border-slate-800/70 bg-slate-950/50 px-3.5 py-2.5 text-sm text-slate-100"
                >
                  <span className="font-mono text-xs font-semibold text-emerald-400/90">
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 break-words">{lesson}</span>
                </li>
              ))}
            </ol>
          )}
        </section>

        <section className="rounded-2xl border border-slate-800/90 bg-slate-900/75 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckSquare className="h-4 w-4 text-emerald-400" />
              <h2 className="text-sm font-semibold text-white">
                Ближайшие ДЗ
              </h2>
            </div>
            <button
              type="button"
              onClick={() => go('homework')}
              className="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-emerald-300/90 transition hover:text-emerald-200 hover:underline"
            >
              <span>Все ({snap.activeHomework.length})</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-3.5 space-y-2">
            {snap.activeHomework.slice(0, 4).map((hw) => (
              <div
                key={hw.id}
                onClick={() => go('homework')}
                className="cursor-pointer rounded-xl border border-slate-800/70 bg-slate-950/50 px-3.5 py-2.5 transition hover:border-slate-700"
              >
                <div className="flex items-center justify-between gap-2 text-xs font-medium text-emerald-300/90">
                  <span className="truncate">{hw.subjectName}</span>
                  {hw.dueDate && (
                    <span className="shrink-0 font-mono text-[11px] text-slate-400">
                      {hw.dueDate}
                    </span>
                  )}
                </div>
                <p className="mt-1 break-words text-sm text-slate-100">
                  {hw.task}
                </p>
              </div>
            ))}

            {snap.activeHomework.length === 0 && (
              <p className="text-xs text-slate-400">
                Активных заданий нет.
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}