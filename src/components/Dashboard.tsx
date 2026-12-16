
import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Bell,
  BookOpen,
  Bot,
  CalendarDays,
  CheckSquare,
  GraduationCap,
  Layers,
  Target,
} from 'lucide-react';

export type DashboardPageId =
  | 'dashboard'
  | 'subjects'
  | 'schedule'
  | 'grades'
  | 'homework'
  | 'reminders'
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
          .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null)
          .map((s, idx) => ({
            id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `s-${idx}`,
            name:
              typeof s.name === 'string' && s.name.trim()
                ? s.name.trim()
                : `Предмет ${idx + 1}`,
            q1: typeof s.q1 === 'number' && Number.isFinite(s.q1) ? clampGrade1to10(s.q1) : null,
            q2: typeof s.q2 === 'number' && Number.isFinite(s.q2) ? clampGrade1to10(s.q2) : null,
            q3: typeof s.q3 === 'number' && Number.isFinite(s.q3) ? clampGrade1to10(s.q3) : null,
            q4: typeof s.q4 === 'number' && Number.isFinite(s.q4) ? clampGrade1to10(s.q4) : null,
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
  let avgBasisLabel = 'Оценок пока нет';

  if (yearGrades.length > 0) {
    currentAvg = Number(
      (yearGrades.reduce((a, b) => a + b, 0) / yearGrades.length).toFixed(2)
    );
    avgBasisLabel = `По годовым баллам (${yearGrades.length} предм.)`;
  } else if (subjectQuarterGrades.length > 0) {
    currentAvg = Number(
      (
        subjectQuarterGrades.reduce((a, b) => a + b, 0) /
        subjectQuarterGrades.length
      ).toFixed(2)
    );
    avgBasisLabel = `По ${subjectQuarterGrades.length} предм. (${gradesCount} оценок)`;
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
      avgBasisLabel = `За ${completedQuartersCount}-ю четверть (${closedVals.length} предм.)`;
    }
  }

  let activeHomework: Array<{ id: string; subjectName: string; task: string; dueDate: string }> = [];
  try {
    const rawHw = window.localStorage.getItem('priority_homework_rb_v1');
    if (rawHw) {
      const parsed = JSON.parse(rawHw);
      if (Array.isArray(parsed)) {
        activeHomework = parsed
          .filter(
            (h): h is Record<string, unknown> =>
              typeof h === 'object' && h !== null && !(h as { completed?: boolean }).completed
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

  let activeReminders: Array<{ id: string; title: string; remindAt: string; subjectName?: string }> = [];
  try {
    const rawRem = window.localStorage.getItem('priority_reminders_rb_v1');
    if (rawRem) {
      const parsed = JSON.parse(rawRem);
      if (Array.isArray(parsed)) {
        activeReminders = parsed
          .filter(
            (r): r is Record<string, unknown> =>
              typeof r === 'object' && r !== null && !(r as { done?: boolean }).done
          )
          .map((r, idx) => ({
            id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : `rem-${idx}`,
            title:
              typeof r.title === 'string' && r.title.trim()
                ? r.title.trim()
                : 'Напоминание',
            remindAt:
              typeof r.remindAt === 'string' && r.remindAt.trim()
                ? r.remindAt.trim()
                : '',
            subjectName:
              typeof r.subjectName === 'string' && r.subjectName.trim()
                ? r.subjectName.trim()
                : undefined,
          }));
      }
    }
  } catch {
    // ignore
  }

  let flashcardsCount = 0;
  try {
    const rawFc = window.localStorage.getItem('priority_flashcards_rb_v1');
    if (rawFc) {
      const parsed = JSON.parse(rawFc);
      if (Array.isArray(parsed)) flashcardsCount = parsed.length;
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
    subjectsCount: subjects.length,
    gradesCount,
    currentAvg,
    avgBasisLabel,
    activeHomework,
    activeReminders,
    flashcardsCount,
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
    <div className="mx-auto w-full max-w-6xl space-y-5">
      <header className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/95 p-4 sm:flex-row sm:items-center sm:p-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="rounded-md border border-emerald-400/50 bg-emerald-500/20 px-2 py-0.5 font-semibold text-emerald-200">
              {snap.activeQuarter}-я четверть
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-300">
              Предметов: <strong className="text-white">{snap.subjectsCount}</strong>
            </span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-300">
              Оценок: <strong className="text-white">{snap.gradesCount}</strong>
            </span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
            Главная
          </h1>
        </div>

        <button
          type="button"
          onClick={() => go('ai')}
          className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 sm:text-sm"
        >
          <Bot className="h-4 w-4 shrink-0" />
          <span>ИИ-помощник</span>
        </button>
      </header>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0 rounded-2xl border border-emerald-500/45 bg-slate-900 p-4 box-border shadow-md shadow-black/25">
          <div className="flex items-center justify-between gap-2 text-xs font-semibold text-emerald-300">
            <span className="truncate">Средний балл</span>
            <GraduationCap className="h-4 w-4 shrink-0 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold text-white sm:text-3xl">
              {snap.currentAvg !== null ? snap.currentAvg.toFixed(2) : '—'}
            </span>
            {diff !== null && (
              <span
                className={`rounded-md px-1.5 py-0.5 text-xs font-bold ${
                  diff >= 0
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'bg-amber-500/20 text-amber-200'
                }`}
              >
                {diff >= 0 ? `+${diff.toFixed(2)}` : diff.toFixed(2)} к цели
              </span>
            )}
          </div>
          <p className="mt-1.5 truncate text-xs text-slate-400">
            {snap.avgBasisLabel}
          </p>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-400">
            <span className="truncate">Желаемый СБ</span>
            <Target className="h-4 w-4 shrink-0 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white sm:text-3xl">
            {snap.desiredAverage.toFixed(1)}
          </div>
          <button
            type="button"
            onClick={() => go('subjects')}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-emerald-300 hover:underline"
          >
            <span>Предметы и цели</span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </button>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-400">
            <span className="truncate">Домашние задания</span>
            <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white sm:text-3xl">
            {snap.activeHomework.length}
          </div>
          <button
            type="button"
            onClick={() => go('homework')}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 text-xs font-semibold text-emerald-300 hover:underline"
          >
            <span>Открыть список ДЗ</span>
            <ArrowRight className="h-3 w-3 shrink-0" />
          </button>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border">
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-400">
            <span className="truncate">Напоминания</span>
            <Bell className="h-4 w-4 shrink-0 text-emerald-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-white sm:text-3xl">
            {snap.activeReminders.length}
          </div>
          
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <CalendarDays className="h-4 w-4 shrink-0 text-emerald-400" />
              <h2 className="truncate text-sm font-bold text-white">
                Уроки · {snap.todayName}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => go('schedule')}
              className="shrink-0 cursor-pointer text-xs font-semibold text-emerald-300 hover:underline"
            >
              Расписание
            </button>
          </div>

          {snap.todayLessons.length === 0 ? (
            <p className="mt-3 text-xs text-slate-400">
              На сегодня уроков в расписании нет.
            </p>
          ) : (
            <ol className="mt-3 space-y-1.5">
              {snap.todayLessons.map((lesson, idx) => (
                <li
                  key={`${idx}-${lesson}`}
                  className="flex min-w-0 items-center gap-2.5 rounded-xl border border-slate-800 bg-[#050811] px-3 py-2 text-xs font-medium text-white sm:text-sm"
                >
                  <span className="shrink-0 font-mono text-xs font-bold text-emerald-400">
                    {idx + 1}.
                  </span>
                  <span className="min-w-0 break-words">{lesson}</span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" />
              <h2 className="truncate text-sm font-bold text-white">
                Ближайшие ДЗ и дела
              </h2>
            </div>
            <button
              type="button"
              onClick={() => go('homework')}
              className="shrink-0 cursor-pointer text-xs font-semibold text-emerald-300 hover:underline"
            >
              Все
            </button>
          </div>

          <div className="mt-3 space-y-2">
            {snap.activeReminders.slice(0, 2).map((rem) => (
              <div
                key={rem.id}
                onClick={() => go('reminders')}
                className="cursor-pointer rounded-xl border border-amber-400/40 bg-amber-950/35 px-3 py-2 transition hover:border-amber-400/70"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-amber-200">
                  <span className="truncate">
                    Напоминание{rem.subjectName ? ` · ${rem.subjectName}` : ''}
                  </span>
                  {rem.remindAt && (
                    <span className="shrink-0 font-mono text-[10px] text-amber-200">
                      {rem.remindAt}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 break-words text-xs font-semibold text-white">
                  {rem.title}
                </p>
              </div>
            ))}

            {snap.activeHomework.slice(0, 3).map((hw) => (
              <div
                key={hw.id}
                onClick={() => go('homework')}
                className="cursor-pointer rounded-xl border border-slate-800 bg-[#050811] px-3 py-2 transition hover:border-slate-600"
              >
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-emerald-300">
                  <span className="truncate">{hw.subjectName}</span>
                  {hw.dueDate && (
                    <span className="shrink-0 font-mono text-[10px] text-slate-400">
                      {hw.dueDate}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 break-words text-xs font-medium text-white">
                  {hw.task}
                </p>
              </div>
            ))}

            {snap.activeReminders.length === 0 && snap.activeHomework.length === 0 && (
              <p className="text-xs text-slate-400">
                Активных задач и напоминаний пока нет.
              </p>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/90 p-4 box-border sm:p-5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 shrink-0 text-emerald-400" />
            <h2 className="truncate text-sm font-bold text-white">
              Быстрый переход
            </h2>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Карточек в наборе: <strong className="text-slate-200">{snap.flashcardsCount}</strong>
          </p>

          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
            <button
              type="button"
              onClick={() => go('grades')}
              className="flex min-w-0 cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-[#050811] px-3.5 py-2.5 text-left text-xs font-semibold text-white transition hover:border-emerald-400/50"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <GraduationCap className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="truncate">Журнал оценок</span>
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => go('subjects')}
              className="flex min-w-0 cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-[#050811] px-3.5 py-2.5 text-left text-xs font-semibold text-white transition hover:border-emerald-400/50"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <BookOpen className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="truncate">Предметы и четверти</span>
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>

            <button
              type="button"
              onClick={() => go('flashcards')}
              className="flex min-w-0 cursor-pointer items-center justify-between rounded-xl border border-slate-800 bg-[#050811] px-3.5 py-2.5 text-left text-xs font-semibold text-white transition hover:border-emerald-400/50"
            >
              <span className="inline-flex min-w-0 items-center gap-2">
                <Layers className="h-4 w-4 shrink-0 text-emerald-400" />
                <span className="truncate">Карточки для повторения</span>
              </span>
              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}