
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Flame,
  Plus,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  GradeEntry,
  HomeworkItem,
  HomeworkPriority,
  PageId,
} from '../types';
import {
  deleteHomeworkFromSupabase,
  HOMEWORK_STORAGE_KEY,
  resolveNextLessonDateForSubject,
  resolveSupabaseUserId,
  syncHomeworkWithSupabase,
  upsertHomeworkToSupabase,
} from '../services/aiAssistant';

const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const SCHEDULE_STORAGE_KEY = 'priority_schedule_rb_v1';
const SATURDAY_ENABLED_STORAGE_KEY = 'priority_schedule_saturday_v1';
const HOMEWORK_SHOW_SATURDAY_KEY = 'priority_homework_show_saturday_v1';
const HOMEWORK_SHOW_META_KEY = 'priority_homework_show_meta_v1';
const CACHED_ACTIVE_USER_KEY = 'priority_active_user_v1';
const DATA_SYNC_EVENT = 'priority:data-updated';
const SCHEDULE_HYDRATED_EVENT = 'priority:schedule-hydrated';
const AI_DRAFT_PROMPT_STORAGE_KEY = 'priority_ai_draft_prompt_v1';
const AUTO_POLL_INTERVAL_MS = 30_000;

const LEFT_PAGE_DAYS = ['Понедельник', 'Вторник', 'Среда'] as const;
const RIGHT_PAGE_BASE_DAYS = ['Четверг', 'Пятница'] as const;
const ALL_DIARY_DAYS = [
  'Понедельник',
  'Вторник',
  'Среда',
  'Четверг',
  'Пятница',
  'Суббота',
] as const;

type DiaryDayName = (typeof ALL_DIARY_DAYS)[number];

interface SubjectEvalMeta {
  name: string;
  targetGrade: number | null;
  avgGrade: number | null;
}

interface LessonSlotEntry {
  slotIndex: number;
  subjectName: string;
  isoDate: string;
}

interface HomeworkProps {
  onNavigate?: (page: PageId) => void;
}

let hwSeq = 0;

function nextHomeworkTimestamp(): number {
  hwSeq += 1;
  return new Date().getTime() + hwSeq;
}

function createHomeworkId(stamp: number): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `hw-${stamp}-${rand}`;
}

function readCachedUserId(): string | null {
  try {
    const raw = window.localStorage.getItem(CACHED_ACTIVE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id.trim()
      ? parsed.id.trim()
      : null;
  } catch {
    return null;
  }
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatIsoFromDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getWeekDatesByDay(weekOffset: number): Record<DiaryDayName, string> {
  const now = new Date();
  const todayMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  );
  const jsDay = todayMidnight.getDay();
  const diffToMonday = jsDay === 0 ? -6 : 1 - jsDay;
  const monday = new Date(todayMidnight);
  monday.setDate(todayMidnight.getDate() + diffToMonday + weekOffset * 7);

  const result = {} as Record<DiaryDayName, string>;
  ALL_DIARY_DAYS.forEach((dayName, idx) => {
    const dt = new Date(monday);
    dt.setDate(monday.getDate() + idx);
    result[dayName] = formatIsoFromDate(dt);
  });
  return result;
}

function formatShortRuDate(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
  const dt = new Date(`${isoDate}T00:00:00`);
  return dt.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
  });
}

function formatMonthHeaderRu(weekDates: Record<DiaryDayName, string>): string {
  const sampleIso = weekDates['Понедельник'];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sampleIso)) return 'Дневник';
  const dt = new Date(`${sampleIso}T00:00:00`);
  const monthName = dt.toLocaleDateString('ru-RU', { month: 'long' });
  return `${monthName.charAt(0).toUpperCase() + monthName.slice(1)} · ${formatShortRuDate(weekDates['Понедельник'])}–${formatShortRuDate(weekDates['Суббота'])}`;
}

function daysUntil(dueDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return 7;
  const today = new Date(`${getTodayIso()}T00:00:00`);
  const target = new Date(`${dueDate}T00:00:00`);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function isAssessmentTask(taskText: string): boolean {
  return /(контрольн|кр\b|самостоятельн|тест|диктант|экзамен|зач[ёе]т|лабораторн|проверочн)/i.test(
    taskText
  );
}

function buildSmartAiPrompt(item: HomeworkItem): string {
  const diff = daysUntil(item.dueDate);
  const isExamOrTest = isAssessmentTask(item.task);

  let timePhrase = '';
  if (diff === 0) timePhrase = 'уже сегодня';
  else if (diff === 1) timePhrase = 'уже завтра';
  else if (diff > 1) {
    timePhrase = `через ${diff} дн. (${formatShortRuDate(item.dueDate) || item.dueDate})`;
  }

  const lead = isExamOrTest
    ? `Подготовь меня${timePhrase ? ` (${timePhrase})` : ''}: у меня по предмету «${item.subjectName}» — «${item.task}».`
    : `Помоги разобрать задание${timePhrase ? ` (${timePhrase})` : ''} по предмету «${item.subjectName}»: «${item.task}».`;

  return [
    lead,
    'Разбери по полочкам простыми словами, дай ключевые правила/формулы/примеры и задай пару вопросов, чтобы я проверил себя.',
  ].join(' ');
}

function startAiBreakdownForHomework(
  item: HomeworkItem,
  onNavigate?: (page: PageId) => void
): void {
  if (!onNavigate) return;
  const prompt = buildSmartAiPrompt(item);
  try {
    window.localStorage.setItem(AI_DRAFT_PROMPT_STORAGE_KEY, prompt);
  } catch {
    // ignore
  }
  onNavigate('ai');
}

function readAllHomework(): HomeworkItem[] {
  try {
    const raw = window.localStorage.getItem(HOMEWORK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is HomeworkItem =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as HomeworkItem).id === 'string' &&
        typeof (item as HomeworkItem).task === 'string'
    );
  } catch {
    return [];
  }
}

function readScheduleByDay(): Record<DiaryDayName, string[]> {
  const empty = Object.fromEntries(
    ALL_DIARY_DAYS.map((d) => [d, [] as string[]])
  ) as Record<DiaryDayName, string[]>;

  try {
    const raw = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const day of ALL_DIARY_DAYS) {
      const list = parsed?.[day];
      if (Array.isArray(list)) {
        empty[day] = list.map((x) => (typeof x === 'string' ? x.trim() : ''));
      }
    }
    return empty;
  } catch {
    return empty;
  }
}

function readDefaultSaturdayEnabled(): boolean {
  try {
    const savedOverride = window.localStorage.getItem(
      HOMEWORK_SHOW_SATURDAY_KEY
    );
    if (savedOverride === 'true') return true;
    if (savedOverride === 'false') return false;
    return window.localStorage.getItem(SATURDAY_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function readShowMetaDefault(): boolean {
  try {
    const raw = window.localStorage.getItem(HOMEWORK_SHOW_META_KEY);
    if (raw === null) return true;
    return raw === 'true';
  } catch {
    return true;
  }
}

function readSubjectsEvalMeta(): SubjectEvalMeta[] {
  const gradesBySubject = new Map<string, number[]>();
  try {
    const rawGrades = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (rawGrades) {
      const parsedGrades = JSON.parse(rawGrades) as GradeEntry[];
      if (Array.isArray(parsedGrades)) {
        for (const g of parsedGrades) {
          if (
            typeof g?.subjectName === 'string' &&
            typeof g?.value === 'number'
          ) {
            const key = g.subjectName.trim().toLowerCase();
            const list = gradesBySubject.get(key) ?? [];
            list.push(g.value);
            gradesBySubject.set(key, list);
          }
        }
      }
    }
  } catch {
    // ignore
  }

  try {
    const raw = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as {
      desiredAverage?: number;
      subjects?: Array<{
        name?: string;
        targetGrade?: number | null;
        q1?: number | null;
        q2?: number | null;
        q3?: number | null;
        q4?: number | null;
      }>;
    };
    if (!Array.isArray(parsed.subjects)) return [];

    const fallbackTarget =
      typeof parsed.desiredAverage === 'number' ? parsed.desiredAverage : null;

    return parsed.subjects
      .filter(
        (
          s
        ): s is {
          name: string;
          targetGrade?: number | null;
          q1?: number | null;
          q2?: number | null;
          q3?: number | null;
          q4?: number | null;
        } => typeof s.name === 'string' && s.name.trim().length > 0
      )
      .map((s) => {
        const cleanName = s.name.trim();
        const key = cleanName.toLowerCase();
        const recent = gradesBySubject.get(key) ?? [];
        const quarters = [s.q1, s.q2, s.q3, s.q4].filter(
          (q): q is number => typeof q === 'number'
        );

        let avgGrade: number | null = null;
        if (recent.length > 0) {
          avgGrade = recent.reduce((acc, v) => acc + v, 0) / recent.length;
        } else if (quarters.length > 0) {
          avgGrade = quarters.reduce((acc, v) => acc + v, 0) / quarters.length;
        }

        return {
          name: cleanName,
          targetGrade:
            typeof s.targetGrade === 'number' ? s.targetGrade : fallbackTarget,
          avgGrade,
        };
      });
  } catch {
    return [];
  }
}

function evaluateSmartPriority(
  item: HomeworkItem,
  subjectsMeta: SubjectEvalMeta[]
): {
  eligible: boolean;
  score: number;
  laggingGap: number;
  reasonHint: string;
} {
  const diff = daysUntil(item.dueDate);
  if (item.completed || diff < 0) {
    return { eligible: false, score: -999, laggingGap: 0, reasonHint: '' };
  }

  let score = 0;
  const reasons: string[] = [];

  const subj = subjectsMeta.find(
    (s) => s.name.toLowerCase() === item.subjectName.trim().toLowerCase()
  );

  let laggingGap = 0;
  const target = subj?.targetGrade ?? null;
  const avg = subj?.avgGrade ?? null;

  if (typeof avg === 'number' && typeof target === 'number') {
    if (avg < target) {
      laggingGap = Number((target - avg).toFixed(1));
      score += Math.min(48, Math.round(laggingGap * 22));
      reasons.push(`средний ${avg.toFixed(1)} при цели ${target}`);
    } else if (avg >= target && avg >= 8) {
      score -= 10;
    }
  } else if (typeof avg === 'number') {
    if (avg < 7) {
      laggingGap = Number((7 - avg).toFixed(1));
      score += 28;
      reasons.push(`средний балл ${avg.toFixed(1)}`);
    } else if (avg >= 8.5) {
      score -= 8;
    }
  }

  const isAssessment = isAssessmentTask(item.task);
  if (isAssessment) {
    score +=
      laggingGap > 0 || avg === null || (typeof avg === 'number' && avg < 8)
        ? 36
        : 14;
    reasons.push('контрольная / проверка знаний');
  }

  if (diff === 0) {
    score += 44;
    reasons.push('срок сегодня');
  } else if (diff === 1) {
    score += 38;
    reasons.push('завтра');
  } else if (diff <= 3) {
    score += 22;
    reasons.push(`через ${diff} дн.`);
  } else if (diff <= 7 && (laggingGap > 0 || isAssessment)) {
    score += 18;
    reasons.push(`через ${diff} дн., лучше начать заранее`);
  } else {
    score += 8;
  }

  if (item.priority === 'high') score += 20;
  else if (item.priority === 'medium') score += 10;

  return {
    eligible: true,
    score,
    laggingGap,
    reasonHint: reasons.slice(0, 2).join(' · '),
  };
}

const PRIORITY_BADGE: Record<
  HomeworkPriority,
  { label: string; className: string }
> = {
  high: {
    label: 'Важно',
    className: 'border-rose-400/50 bg-rose-500/20 text-rose-200',
  },
  medium: {
    label: 'Обычно',
    className: 'border-amber-400/45 bg-amber-500/15 text-amber-200',
  },
  low: {
    label: 'Не срочно',
    className: 'border-slate-700 bg-slate-900 text-slate-300',
  },
};

export default function Homework({ onNavigate }: HomeworkProps) {
  const initialUserId = useMemo(() => readCachedUserId(), []);
  const [userId, setUserId] = useState<string | null>(initialUserId);

  const [items, setItems] = useState<HomeworkItem[]>(() => readAllHomework());
  const [subjectsMeta, setSubjectsMeta] = useState<SubjectEvalMeta[]>(() =>
    readSubjectsEvalMeta()
  );
  const [scheduleByDay, setScheduleByDay] = useState<
    Record<DiaryDayName, string[]>
  >(() => readScheduleByDay());

  const [weekOffset, setWeekOffset] = useState(0);
  const [showSaturday, setShowSaturday] = useState<boolean>(() =>
    readDefaultSaturdayEnabled()
  );
  const [showMetaBadges, setShowMetaBadges] = useState<boolean>(() =>
    readShowMetaDefault()
  );
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [rowDrafts, setRowDrafts] = useState<Record<string, string>>({});

  const [customSubject, setCustomSubject] = useState('');
  const [customTask, setCustomTask] = useState('');
  const [customDay, setCustomDay] = useState<DiaryDayName>('Понедельник');
  const [customPriority, setCustomPriority] =
    useState<HomeworkPriority>('medium');
  const [customFormOpen, setCustomFormOpen] = useState(false);

  const reloadFromStorage = useCallback(() => {
    setItems(readAllHomework());
    setSubjectsMeta(readSubjectsEvalMeta());
    setScheduleByDay(readScheduleByDay());
    try {
      const override = window.localStorage.getItem(HOMEWORK_SHOW_SATURDAY_KEY);
      if (override === null) {
        setShowSaturday(
          window.localStorage.getItem(SATURDAY_ENABLED_STORAGE_KEY) === 'true'
        );
      }
    } catch {
      // ignore
    }
  }, []);

  const pullLatestHomework = useCallback(
    async (uidHint?: string | null) => {
      const resolvedUid = await resolveSupabaseUserId(uidHint ?? userId);
      if (resolvedUid) {
        setUserId(resolvedUid);
      }
      const synced = await syncHomeworkWithSupabase(
        readAllHomework(),
        resolvedUid
      );
      setItems(synced);
      return synced;
    },
    [userId]
  );

  useEffect(() => {
    let active = true;

    const runSyncForUser = async (uidHint?: string | null) => {
      const resolvedUid = await resolveSupabaseUserId(uidHint);
      if (!active) return;
      if (resolvedUid) setUserId(resolvedUid);
      const synced = await syncHomeworkWithSupabase(
        readAllHomework(),
        resolvedUid
      );
      if (active) setItems(synced);
    };

    void runSyncForUser(initialUserId);

    const authSub = supabase?.auth.onAuthStateChange((_event, session) => {
      const uid = session?.user?.id ?? readCachedUserId();
      if (!active) return;
      setUserId(uid);
      void runSyncForUser(uid);
    });

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        reloadFromStorage();
        void runSyncForUser(readCachedUserId());
      }
    };

    const pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void runSyncForUser(readCachedUserId());
      }
    }, AUTO_POLL_INTERVAL_MS);

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      active = false;
      window.clearInterval(pollTimer);
      authSub?.data.subscription.unsubscribe();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
    };
  }, [initialUserId, reloadFromStorage]);

  useEffect(() => {
    window.addEventListener(DATA_SYNC_EVENT, reloadFromStorage);
    window.addEventListener(SCHEDULE_HYDRATED_EVENT, reloadFromStorage);
    window.addEventListener('storage', reloadFromStorage);
    return () => {
      window.removeEventListener(DATA_SYNC_EVENT, reloadFromStorage);
      window.removeEventListener(SCHEDULE_HYDRATED_EVENT, reloadFromStorage);
      window.removeEventListener('storage', reloadFromStorage);
    };
  }, [reloadFromStorage]);

  const persistSingleItem = useCallback(
    (nextAll: HomeworkItem[], targetItem: HomeworkItem) => {
      setItems(nextAll);
      try {
        window.localStorage.setItem(
          HOMEWORK_STORAGE_KEY,
          JSON.stringify(nextAll)
        );
        window.dispatchEvent(new Event(DATA_SYNC_EVENT));
      } catch {
        // ignore
      }
      void (async () => {
        await upsertHomeworkToSupabase(targetItem, userId);
        await pullLatestHomework(userId);
      })();
    },
    [userId, pullLatestHomework]
  );

  const handleToggleSaturdaySetting = (nextVal: boolean) => {
    setShowSaturday(nextVal);
    try {
      window.localStorage.setItem(
        HOMEWORK_SHOW_SATURDAY_KEY,
        nextVal ? 'true' : 'false'
      );
      window.localStorage.setItem(
        SATURDAY_ENABLED_STORAGE_KEY,
        nextVal ? 'true' : 'false'
      );
      window.dispatchEvent(new Event(DATA_SYNC_EVENT));
    } catch {
      // ignore
    }
  };

  const handleToggleMetaSetting = (nextVal: boolean) => {
    setShowMetaBadges(nextVal);
    try {
      window.localStorage.setItem(
        HOMEWORK_SHOW_META_KEY,
        nextVal ? 'true' : 'false'
      );
    } catch {
      // ignore
    }
  };

  const weekDates = useMemo(
    () => getWeekDatesByDay(weekOffset),
    [weekOffset]
  );

  const rightPageDays = useMemo<DiaryDayName[]>(() => {
    return showSaturday
      ? [...RIGHT_PAGE_BASE_DAYS, 'Суббота']
      : [...RIGHT_PAGE_BASE_DAYS];
  }, [showSaturday]);

  const { matchedByRowKey, unmatchedItems } = useMemo(() => {
    const byRow = new Map<string, HomeworkItem[]>();
    const claimedIds = new Set<string>();

    for (const day of ALL_DIARY_DAYS) {
      const dayDate = weekDates[day];
      const slots = scheduleByDay[day] ?? [];

      slots.forEach((subjTitle, slotIdx) => {
        const cleanSubj = subjTitle.trim();
        if (!cleanSubj) return;
        const rowKey = `${day}__${slotIdx}`;
        const subjLower = cleanSubj.toLowerCase();

        const dayMatches = items.filter((hw) => {
          if (claimedIds.has(hw.id)) return false;
          if (hw.dueDate !== dayDate) return false;
          const hwSubj = hw.subjectName.trim().toLowerCase();
          return (
            hwSubj === subjLower ||
            hwSubj.includes(subjLower) ||
            subjLower.includes(hwSubj)
          );
        });

        if (dayMatches.length > 0) {
          byRow.set(rowKey, dayMatches);
          dayMatches.forEach((m) => claimedIds.add(m.id));
        }
      });
    }

    const leftovers = items.filter((hw) => !claimedIds.has(hw.id));
    return { matchedByRowKey: byRow, unmatchedItems: leftovers };
  }, [items, scheduleByDay, weekDates]);

  const handleSaveInlineRowTask = (
    day: DiaryDayName,
    slotIndex: number,
    subjectName: string,
    isoDate: string
  ) => {
    const rowKey = `${day}__${slotIndex}`;
    const draftText = (rowDrafts[rowKey] ?? '').trim();
    if (!draftText || !subjectName.trim()) return;

    const stamp = nextHomeworkTimestamp();
    const newItem: HomeworkItem = {
      id: createHomeworkId(stamp),
      subjectName: subjectName.trim(),
      task: draftText,
      dueDate: isoDate || resolveNextLessonDateForSubject(subjectName),
      priority: 'medium',
      completed: false,
      createdAt: stamp,
    };

    persistSingleItem([newItem, ...items], newItem);
    setRowDrafts((prev) => ({ ...prev, [rowKey]: '' }));
  };

  const handleAddCustomHomework = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTask = customTask.trim();
    if (!cleanTask) return;

    const cleanSubject =
      customSubject.trim() || subjectsMeta[0]?.name || 'Предмет';
    const dueDate =
      weekDates[customDay] || resolveNextLessonDateForSubject(cleanSubject);
    const stamp = nextHomeworkTimestamp();

    const newItem: HomeworkItem = {
      id: createHomeworkId(stamp),
      subjectName: cleanSubject,
      task: cleanTask,
      dueDate,
      priority: customPriority,
      completed: false,
      createdAt: stamp,
    };

    persistSingleItem([newItem, ...items], newItem);
    setCustomTask('');
    setCustomFormOpen(false);
  };

  const toggleCompleted = (id: string) => {
    let updatedItem: HomeworkItem | null = null;
    const next = items.map((item) => {
      if (item.id !== id) return item;
      updatedItem = { ...item, completed: !item.completed };
      return updatedItem;
    });
    if (updatedItem) {
      persistSingleItem(next, updatedItem);
    }
  };

  const removeItemPermanently = (id: string) => {
    const next = items.filter((item) => item.id !== id);
    setItems(next);
    try {
      window.localStorage.setItem(HOMEWORK_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(DATA_SYNC_EVENT));
    } catch {
      // ignore
    }
    void (async () => {
      await deleteHomeworkFromSupabase(id, userId);
      await pullLatestHomework(userId);
    })();
  };

  const changePriority = (id: string, nextPriority: HomeworkPriority) => {
    let updatedItem: HomeworkItem | null = null;
    const next = items.map((item) => {
      if (item.id !== id) return item;
      updatedItem = { ...item, priority: nextPriority };
      return updatedItem;
    });
    if (updatedItem) {
      persistSingleItem(next, updatedItem);
    }
  };

  const activeCount = useMemo(
    () => items.filter((item) => !item.completed).length,
    [items]
  );

  const topFocusEntry = useMemo(() => {
    const ranked = items
      .map((item) => ({
        item,
        evalRes: evaluateSmartPriority(item, subjectsMeta),
      }))
      .filter((entry) => entry.evalRes.eligible)
      .sort((a, b) => b.evalRes.score - a.evalRes.score);
    return ranked[0] ?? null;
  }, [items, subjectsMeta]);

  const renderHomeworkRow = (hw: HomeworkItem) => {
    const badge = PRIORITY_BADGE[hw.priority];
    const meta = showMetaBadges
      ? evaluateSmartPriority(hw, subjectsMeta)
      : null;

    return (
      <div
        key={hw.id}
        className={`group flex flex-col gap-2 rounded-xl border p-2.5 transition sm:flex-row sm:items-start sm:justify-between ${
          hw.completed
            ? 'border-slate-800/60 bg-[#050811]/60 opacity-60'
            : 'border-slate-700/80 bg-[#050811] shadow-sm shadow-black/20'
        }`}
      >
        <button
          type="button"
          onClick={() => toggleCompleted(hw.id)}
          title={
            hw.completed ? 'Снять отметку выполнения' : 'Отметить выполненным'
          }
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
        >
          {hw.completed ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-500/80" />
          ) : (
            <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition hover:text-emerald-400" />
          )}
          <div className="min-w-0 flex-1">
            <p
              className={`break-words text-sm leading-relaxed ${
                hw.completed
                  ? 'font-normal text-slate-500 line-through'
                  : 'font-semibold text-white'
              }`}
            >
              {hw.task}
            </p>
            {!hw.completed && showMetaBadges && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <span
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}
                >
                  {badge.label}
                </span>
                {meta && meta.laggingGap > 0 && (
                  <span className="rounded-md border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-200">
                    цель -{meta.laggingGap}
                  </span>
                )}
                {hw.reason && (
                  <span className="break-words text-xs text-slate-400">
                    {hw.reason}
                  </span>
                )}
              </div>
            )}
          </div>
        </button>

        <div className="flex shrink-0 items-center justify-end gap-1.5 border-t border-slate-800/70 pt-1.5 sm:border-t-0 sm:pt-0">
          {!hw.completed && showMetaBadges && (
            <select
              aria-label="Приоритет задания"
              value={hw.priority}
              onChange={(e) =>
                changePriority(hw.id, e.target.value as HomeworkPriority)
              }
              className="h-7 cursor-pointer rounded-lg border border-slate-700 bg-slate-900 px-2 text-xs font-medium text-slate-100 outline-none focus:border-emerald-400"
            >
              <option value="high">Важно</option>
              <option value="medium">Обычно</option>
              <option value="low">Не срочно</option>
            </select>
          )}
          {onNavigate && (
            <button
              type="button"
              title="Разобрать в ИИ"
              onClick={() => startAiBreakdownForHomework(hw, onNavigate)}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-emerald-300 transition hover:border-emerald-400/60 hover:bg-emerald-500/20"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
          )}
          <button
            type="button"
            aria-label="Удалить задание"
            onClick={() => removeItemPermanently(hw.id)}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg border border-slate-800 bg-slate-900 text-slate-400 transition hover:border-rose-500/50 hover:bg-rose-950/60 hover:text-rose-200"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const renderDayCard = (day: DiaryDayName) => {
    const dayDate = weekDates[day];
    const shortDate = formatShortRuDate(dayDate);
    const isToday = dayDate === getTodayIso();
    const rawSlots = scheduleByDay[day] ?? [];

    const lessons: LessonSlotEntry[] = [];
    rawSlots.forEach((subj, idx) => {
      if (subj.trim()) {
        lessons.push({
          slotIndex: idx,
          subjectName: subj.trim(),
          isoDate: dayDate,
        });
      }
    });

    const slotIdSet = new Set<string>();
    lessons.forEach((l) => {
      const list = matchedByRowKey.get(`${day}__${l.slotIndex}`) ?? [];
      list.forEach((hw) => slotIdSet.add(hw.id));
    });
    const extraDayItems = items.filter(
      (hw) => hw.dueDate === dayDate && !slotIdSet.has(hw.id)
    );

    return (
      <section
        key={day}
        className={`overflow-hidden rounded-2xl border bg-slate-900/95 shadow-md shadow-black/25 ${
          isToday
            ? 'border-emerald-400/70 ring-1 ring-emerald-400/35'
            : 'border-slate-800'
        }`}
      >
        <div
          className={`flex items-center justify-between border-b px-3.5 py-2.5 ${
            isToday
              ? 'border-emerald-500/35 bg-emerald-950/35'
              : 'border-slate-800 bg-[#050811]'
          }`}
        >
          <div className="flex items-center gap-2">
            <Calendar
              className={`h-4 w-4 shrink-0 ${
                isToday ? 'text-emerald-400' : 'text-slate-400'
              }`}
            />
            <h2
              className={`text-sm font-bold tracking-wide ${
                isToday ? 'text-emerald-200' : 'text-white'
              }`}
            >
              {day}
            </h2>
            {isToday && (
              <span className="rounded-md border border-emerald-400/50 bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-200">
                Сегодня
              </span>
            )}
          </div>
          <span className="font-mono text-xs font-semibold text-slate-300">
            {shortDate}
          </span>
        </div>

        <div className="hidden grid-cols-[8.5rem_minmax(0,1fr)] border-b border-slate-800 bg-[#050811]/70 text-[10px] font-semibold uppercase tracking-wider text-slate-500 sm:grid">
          <div className="border-r border-slate-800 px-3 py-1.5">
            Предмет
          </div>
          <div className="px-3 py-1.5">Задание</div>
        </div>

        {lessons.length === 0 && extraDayItems.length === 0 ? (
          <div className="px-3.5 py-4 text-xs text-slate-500">
            Уроков в расписании на этот день пока нет.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/90">
            {lessons.map((lesson) => {
              const rowKey = `${day}__${lesson.slotIndex}`;
              const rowHomeworks = matchedByRowKey.get(rowKey) ?? [];
              const draftVal = rowDrafts[rowKey] ?? '';

              return (
                <div
                  key={rowKey}
                  className="flex flex-col sm:grid sm:min-h-[52px] sm:grid-cols-[8.5rem_minmax(0,1fr)]"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 bg-[#050811]/85 px-3 py-2 sm:flex-col sm:items-start sm:justify-center sm:gap-0.5 sm:border-r sm:border-b-0">
                    <span className="font-mono text-[10px] font-medium text-slate-500">
                      {lesson.slotIndex + 1} урок
                    </span>
                    <span className="break-words text-xs font-bold text-emerald-300 sm:text-[13px]">
                      {lesson.subjectName}
                    </span>
                  </div>

                  <div className="flex min-w-0 flex-col justify-center gap-2 p-2.5 sm:px-3 sm:py-2">
                    {rowHomeworks.map((hw) => renderHomeworkRow(hw))}

                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleSaveInlineRowTask(
                          day,
                          lesson.slotIndex,
                          lesson.subjectName,
                          lesson.isoDate
                        );
                      }}
                      className="flex items-center gap-1.5"
                    >
                      <input
                        type="text"
                        value={draftVal}
                        onChange={(e) =>
                          setRowDrafts((prev) => ({
                            ...prev,
                            [rowKey]: e.target.value,
                          }))
                        }
                        placeholder="Вписать ДЗ в строку..."
                        className="h-9 min-w-0 flex-1 rounded-lg border border-slate-800 bg-[#050811]/80 px-2.5 text-xs text-white placeholder-slate-500 outline-none transition focus:border-emerald-400 focus:bg-[#050811] sm:h-8 sm:px-2"
                      />
                      {draftVal.trim() && (
                        <button
                          type="submit"
                          aria-label="Сохранить ДЗ"
                          className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-emerald-500 px-2.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Записать</span>
                        </button>
                      )}
                    </form>
                  </div>
                </div>
              );
            })}

            {extraDayItems.map((hw) => (
              <div
                key={hw.id}
                className="flex flex-col bg-amber-950/15 sm:grid sm:min-h-[52px] sm:grid-cols-[8.5rem_minmax(0,1fr)]"
              >
                <div className="flex items-center justify-between border-b border-slate-800 bg-[#050811]/85 px-3 py-2 sm:flex-col sm:items-start sm:justify-center sm:border-r sm:border-b-0">
                  <span className="break-words text-xs font-bold text-amber-300 sm:text-[13px]">
                    {hw.subjectName}
                  </span>
                </div>
                <div className="min-w-0 p-2.5 sm:px-3 sm:py-2">
                  {renderHomeworkRow(hw)}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-6xl space-y-3.5 pb-8 sm:space-y-4">
      <header className="flex flex-col gap-2.5 rounded-2xl border border-slate-800 bg-slate-900/95 p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white sm:text-2xl">
            Дневник заданий
          </h1>
          <p className="text-xs text-slate-400 sm:text-sm">
            {formatMonthHeaderRu(weekDates)} · Не выполнено:{' '}
            <strong className="text-emerald-300">{activeCount}</strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <div className="inline-flex h-9 items-center rounded-xl border border-slate-700 bg-[#050811] p-0.5">
            <button
              type="button"
              aria-label="Предыдущая неделя"
              onClick={() => setWeekOffset((w) => w - 1)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-200 transition hover:bg-slate-800 hover:text-white"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className="cursor-pointer px-2.5 text-xs font-semibold text-white hover:text-emerald-300"
            >
              {weekOffset === 0
                ? 'Эта неделя'
                : weekOffset > 0
                  ? `+${weekOffset} нед.`
                  : `${weekOffset} нед.`}
            </button>
            <button
              type="button"
              aria-label="Следующая неделя"
              onClick={() => setWeekOffset((w) => w + 1)}
              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-200 transition hover:bg-slate-800 hover:text-white"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
              settingsOpen
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-[#050811] text-slate-200 hover:border-slate-500 hover:text-white'
            }`}
          >
            <Settings className="h-3.5 w-3.5 text-emerald-400" />
            <span>Настройки</span>
          </button>

          <button
            type="button"
            onClick={() => setCustomFormOpen((prev) => !prev)}
            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
          >
            <Plus className="h-4 w-4" />
            <span>Запись</span>
          </button>
        </div>
      </header>

      {settingsOpen && (
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-700 bg-slate-900 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
          <div className="space-y-2 sm:flex sm:items-center sm:gap-6 sm:space-y-0">
            <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-slate-100 sm:text-sm">
              <input
                type="checkbox"
                checked={showSaturday}
                onChange={(e) => handleToggleSaturdaySetting(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              <span>Показывать субботу на правой странице</span>
            </label>

            <label className="flex cursor-pointer items-center gap-2.5 text-xs font-medium text-slate-100 sm:text-sm">
              <input
                type="checkbox"
                checked={showMetaBadges}
                onChange={(e) => handleToggleMetaSetting(e.target.checked)}
                className="h-4 w-4 accent-emerald-500"
              />
              <span>Показывать приоритеты и подсказки по целям</span>
            </label>
          </div>

          <button
            type="button"
            aria-label="Закрыть настройки"
            onClick={() => setSettingsOpen(false)}
            className="self-end cursor-pointer rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white sm:self-auto"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {customFormOpen && (
        <form
          onSubmit={handleAddCustomHomework}
          className="grid grid-cols-1 gap-2.5 rounded-2xl border border-slate-700 bg-slate-900 p-3.5 sm:grid-cols-2 sm:p-4 lg:grid-cols-12"
        >
          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-medium text-slate-300">Предмет</label>
            <input
              type="text"
              list="diary-subjects-list"
              value={customSubject}
              onChange={(e) => setCustomSubject(e.target.value)}
              placeholder={subjectsMeta[0]?.name || 'Например, Физика'}
              className="h-10 w-full rounded-xl border border-slate-700 bg-[#050811] px-3 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
            />
            <datalist id="diary-subjects-list">
              {subjectsMeta.map((s) => (
                <option key={s.name} value={s.name} />
              ))}
            </datalist>
          </div>

          <div className="lg:col-span-4">
            <label className="mb-1 block text-xs font-medium text-slate-300">Задание</label>
            <input
              type="text"
              value={customTask}
              onChange={(e) => setCustomTask(e.target.value)}
              placeholder="§14, номера 1–5 или задача..."
              className="h-10 w-full rounded-xl border border-slate-700 bg-[#050811] px-3 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1 block text-xs font-medium text-slate-300">День</label>
            <select
              value={customDay}
              onChange={(e) => setCustomDay(e.target.value as DiaryDayName)}
              className="h-10 w-full rounded-xl border border-slate-700 bg-[#050811] px-2.5 text-sm text-white outline-none focus:border-emerald-400"
            >
              {ALL_DIARY_DAYS.filter(
                (d) => d !== 'Суббота' || showSaturday
              ).map((d) => (
                <option key={d} value={d}>
                  {d} ({formatShortRuDate(weekDates[d])})
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-1">
            <label className="mb-1 block text-xs font-medium text-slate-300">Важн.</label>
            <select
              value={customPriority}
              onChange={(e) =>
                setCustomPriority(e.target.value as HomeworkPriority)
              }
              className="h-10 w-full rounded-xl border border-slate-700 bg-[#050811] px-2 text-xs text-white outline-none focus:border-emerald-400"
            >
              <option value="high">Важно</option>
              <option value="medium">Обычно</option>
              <option value="low">Не ср.</option>
            </select>
          </div>

          <div className="flex items-end lg:col-span-2">
            <button
              type="submit"
              disabled={!customTask.trim()}
              className="flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              <span>Записать</span>
            </button>
          </div>
        </form>
      )}

      {topFocusEntry && (
        <div className="flex flex-col justify-between gap-2.5 rounded-2xl border border-emerald-400/60 bg-emerald-950/45 px-4 py-3 shadow-lg shadow-emerald-950/30 sm:flex-row sm:items-center">
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-start gap-2 sm:items-center">
              <Flame className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400 sm:mt-0" />
              <p className="break-words text-xs text-white sm:text-sm">
                <span className="font-bold text-emerald-300">
                  Сначала сделай: {topFocusEntry.item.subjectName}
                </span>{' '}
                — <span className="font-semibold text-white">{topFocusEntry.item.task}</span>
              </p>
            </div>
            {topFocusEntry.evalRes.reasonHint && (
              <p className="pl-6 text-[11px] font-medium text-emerald-200/90">
                Почему сейчас: {topFocusEntry.evalRes.reasonHint}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onNavigate && (
              <button
                type="button"
                onClick={() =>
                  startAiBreakdownForHomework(topFocusEntry.item, onNavigate)
                }
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-emerald-400/50 bg-[#050811] px-2.5 text-xs font-semibold text-emerald-200 transition hover:bg-slate-900"
              >
                <Sparkles className="h-3.5 w-3.5 text-emerald-400" />
                <span>Разобрать</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => toggleCompleted(topFocusEntry.item.id)}
              className="inline-flex h-8 cursor-pointer items-center rounded-lg bg-emerald-500 px-3 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
            >
              Сделано
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 rounded-3xl border border-slate-800 bg-[#050811] p-2.5 sm:p-4 lg:grid-cols-2 lg:gap-5">
        <div className="space-y-3.5">
          {LEFT_PAGE_DAYS.map((day) => renderDayCard(day))}
        </div>

        <div className="space-y-3.5">
          {rightPageDays.map((day) => renderDayCard(day))}
        </div>
      </div>

      {unmatchedItems.length > 0 && (
        <section className="rounded-2xl border border-slate-800 bg-slate-900/80 p-3.5 sm:p-4">
          <div className="mb-2.5 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-200 sm:text-sm">
                Другие сроки / вне выбранных слотов ({unmatchedItems.length})
              </h3>
            </div>
          </div>

          <div className="space-y-2">
            {unmatchedItems.map((hw) => (
              <div
                key={hw.id}
                className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 ${
                  hw.completed
                    ? 'border-slate-800/70 bg-[#050811]/60 opacity-60'
                    : 'border-slate-800 bg-[#050811]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleCompleted(hw.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                >
                  {hw.completed ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500/80" />
                  ) : (
                    <Circle className="h-4 w-4 shrink-0 text-slate-400 hover:text-emerald-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <span className="text-xs font-bold text-emerald-300">
                      {hw.subjectName}
                    </span>
                    <span className="mx-1.5 font-mono text-[11px] text-slate-500">
                      ({formatShortRuDate(hw.dueDate) || hw.dueDate})
                    </span>
                    <p
                      className={`break-words text-xs sm:text-sm ${
                        hw.completed
                          ? 'text-slate-500 line-through'
                          : 'font-medium text-white'
                      }`}
                    >
                      {hw.task}
                    </p>
                  </div>
                </button>
                <button
                  type="button"
                  aria-label="Удалить"
                  onClick={() => removeItemPermanently(hw.id)}
                  className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:bg-rose-950/60 hover:text-rose-200"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}