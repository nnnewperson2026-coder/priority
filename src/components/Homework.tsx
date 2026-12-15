import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronUp,
  Circle,
  Flame,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  GradeEntry,
  HomeworkItem,
  HomeworkPriority,
  PageId,
} from '../types';
import {
  HOMEWORK_STORAGE_KEY,
  resolveNextLessonDateForSubject,
} from '../services/aiAssistant';

const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const DATA_SYNC_EVENT = 'priority:data-updated';
const AI_DRAFT_PROMPT_STORAGE_KEY = 'priority_ai_draft_prompt_v1';

interface SubjectEvalMeta {
  name: string;
  targetGrade: number | null;
  avgGrade: number | null;
}

interface HomeworkProps {
  onNavigate?: (page: PageId) => void;
}

function startAiBreakdownForHomework(
  item: HomeworkItem,
  onNavigate?: (page: PageId) => void
): void {
  if (!onNavigate) return;
  const prompt = [
    `Помоги разобрать домашнее задание без тупой зубрёжки.`,
    `Предмет: ${item.subjectName}.`,
    `Задание: ${item.task}.`,
    `Объясни ключевые понятия простыми словами, дай краткий разбор шагов и задай 2–3 вопроса для самопроверки.`,
  ].join(' ');

  try {
    window.localStorage.setItem(AI_DRAFT_PROMPT_STORAGE_KEY, prompt);
  } catch {
    // ignore
  }
  onNavigate('ai');
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysUntil(dueDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return 7;
  const today = new Date(`${getTodayIso()}T00:00:00`);
  const target = new Date(`${dueDate}T00:00:00`);
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

function readActiveHomework(): HomeworkItem[] {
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
        typeof (item as HomeworkItem).task === 'string' &&
        !(item as HomeworkItem).completed
    );
  } catch {
    return [];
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

function computePriorityScore(
  item: HomeworkItem,
  subjectsMeta: SubjectEvalMeta[]
): { score: number; laggingGap: number } {
  let score = 0;

  if (item.priority === 'high') score += 45;
  else if (item.priority === 'medium') score += 25;
  else score += 10;

  const diff = daysUntil(item.dueDate);
  if (diff < 0) score += 60;
  else if (diff === 0) score += 45;
  else if (diff === 1) score += 30;
  else if (diff <= 3) score += 15;

  const subj = subjectsMeta.find(
    (s) => s.name.toLowerCase() === item.subjectName.trim().toLowerCase()
  );

  let laggingGap = 0;
  if (
    subj &&
    typeof subj.avgGrade === 'number' &&
    typeof subj.targetGrade === 'number' &&
    subj.avgGrade < subj.targetGrade
  ) {
    laggingGap = Number((subj.targetGrade - subj.avgGrade).toFixed(1));
    score += Math.min(35, Math.round(laggingGap * 15));
  } else if (subj?.targetGrade && subj.targetGrade >= 8) {
    score += 10;
  }

  return { score, laggingGap };
}

function formatDiaryDayTitle(dueDate: string): {
  title: string;
  subtitle: string;
  urgent: boolean;
} {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
    return { title: 'Ближайший урок', subtitle: 'Без даты', urgent: false };
  }
  const diff = daysUntil(dueDate);
  const dateObj = new Date(`${dueDate}T00:00:00`);
  const weekday = dateObj.toLocaleDateString('ru-RU', { weekday: 'long' });
  const shortDate = dateObj.toLocaleDateString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
  });
  const capWeekday = weekday.charAt(0).toUpperCase() + weekday.slice(1);

  if (diff < 0) {
    return {
      title: `Просрочено • ${capWeekday}`,
      subtitle: shortDate,
      urgent: true,
    };
  }
  if (diff === 0) {
    return {
      title: `Сегодня • ${capWeekday}`,
      subtitle: shortDate,
      urgent: true,
    };
  }
  if (diff === 1) {
    return {
      title: `Завтра • ${capWeekday}`,
      subtitle: shortDate,
      urgent: true,
    };
  }
  return {
    title: `${capWeekday}`,
    subtitle: shortDate,
    urgent: false,
  };
}

const PRIORITY_BADGE: Record<
  HomeworkPriority,
  { label: string; className: string }
> = {
  high: {
    label: 'Высокий',
    className: 'border-rose-500/30 bg-rose-500/10 text-rose-300',
  },
  medium: {
    label: 'Средний',
    className: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  },
  low: {
    label: 'Низкий',
    className: 'border-slate-700 bg-slate-800/80 text-slate-300',
  },
};

export default function Homework({ onNavigate }: HomeworkProps) {
  const [items, setItems] = useState<HomeworkItem[]>(() => readActiveHomework());
  const [subjectsMeta, setSubjectsMeta] = useState<SubjectEvalMeta[]>(() =>
    readSubjectsEvalMeta()
  );
  const [isFormOpen, setIsFormOpen] = useState(false);

  const [subjectName, setSubjectName] = useState('');
  const [task, setTask] = useState('');
  const [priority, setPriority] = useState<HomeworkPriority>('medium');

  const reloadFromStorage = useCallback(() => {
    setItems(readActiveHomework());
    setSubjectsMeta(readSubjectsEvalMeta());
  }, []);

  useEffect(() => {
    window.addEventListener(DATA_SYNC_EVENT, reloadFromStorage);
    window.addEventListener('storage', reloadFromStorage);
    return () => {
      window.removeEventListener(DATA_SYNC_EVENT, reloadFromStorage);
      window.removeEventListener('storage', reloadFromStorage);
    };
  }, [reloadFromStorage]);

  const persistItems = useCallback((next: HomeworkItem[]) => {
    setItems(next);
    try {
      window.localStorage.setItem(HOMEWORK_STORAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new Event(DATA_SYNC_EVENT));
    } catch {
      // ignore
    }
  }, []);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTask = task.trim();
    if (!cleanTask) return;

    const cleanSubject =
      subjectName.trim() || subjectsMeta[0]?.name || 'Предмет';
    const nextLessonDate = resolveNextLessonDateForSubject(cleanSubject);

    const newItem: HomeworkItem = {
      id: `hw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      subjectName: cleanSubject,
      task: cleanTask,
      dueDate: nextLessonDate,
      priority,
      completed: false,
      createdAt: Date.now(),
    };

    persistItems([newItem, ...items]);
    setTask('');
    setIsFormOpen(false);
  };

  const completeAndRemove = (id: string) => {
    persistItems(items.filter((item) => item.id !== id));
  };

  const changePriority = (id: string, nextPriority: HomeworkPriority) => {
    persistItems(
      items.map((item) =>
        item.id === id ? { ...item, priority: nextPriority } : item
      )
    );
  };

  const scoredItems = useMemo(() => {
    return items
      .map((item) => {
        const meta = computePriorityScore(item, subjectsMeta);
        return {
          item,
          score: meta.score,
          laggingGap: meta.laggingGap,
        };
      })
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return b.item.createdAt - a.item.createdAt;
      });
  }, [items, subjectsMeta]);

  const diaryGroups = useMemo(() => {
    const map = new Map<
      string,
      Array<{ item: HomeworkItem; score: number; laggingGap: number }>
    >();

    for (const entry of scoredItems) {
      const key = entry.item.dueDate || 'no-date';
      const bucket = map.get(key) ?? [];
      bucket.push(entry);
      map.set(key, bucket);
    }

    return Array.from(map.entries())
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([dueDate, entries]) => ({
        dueDate,
        meta: formatDiaryDayTitle(dueDate),
        entries,
      }));
  }, [scoredItems]);

  const topEntry = scoredItems[0] ?? null;
  const previewNextDate = useMemo(() => {
    const subj = subjectName.trim() || subjectsMeta[0]?.name || '';
    return subj ? resolveNextLessonDateForSubject(subj) : null;
  }, [subjectName, subjectsMeta]);

  return (
    <div className="mx-auto max-w-6xl space-y-3.5 px-1 sm:space-y-4 sm:px-2 md:px-1">
      <header className="flex flex-col gap-2.5 pl-10 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3 sm:pl-12 md:pl-0">
        <div className="min-w-0">
          <h1 className="text-xl font-bold text-white sm:text-2xl">
            Дневник заданий
          </h1>
          <p className="text-xs text-slate-400 sm:text-sm">
            Автосрок по следующему уроку • приоритет по целям и проседающим
            оценкам
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-h-[38px] items-center rounded-xl border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs text-slate-300">
            Активных: <strong className="ml-1 text-white">{items.length}</strong>
          </span>
          <button
            type="button"
            onClick={() => setIsFormOpen((prev) => !prev)}
            className="inline-flex min-h-[38px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/25 sm:flex-initial"
          >
            <Plus className="h-4 w-4" />
            <span>Добавить вручную</span>
            {isFormOpen ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </button>
        </div>
      </header>

      {isFormOpen && (
        <form
          onSubmit={handleAdd}
          className="grid grid-cols-1 gap-2.5 rounded-2xl border border-slate-800 bg-slate-900/70 p-3.5 sm:grid-cols-2 sm:p-4 lg:grid-cols-12"
        >
          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs text-slate-400">Предмет</label>
            <input
              type="text"
              list="homework-subjects-list"
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
              placeholder={subjectsMeta[0]?.name || 'Например, Физика'}
              className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
            />
            <datalist id="homework-subjects-list">
              {subjectsMeta.map((s) => (
                <option key={s.name} value={s.name} />
              ))}
            </datalist>
          </div>

          <div className="lg:col-span-5">
            <label className="mb-1 block text-xs text-slate-400">Задание</label>
            <input
              type="text"
              value={task}
              onChange={(e) => setTask(e.target.value)}
              placeholder="§14, номера 1–5 или задача..."
              className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
            />
          </div>

          <div className="lg:col-span-2">
            <label className="mb-1 block text-xs text-slate-400">
              Приоритет
            </label>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as HomeworkPriority)}
              className="h-11 w-full rounded-xl border border-slate-700 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-500"
            >
              <option value="high">Высокий</option>
              <option value="medium">Средний</option>
              <option value="low">Низкий</option>
            </select>
          </div>

          <div className="flex items-end lg:col-span-2">
            <button
              type="submit"
              disabled={!task.trim()}
              className="flex h-11 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
            >
              <Plus className="h-4 w-4" />
              <span>Записать</span>
            </button>
          </div>

          {previewNextDate && (
            <p className="text-xs text-slate-400 sm:col-span-2 lg:col-span-12">
              Следующий урок по расписанию поставит срок автоматически:{' '}
              <span className="font-mono text-emerald-400">
                {formatDiaryDayTitle(previewNextDate).title} (
                {formatDiaryDayTitle(previewNextDate).subtitle})
              </span>
            </p>
          )}
        </form>
      )}

      {topEntry && (
        <div className="flex flex-col justify-between gap-3 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 sm:flex-row sm:items-center sm:p-4">
          <div className="flex min-w-0 items-start gap-3">
            <Flame className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            <div className="min-w-0">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-300">
                Фокус сейчас • {topEntry.item.subjectName}
                {topEntry.laggingGap > 0 &&
                  ` • отстаёт от цели на ${topEntry.laggingGap}`}
              </p>
              <p className="mt-0.5 break-words text-sm font-medium text-white">
                {topEntry.item.task}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {onNavigate && (
              <button
                type="button"
                onClick={() =>
                  startAiBreakdownForHomework(topEntry.item, onNavigate)
                }
                className="min-h-[38px] flex-1 cursor-pointer rounded-xl border border-emerald-500/30 bg-slate-950/70 px-3 py-2 text-xs font-medium text-emerald-300 transition hover:bg-slate-900 sm:flex-initial"
              >
                Разобрать в ИИ
              </button>
            )}
            <button
              type="button"
              onClick={() => completeAndRemove(topEntry.item.id)}
              className="min-h-[38px] flex-1 cursor-pointer rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 sm:flex-initial"
            >
              Сделано
            </button>
          </div>
        </div>
      )}

      {diaryGroups.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-6 text-center text-sm text-slate-400 sm:p-8">
          Активных домашек нет. Напиши в «ИИ-чат», что задали, и они сами
          разложатся по дням уроков.
        </div>
      ) : (
        <div className="space-y-3.5 sm:space-y-4">
          {diaryGroups.map(({ dueDate, meta, entries }) => (
            <section
              key={dueDate}
              className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 sm:p-4"
            >
              <div className="mb-3 flex items-center justify-between border-b border-slate-800/80 pb-2.5">
                <div className="flex items-center gap-2">
                  {meta.urgent ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
                  ) : (
                    <Calendar className="h-4 w-4 shrink-0 text-emerald-400" />
                  )}
                  <h2
                    className={`text-sm font-semibold ${
                      meta.urgent ? 'text-rose-300' : 'text-white'
                    }`}
                  >
                    {meta.title}
                  </h2>
                </div>
                <span className="font-mono text-xs text-slate-400">
                  {meta.subtitle}
                </span>
              </div>

              <div className="space-y-2">
                {entries.map(({ item, score, laggingGap }) => {
                  const badge = PRIORITY_BADGE[item.priority];

                  return (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-800 bg-slate-950/80 p-3 transition hover:border-slate-700"
                    >
                      <div className="flex flex-col gap-2.5 lg:flex-row lg:items-start lg:justify-between">
                        <button
                          type="button"
                          onClick={() => completeAndRemove(item.id)}
                          title="Отметить выполненным и убрать"
                          className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left"
                        >
                          <Circle className="mt-0.5 h-5 w-5 shrink-0 text-slate-500 transition-colors hover:text-emerald-400" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-emerald-400">
                                {item.subjectName}
                              </span>
                              <span
                                className={`rounded-lg border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                              {laggingGap > 0 && (
                                <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-300">
                                  ниже цели на {laggingGap}
                                </span>
                              )}
                              <span className="font-mono text-[11px] text-slate-500">
                                вес: {score}
                              </span>
                            </div>

                            <p className="mt-1.5 break-words text-sm text-slate-100">
                              {item.task}
                            </p>

                            {item.reason && (
                              <p className="mt-1 break-words text-xs text-slate-400">
                                {item.reason}
                              </p>
                            )}
                          </div>
                        </button>

                        <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-slate-800/70 pt-2 lg:shrink-0 lg:border-t-0 lg:pt-0">
                          {onNavigate && (
                            <button
                              type="button"
                              title="Разобрать в ИИ"
                              onClick={() =>
                                startAiBreakdownForHomework(item, onNavigate)
                              }
                              className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-2.5 text-xs text-slate-300 transition hover:bg-emerald-500/10 hover:text-emerald-300"
                            >
                              <BookOpen className="h-4 w-4 text-emerald-400" />
                              <span className="sm:hidden">ИИ</span>
                            </button>
                          )}

                          <select
                            aria-label="Изменить приоритет"
                            value={item.priority}
                            onChange={(e) =>
                              changePriority(
                                item.id,
                                e.target.value as HomeworkPriority
                              )
                            }
                            className="h-9 cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-200 outline-none focus:border-emerald-500"
                          >
                            <option value="high">Высокий</option>
                            <option value="medium">Средний</option>
                            <option value="low">Низкий</option>
                          </select>

                          <button
                            type="button"
                            aria-label="Выполнено"
                            onClick={() => completeAndRemove(item.id)}
                            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl text-slate-500 transition hover:bg-rose-950/40 hover:text-rose-300"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}