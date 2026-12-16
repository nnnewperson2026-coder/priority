import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  Flame,
  GraduationCap,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { DATA_SYNC_EVENT, getCachedActiveUser } from '../auth';
import {
  getAvailableAiProviders,
  loadSelectedAiProvider,
  resolveSupabaseUserId,
  sendAiMessage,
  type AiProviderId,
} from '../services/aiAssistant';
import type { GradeEntry, HomeworkItem, HomeworkPriority, SubjectItem } from '../types';

type PlanBucket = 'must_today' | 'optional';

interface NormalizedHomework {
  id: string;
  subjectName: string;
  task: string;
  dueDate: string;
  completed: boolean;
  priority?: HomeworkPriority;
  reason?: string;
  createdAt: number;
}

interface AiPlanTask {
  id: string;
  subjectName: string;
  task: string;
  dueDate: string;
  estimatedMinutes: number;
  priority: HomeworkPriority;
  bucket: PlanBucket;
  reason: string;
  completed: boolean;
}

interface AiDailyPlanResult {
  fingerprint: string;
  tasks: AiPlanTask[];
  totalMinutes: number;
  updatedAt: number;
}

const PRIORITY_META: Record<
  HomeworkPriority,
  { label: string; badgeClass: string }
> = {
  high: {
    label: 'Высокий приоритет',
    badgeClass: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  },
  medium: {
    label: 'Средний приоритет',
    badgeClass: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  low: {
    label: 'Низкий приоритет',
    badgeClass: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
  },
};

function normalizeKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getStartOfDayMs(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function parseDateStartMs(value?: string | null): number | null {
  if (!value) return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (isoMatch) {
    return new Date(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3])
    ).getTime();
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return getStartOfDayMs(d);
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (!raw) return fallback;
  if (typeof raw !== 'string') return raw as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function readLocalSnapshot(): {
  grades: GradeEntry[];
  subjects: SubjectItem[];
  homework: NormalizedHomework[];
  schedule: Record<string, string[]>;
} {
  const grades = safeParseJson<GradeEntry[]>(
    window.localStorage.getItem('priority_grades_rb_v1'),
    []
  );
  const subjects = safeParseJson<SubjectItem[]>(
    window.localStorage.getItem('priority_subjects_rb_v1'),
    []
  );
  const rawHw = safeParseJson<Array<Record<string, unknown>>>(
    window.localStorage.getItem('priority_homework_rb_v1'),
    []
  );
  const schedule = safeParseJson<Record<string, string[]>>(
    window.localStorage.getItem('priority_schedule_rb_v1'),
    {}
  );

  const homework: NormalizedHomework[] = Array.isArray(rawHw)
    ? rawHw.map((item, index) => ({
        id: String(item.id ?? `hw-${index}`),
        subjectName: String(item.subjectName ?? item.subject_name ?? 'Предмет'),
        task: String(item.task ?? item.title ?? item.description ?? 'Задание'),
        dueDate: String(item.dueDate ?? item.due_date ?? ''),
        completed: Boolean(item.completed ?? item.is_completed ?? false),
        priority:
          item.priority === 'high' || item.priority === 'medium' || item.priority === 'low'
            ? item.priority
            : undefined,
        reason: typeof item.reason === 'string' ? item.reason : undefined,
        createdAt:
          typeof item.createdAt === 'number'
            ? item.createdAt
            : Date.now() - index * 1000,
      }))
    : [];

  return {
    grades: Array.isArray(grades) ? grades : [],
    subjects: Array.isArray(subjects) ? subjects : [],
    homework,
    schedule: schedule && typeof schedule === 'object' ? schedule : {},
  };
}

function serializeHomeworkList(items: readonly NormalizedHomework[]): HomeworkItem[] {
  return items.map((h) => ({
    id: h.id,
    subjectName: h.subjectName,
    task: h.task,
    dueDate: h.dueDate,
    priority: h.priority ?? 'medium',
    reason: h.reason,
    completed: h.completed,
    createdAt: h.createdAt,
  }));
}

function writeLocalHomework(items: readonly NormalizedHomework[]) {
  const serialized = serializeHomeworkList(items);
  window.localStorage.setItem('priority_homework_rb_v1', JSON.stringify(serialized));
  window.dispatchEvent(new Event(DATA_SYNC_EVENT));
}

async function persistHomeworkCompletionToDb(
  item: NormalizedHomework,
  allItems: readonly NormalizedHomework[],
  explicitUserId?: string | null
): Promise<void> {
  if (!isSupabaseConfigured || !supabase) return;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) return;

  try {
    await supabase.from('homework').upsert(
      {
        id: item.id,
        user_id: uid,
        subject_name: item.subjectName,
        task: item.task,
        due_date: item.dueDate || new Date().toISOString().slice(0, 10),
        priority: item.priority ?? 'medium',
        reason: item.reason ?? null,
        completed: Boolean(item.completed),
        created_at: new Date(item.createdAt || Date.now()).toISOString(),
      },
      { onConflict: 'id' }
    );
  } catch {
    // ignore
  }

  try {
    const { data: existingRow } = await supabase
      .from('user_profiles')
      .select('app_state')
      .eq('user_id', uid)
      .maybeSingle();

    let currentAppState: Record<string, unknown> = {};
    if (existingRow?.app_state) {
      if (typeof existingRow.app_state === 'string') {
        try {
          const parsed = JSON.parse(existingRow.app_state);
          if (parsed && typeof parsed === 'object') {
            currentAppState = parsed as Record<string, unknown>;
          }
        } catch {
          // ignore
        }
      } else if (typeof existingRow.app_state === 'object') {
        currentAppState = {
          ...(existingRow.app_state as Record<string, unknown>),
        };
      }
    }

    await supabase.from('user_profiles').upsert(
      {
        user_id: uid,
        app_state: {
          ...currentAppState,
          priority_homework_rb_v1: JSON.stringify(serializeHomeworkList(allItems)),
        },
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
  } catch {
    // ignore
  }
}

function buildDynamicFallbackPlan(
  sourceHomework: readonly NormalizedHomework[],
  grades: readonly GradeEntry[],
  subjects: readonly SubjectItem[]
): AiPlanTask[] {
  const todayMs = getStartOfDayMs(new Date());

  const gradesBySubject = new Map<string, number[]>();
  for (const g of grades) {
    if (typeof g.value !== 'number' || Number.isNaN(g.value)) continue;
    const key = normalizeKey(g.subjectName || '');
    if (!key) continue;
    const arr = gradesBySubject.get(key) ?? [];
    arr.push(g.value);
    gradesBySubject.set(key, arr);
  }

  const targetBySubject = new Map<string, number>();
  for (const s of subjects) {
    const key = normalizeKey(s.name || '');
    if (!key) continue;
    if (typeof s.targetGrade === 'number' && !Number.isNaN(s.targetGrade)) {
      targetBySubject.set(key, s.targetGrade);
    } else if (typeof s.yearGrade === 'number' && !Number.isNaN(s.yearGrade)) {
      targetBySubject.set(key, s.yearGrade);
    }
  }

  const evaluated = sourceHomework.map((hw) => {
    const key = normalizeKey(hw.subjectName);
    const subjGrades = gradesBySubject.get(key) ?? [];
    const avg =
      subjGrades.length > 0
        ? subjGrades.reduce((a, b) => a + b, 0) / subjGrades.length
        : null;
    const target = targetBySubject.get(key) ?? 7.5;
    const dueMs = parseDateStartMs(hw.dueDate);
    const daysLeft =
      dueMs !== null ? Math.round((dueMs - todayMs) / 86_400_000) : 4;

    let score = 0;
    const factors: string[] = [];

    if (dueMs !== null && daysLeft < 0) {
      score += 120;
      factors.push(`просрочено на ${Math.abs(daysLeft)} дн.`);
    } else if (daysLeft === 0) {
      score += 100;
      factors.push('срок сегодня');
    } else if (daysLeft === 1) {
      score += 80;
      factors.push('срок завтра');
    } else if (daysLeft <= 2) {
      score += 55;
      factors.push(`через ${daysLeft} дн.`);
    } else {
      score += Math.max(5, 30 - daysLeft * 3);
      factors.push(`срок через ${daysLeft} дн.`);
    }

    if (avg !== null) {
      const gap = target - avg;
      if (gap >= 1.5) {
        score += 45;
        factors.push(`отставание ${gap.toFixed(1)} от цели ${target}`);
      } else if (gap >= 0.5) {
        score += 25;
        factors.push(`средний ${avg.toFixed(1)} (цель ${target})`);
      }
    }

    if (/контрольн|кр|экзамен|зачет|сочинен|проект/i.test(hw.task)) {
      score += 20;
      factors.push('высокий вес работы');
    }

    if (hw.priority === 'high') score += 15;
    if (hw.priority === 'low') score -= 15;

    const priority: HomeworkPriority =
      score >= 85 ? 'high' : score >= 45 ? 'medium' : 'low';

    const bucket: PlanBucket =
      (dueMs !== null && daysLeft <= 1) || priority === 'high'
        ? 'must_today'
        : 'optional';

    const est = /контрольн|кр|сочинен|проект/i.test(hw.task)
      ? 45
      : /параграф|выуч|стих/i.test(hw.task)
        ? 25
        : 30;

    return {
      hw,
      score,
      priority,
      bucket,
      est,
      reason: factors.join(' • ') || 'оценено по срокам и успеваемости',
    };
  });

  evaluated.sort((a, b) => b.score - a.score);

  return evaluated.map((entry) => ({
    id: entry.hw.id,
    subjectName: entry.hw.subjectName,
    task: entry.hw.task,
    dueDate: entry.hw.dueDate,
    estimatedMinutes: entry.est,
    priority: entry.priority,
    bucket: entry.bucket,
    reason: entry.reason,
    completed: entry.hw.completed,
  }));
}

function parseAiPlanResponse(
  rawReply: string,
  allHomework: readonly NormalizedHomework[],
  grades: readonly GradeEntry[],
  subjects: readonly SubjectItem[]
): AiPlanTask[] {
  const cleaned = rawReply
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const hwById = new Map(allHomework.map((h) => [h.id, h]));

  const tryExtractArray = (input: string): Array<Record<string, unknown>> | null => {
    try {
      const parsed = JSON.parse(input) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
        );
      }
      if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        const candidateArr =
          rec.plan ?? rec.tasks ?? rec.todayPlan ?? rec.items ?? rec.selectedTasks;
        if (Array.isArray(candidateArr)) {
          return candidateArr.filter(
            (x): x is Record<string, unknown> => Boolean(x && typeof x === 'object')
          );
        }
      }
    } catch {
      // ignore
    }
    return null;
  };

  let items = tryExtractArray(cleaned);

  if (!items) {
    const objMatch = cleaned.match(/\{[\s\S]*\}/);
    if (objMatch) {
      items = tryExtractArray(objMatch[0]);
    }
  }

  if (!items) {
    const arrMatch = cleaned.match(/\[[\s\S]*\]/);
    if (arrMatch) {
      items = tryExtractArray(arrMatch[0]);
    }
  }

  if (!items || items.length === 0) {
    return buildDynamicFallbackPlan(allHomework, grades, subjects);
  }

  const result: AiPlanTask[] = [];
  const usedIds = new Set<string>();

  for (const row of items) {
    const rawId = typeof row.id === 'string' ? row.id.trim() : '';
    const rawSubject =
      typeof row.subjectName === 'string'
        ? row.subjectName.trim()
        : typeof row.subject_name === 'string'
          ? row.subject_name.trim()
          : '';
    const rawTask = typeof row.task === 'string' ? row.task.trim() : '';

    let matchedHw = rawId ? hwById.get(rawId) : undefined;
    if (!matchedHw && rawTask) {
      matchedHw = allHomework.find(
        (h) =>
          normalizeKey(h.task).includes(normalizeKey(rawTask)) ||
          normalizeKey(rawTask).includes(normalizeKey(h.task))
      );
    }
    if (!matchedHw && rawSubject) {
      matchedHw = allHomework.find(
        (h) =>
          !usedIds.has(h.id) &&
          normalizeKey(h.subjectName) === normalizeKey(rawSubject)
      );
    }

    const finalId = matchedHw?.id || rawId || `ai-task-${result.length + 1}`;
    if (usedIds.has(finalId)) continue;

    const finalSubject = matchedHw?.subjectName || rawSubject || 'Предмет';
    const finalTask = matchedHw?.task || rawTask;
    if (!finalTask) continue;

    const estRaw = Number(row.estimatedMinutes ?? row.minutes);
    const estimatedMinutes =
      Number.isFinite(estRaw) && estRaw >= 10 && estRaw <= 180
        ? Math.round(estRaw)
        : 30;

    const prioRaw = String(row.priority ?? row.priorityLevel ?? '')
      .trim()
      .toLowerCase();
    const priority: HomeworkPriority =
      prioRaw === 'high' || prioRaw === 'высокий'
        ? 'high'
        : prioRaw === 'low' || prioRaw === 'низкий'
          ? 'low'
          : prioRaw === 'medium' || prioRaw === 'средний'
            ? 'medium'
            : matchedHw?.priority ?? 'medium';

    const bucketRaw = String(row.bucket ?? row.category ?? row.group ?? '')
      .trim()
      .toLowerCase();
    const bucket: PlanBucket =
      bucketRaw === 'must_today' ||
      bucketRaw === 'today' ||
      bucketRaw === 'must' ||
      bucketRaw === 'сегодня'
        ? 'must_today'
        : bucketRaw === 'optional' ||
            bucketRaw === 'nice_to_have' ||
            bucketRaw === 'желательно'
          ? 'optional'
          : priority === 'high'
            ? 'must_today'
            : 'optional';

    const reason =
      typeof row.reason === 'string' && row.reason.trim()
        ? row.reason.trim()
        : 'Определено ИИ по срокам, оценкам и целям';

    usedIds.add(finalId);
    result.push({
      id: finalId,
      subjectName: finalSubject,
      task: finalTask,
      dueDate:
        matchedHw?.dueDate || (typeof row.dueDate === 'string' ? row.dueDate : ''),
      estimatedMinutes,
      priority,
      bucket,
      reason,
      completed: Boolean(matchedHw?.completed),
    });
  }

  if (result.length === 0) {
    return buildDynamicFallbackPlan(allHomework, grades, subjects);
  }

  const bucketRank: Record<PlanBucket, number> = {
    must_today: 0,
    optional: 1,
  };
  const prioRank: Record<HomeworkPriority, number> = {
    high: 0,
    medium: 1,
    low: 2,
  };

  return result.sort(
    (a, b) =>
      bucketRank[a.bucket] - bucketRank[b.bucket] ||
      prioRank[a.priority] - prioRank[b.priority]
  );
}

interface TodayPlanProps {
  userId?: string;
}

export default function TodayPlan({ userId }: TodayPlanProps) {
  const initialSnap = useMemo(() => readLocalSnapshot(), []);

  const [grades, setGrades] = useState<GradeEntry[]>(initialSnap.grades);
  const [subjects, setSubjects] = useState<SubjectItem[]>(initialSnap.subjects);
  const [homework, setHomework] = useState<NormalizedHomework[]>(initialSnap.homework);
  const [schedule, setSchedule] = useState<Record<string, string[]>>(initialSnap.schedule);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [reloadTick, setReloadTick] = useState<number>(0);
  const [aiPlan, setAiPlan] = useState<AiDailyPlanResult | null>(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const fp = `${todayIso}::count=${initialSnap.homework.length}::${initialSnap.homework
      .map(
        (h) =>
          `${h.id}|${normalizeKey(h.subjectName)}|${normalizeKey(h.task)}|${h.dueDate}|${h.priority ?? 'medium'}`
      )
      .sort()
      .join('||')}`;
    const tasks = buildDynamicFallbackPlan(
      initialSnap.homework,
      initialSnap.grades,
      initialSnap.subjects
    );
    return {
      fingerprint: fp,
      tasks,
      totalMinutes: tasks.reduce((s, t) => s + t.estimatedMinutes, 0),
      updatedAt: Date.now(),
    };
  });

  const analysisSeqRef = useRef<number>(0);

  const triggerReload = useCallback(() => {
    setReloadTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const onSync = () => {
      setReloadTick((prev) => prev + 1);
    };
    window.addEventListener(DATA_SYNC_EVENT, onSync);
    window.addEventListener('storage', onSync);
    return () => {
      window.removeEventListener(DATA_SYNC_EVENT, onSync);
      window.removeEventListener('storage', onSync);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadAll = async () => {
      const localSnap = readLocalSnapshot();
      const targetUserId = userId || getCachedActiveUser()?.id;

      if (!isSupabaseConfigured || !supabase || !targetUserId) {
        if (!cancelled) {
          setGrades(localSnap.grades);
          setSubjects(localSnap.subjects);
          setHomework(localSnap.homework);
          setSchedule(localSnap.schedule);
          setRefreshing(false);
        }
        return;
      }

      try {
        const { data: profileRow } = await supabase
          .from('user_profiles')
          .select('app_state')
          .eq('user_id', targetUserId)
          .maybeSingle();

        const appState =
          profileRow?.app_state && typeof profileRow.app_state === 'object'
            ? (profileRow.app_state as Record<string, unknown>)
            : null;

        const cloudGrades = appState
          ? safeParseJson<GradeEntry[]>(appState.priority_grades_rb_v1, localSnap.grades)
          : localSnap.grades;

        const cloudSubjects = appState
          ? safeParseJson<SubjectItem[]>(
              appState.priority_subjects_rb_v1,
              localSnap.subjects
            )
          : localSnap.subjects;

        const cloudSchedule = appState
          ? safeParseJson<Record<string, string[]>>(
              appState.priority_schedule_rb_v1,
              localSnap.schedule
            )
          : localSnap.schedule;

        const { data: hwRows } = await supabase
          .from('homework')
          .select(
            'id, subject_name, task, due_date, priority, reason, completed, created_at'
          )
          .eq('user_id', targetUserId)
          .order('created_at', { ascending: false });

        let resolvedHw: NormalizedHomework[] = [];
        if (Array.isArray(hwRows) && hwRows.length > 0) {
          resolvedHw = hwRows.map((r, idx) => {
            const rec = r as Record<string, unknown>;
            const ts =
              typeof rec.created_at === 'string' ? Date.parse(rec.created_at) : NaN;
            return {
              id: String(rec.id ?? `hw-${idx}`),
              subjectName: String(rec.subject_name ?? 'Предмет'),
              task: String(rec.task ?? 'Задание'),
              dueDate: String(rec.due_date ?? ''),
              completed: Boolean(rec.completed),
              priority:
                rec.priority === 'high' ||
                rec.priority === 'medium' ||
                rec.priority === 'low'
                  ? rec.priority
                  : undefined,
              reason: typeof rec.reason === 'string' ? rec.reason : undefined,
              createdAt: Number.isFinite(ts) ? ts : Date.now() - idx * 1000,
            };
          });
        } else if (appState) {
          const fromState = safeParseJson<Array<Record<string, unknown>>>(
            appState.priority_homework_rb_v1,
            []
          );
          resolvedHw =
            fromState.length > 0
              ? fromState.map((item, idx) => ({
                  id: String(item.id ?? `st-hw-${idx}`),
                  subjectName: String(
                    item.subjectName ?? item.subject_name ?? 'Предмет'
                  ),
                  task: String(item.task ?? item.title ?? item.description ?? 'Задание'),
                  dueDate: String(item.dueDate ?? item.due_date ?? ''),
                  completed: Boolean(item.completed ?? item.is_completed ?? false),
                  priority:
                    item.priority === 'high' ||
                    item.priority === 'medium' ||
                    item.priority === 'low'
                      ? item.priority
                      : undefined,
                  reason: typeof item.reason === 'string' ? item.reason : undefined,
                  createdAt:
                    typeof item.createdAt === 'number'
                      ? item.createdAt
                      : Date.now() - idx * 1000,
                }))
              : localSnap.homework;
        } else {
          resolvedHw = localSnap.homework;
        }

        if (!cancelled) {
          setGrades(Array.isArray(cloudGrades) ? cloudGrades : []);
          setSubjects(Array.isArray(cloudSubjects) ? cloudSubjects : []);
          setHomework(resolvedHw);
          setSchedule(
            cloudSchedule && typeof cloudSchedule === 'object' ? cloudSchedule : {}
          );
        }
      } catch {
        if (!cancelled) {
          setGrades(localSnap.grades);
          setSubjects(localSnap.subjects);
          setHomework(localSnap.homework);
          setSchedule(localSnap.schedule);
        }
      } finally {
        if (!cancelled) {
          setRefreshing(false);
        }
      }
    };

    void loadAll();
    return () => {
      cancelled = true;
    };
  }, [userId, reloadTick]);

  const homeworkFingerprint = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const list = homework
      .map(
        (h) =>
          `${h.id}|${normalizeKey(h.subjectName)}|${normalizeKey(h.task)}|${h.dueDate}|${h.priority ?? 'medium'}`
      )
      .sort();
    return `${todayIso}::count=${list.length}::${list.join('||')}`;
  }, [homework]);

  const overallAvg = useMemo(() => {
    const vals = grades
      .map((g) => g.value)
      .filter((v) => typeof v === 'number' && !Number.isNaN(v));
    if (vals.length === 0) return null;
    return Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
  }, [grades]);

  const runAiPlanAnalysis = useCallback(async () => {
    const seq = ++analysisSeqRef.current;

    if (homework.length === 0) {
      setAiPlan({
        fingerprint: homeworkFingerprint,
        tasks: [],
        totalMinutes: 0,
        updatedAt: Date.now(),
      });
      return;
    }

    const providers = getAvailableAiProviders();
    const selected = loadSelectedAiProvider();
    const activeProvider: AiProviderId =
      providers.find((p) => p.id === selected && p.configured)?.id ??
      providers.find((p) => p.configured)?.id ??
      selected;

    const anyConfigured = providers.some((p) => p.configured);
    if (!anyConfigured) {
      const fallbackTasks = buildDynamicFallbackPlan(homework, grades, subjects);
      if (analysisSeqRef.current === seq) {
        setAiPlan({
          fingerprint: homeworkFingerprint,
          tasks: fallbackTasks,
          totalMinutes: fallbackTasks.reduce((s, t) => s + t.estimatedMinutes, 0),
          updatedAt: Date.now(),
        });
      }
      return;
    }

    const todayStr = new Date().toISOString().slice(0, 10);

    const gradesSummary = grades
      .filter((g) => typeof g.value === 'number' && !Number.isNaN(g.value))
      .map((g) => ({
        subjectName: g.subjectName,
        value: g.value,
        date: g.date ?? null,
      }));

    const compactHw = homework.map((h) => ({
      id: h.id,
      subjectName: h.subjectName,
      task: h.task,
      dueDate: h.dueDate || null,
      completed: Boolean(h.completed),
    }));

    const compactSubjects = subjects.map((s) => ({
      name: s.name,
      targetGrade: s.targetGrade ?? null,
      yearGrade: s.yearGrade ?? null,
    }));

    const prompt = [
      `Сегодняшняя дата: ${todayStr}.`,
      'Ты — умный академический планировщик. Не используй фиксированный лимит задач и не действуй по шаблону.',
      'Проанализируй каждое задание и разбей задачи на две группы:',
      '1. "must_today" — что реально нужно сделать сегодня (просроченное, на сегодня/завтра, критичное для оценки/цели или крупная работа с близким сроком).',
      '2. "optional" — что желательно сделать (полезно сделать заранее или при свободном времени, но дедлайн ещё не горит).',
      'Для каждого задания сам определи:',
      '- bucket: "must_today" или "optional"',
      '- priority: "high" | "medium" | "low"',
      '- estimatedMinutes: реалистичное время в минутах',
      '- reason: краткое конкретное обоснование, почему задача попала в эту группу и получила такой приоритет',
      'Ответь СТРОГО в формате JSON без markdown и лишнего текста:',
      '{"tasks":[{"id":"...","subjectName":"...","task":"...","dueDate":"...","estimatedMinutes":30,"priority":"high|medium|low","bucket":"must_today|optional","reason":"обоснование"}]}',
      `Задания: ${JSON.stringify(compactHw)}`,
      `Предметы и цели: ${JSON.stringify(compactSubjects)}`,
      `Оценки: ${JSON.stringify(gradesSummary)}`,
      `Расписание: ${JSON.stringify(schedule)}`,
    ].join('\n');

    try {
      const res = await sendAiMessage(prompt, [], activeProvider, []);
      if (analysisSeqRef.current !== seq) return;

      const parsedTasks = parseAiPlanResponse(
        res.reply,
        homework,
        grades,
        subjects
      );

      setAiPlan({
        fingerprint: homeworkFingerprint,
        tasks: parsedTasks,
        totalMinutes: parsedTasks.reduce((s, t) => s + t.estimatedMinutes, 0),
        updatedAt: Date.now(),
      });
    } catch {
      if (analysisSeqRef.current !== seq) return;
      const fallbackTasks = buildDynamicFallbackPlan(homework, grades, subjects);
      setAiPlan({
        fingerprint: homeworkFingerprint,
        tasks: fallbackTasks,
        totalMinutes: fallbackTasks.reduce((s, t) => s + t.estimatedMinutes, 0),
        updatedAt: Date.now(),
      });
    }
  }, [grades, homework, homeworkFingerprint, schedule, subjects]);

  useEffect(() => {
    if (aiPlan && aiPlan.fingerprint === homeworkFingerprint) {
      return;
    }

    const timer = window.setTimeout(() => {
      void runAiPlanAnalysis();
    }, 0);

    return () => window.clearTimeout(timer);
  }, [aiPlan, homeworkFingerprint, runAiPlanAnalysis]);

  const handleManualRefresh = () => {
    setRefreshing(true);
    triggerReload();
    window.setTimeout(() => {
      void runAiPlanAnalysis();
      setRefreshing(false);
    }, 0);
  };

  const completedById = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const h of homework) {
      map.set(h.id, Boolean(h.completed));
    }
    return map;
  }, [homework]);

  const planTasks = useMemo(() => {
    const base =
      aiPlan && aiPlan.fingerprint === homeworkFingerprint
        ? aiPlan.tasks
        : buildDynamicFallbackPlan(homework, grades, subjects);

    return base.map((t) => ({
      ...t,
      completed: completedById.get(t.id) ?? Boolean(t.completed),
    }));
  }, [aiPlan, completedById, grades, homework, homeworkFingerprint, subjects]);

  const mustTodayTasks = useMemo(
    () => planTasks.filter((t) => t.bucket === 'must_today'),
    [planTasks]
  );

  const optionalTasks = useMemo(
    () => planTasks.filter((t) => t.bucket === 'optional'),
    [planTasks]
  );

  const totalPlannedMinutes = useMemo(
    () => mustTodayTasks.reduce((acc, item) => acc + item.estimatedMinutes, 0),
    [mustTodayTasks]
  );

  const toggleHomeworkDone = (id: string) => {
    setHomework((prev) => {
      let changedItem: NormalizedHomework | null = null;
      const updated = prev.map((item) => {
        if (item.id !== id) return item;
        const nextItem: NormalizedHomework = { ...item, completed: !item.completed };
        changedItem = nextItem;
        return nextItem;
      });
      writeLocalHomework(updated);
      if (changedItem) {
        void persistHomeworkCompletionToDb(changedItem, updated, userId);
      }
      return updated;
    });
  };

  const topPick = mustTodayTasks[0] ?? planTasks[0] ?? null;

  const renderTaskRow = (item: AiPlanTask, indexLabel: string) => (
    <div
      key={item.id}
      className="flex items-start justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/70 p-4 transition"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-xs font-bold text-slate-500">
          {indexLabel}
        </span>
        <button
          type="button"
          onClick={() => toggleHomeworkDone(item.id)}
          className="mt-0.5 cursor-pointer text-slate-400 transition hover:text-emerald-400"
          aria-label="Отметить задачу выполненной"
        >
          {item.completed ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          ) : (
            <Circle className="h-5 w-5" />
          )}
        </button>

        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3
              className={`font-semibold ${
                item.completed ? 'line-through text-slate-500' : 'text-slate-100'
              }`}
            >
              {item.task}
            </h3>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
                PRIORITY_META[item.priority].badgeClass
              }`}
            >
              {PRIORITY_META[item.priority].label}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span className="font-medium text-emerald-300">
              {item.subjectName}
            </span>
            <span>•</span>
            <span>~{item.estimatedMinutes} мин</span>
            {item.dueDate && (
              <>
                <span>•</span>
                <span>{item.dueDate}</span>
              </>
            )}
            {item.reason && (
              <>
                <span>•</span>
                <span>{item.reason}</span>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight text-white">
          План на сегодня
        </h1>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200">
            <GraduationCap className="h-4 w-4 text-emerald-400" />
            <span>
              Средний балл:{' '}
              <strong className="text-white">
                {overallAvg !== null ? overallAvg : '—'}
              </strong>
            </span>
          </div>

          <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-200">
            <Clock className="h-4 w-4 text-sky-400" />
            <span>
              Сегодня: <strong className="text-white">{totalPlannedMinutes} мин</strong>
            </span>
          </div>

          <button
            type="button"
            disabled={refreshing}
            onClick={handleManualRefresh}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Обновить
          </button>
        </div>
      </div>

      {planTasks.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-8 text-center text-sm text-slate-400">
          Задач нет.
        </div>
      ) : (
        <>
          {topPick && (
            <div className="rounded-2xl border border-emerald-500/30 bg-gradient-to-r from-emerald-500/10 via-slate-900 to-slate-900 p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-3 py-1 text-xs font-semibold text-emerald-300">
                      <Flame className="h-3.5 w-3.5" />
                      Первое (~{topPick.estimatedMinutes} мин)
                    </span>
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                        PRIORITY_META[topPick.priority].badgeClass
                      }`}
                    >
                      {PRIORITY_META[topPick.priority].label}
                    </span>
                  </div>
                  <h2
                    className={`text-lg font-semibold ${
                      topPick.completed ? 'line-through text-slate-400' : 'text-white'
                    }`}
                  >
                    {topPick.task}
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                    <span className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2.5 py-1">
                      <BookOpen className="h-3.5 w-3.5 text-emerald-400" />
                      {topPick.subjectName}
                    </span>
                    {topPick.dueDate && (
                      <span className="rounded-md bg-slate-800 px-2.5 py-1">
                        До {topPick.dueDate}
                      </span>
                    )}
                    {topPick.reason && (
                      <span className="rounded-md bg-slate-800/80 px-2.5 py-1 text-slate-300">
                        {topPick.reason}
                      </span>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => toggleHomeworkDone(topPick.id)}
                  className={`inline-flex cursor-pointer items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
                    topPick.completed
                      ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25'
                      : 'bg-emerald-400 text-slate-950 hover:bg-emerald-300'
                  }`}
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {topPick.completed ? 'Выполнено' : 'Готово'}
                </button>
              </div>
            </div>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Нужно сделать сегодня
              </h2>
              <span className="text-xs text-slate-400">
                {mustTodayTasks.length}
              </span>
            </div>

            {mustTodayTasks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-5 text-center text-xs text-slate-400">
                Обязательных задач на сегодня нет.
              </div>
            ) : (
              <div className="space-y-3">
                {mustTodayTasks.map((item, idx) =>
                  renderTaskRow(item, `#${idx + 1}`)
                )}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="inline-flex items-center gap-2 text-base font-semibold text-slate-200">
                <Sparkles className="h-4 w-4 text-sky-400" />
                <span>Желательно сделать</span>
              </h2>
              <span className="text-xs text-slate-400">
                {optionalTasks.length}
              </span>
            </div>

            {optionalTasks.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/30 p-5 text-center text-xs text-slate-400">
                Дополнительных задач на потом нет.
              </div>
            ) : (
              <div className="space-y-3">
                {optionalTasks.map((item, idx) =>
                  renderTaskRow(item, `+${idx + 1}`)
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}