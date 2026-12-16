import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Search, X } from 'lucide-react';

const BASE_DAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница'];
const BASE_DAY_CODES = ['ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ'];

const SATURDAY_NAME = 'Суббота';
const SATURDAY_CODE = 'СБ';
const SATURDAY_ENABLED_STORAGE_KEY = 'priority_schedule_saturday_v1';

const LESSON_TIMES = [
  '08:00–08:45',
  '09:00–09:45',
  '10:00–10:45',
  '11:00–11:45',
  '12:00–12:45',
  '13:00–13:45',
  '14:00–14:45',
  '15:00–15:45',
];

const DEFAULT_SUBJECTS = [
  'Белорусский язык',
  'Белорусская литература',
  'Русский язык',
  'Русская литература',
  'Иностранный язык',
  'Математика',
  'Информатика',
  'История Беларуси',
  'Всемирная история',
  'Обществоведение',
  'География',
  'Биология',
  'Физика',
  'Астрономия',
  'Химия',
  'Физическая культура и здоровье',
];

const SCHEDULE_STORAGE_KEY = 'priority_schedule_rb_v1';
const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const DATA_SYNC_EVENT = 'priority:data-updated';
const SCHEDULE_HYDRATED_EVENT = 'priority:schedule-hydrated';

const ALL_POSSIBLE_DAYS = [...BASE_DAYS, SATURDAY_NAME];
const EMPTY_DAY = () => Array.from({ length: LESSON_TIMES.length }, () => '');

function loadSaturdayEnabled(): boolean {
  try {
    return (
      window.localStorage.getItem(SATURDAY_ENABLED_STORAGE_KEY) === 'true'
    );
  } catch {
    return false;
  }
}

function getTodayWeekdayIndex(daysCount: number): number {
  const jsDay = new Date().getDay();
  if (jsDay >= 1 && jsDay <= 5) {
    return jsDay - 1;
  }
  if (jsDay === 6 && daysCount > 5) {
    return 5;
  }
  return 0;
}

function formatLessonsWord(count: number): string {
  const mod100 = count % 100;
  if (mod100 >= 11 && mod100 <= 14) return 'уроков';
  const mod10 = count % 10;
  if (mod10 === 1) return 'урок';
  if (mod10 >= 2 && mod10 <= 4) return 'урока';
  return 'уроков';
}

function loadSubjectsFromStorage(): string[] {
  try {
    const raw = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (!raw) return DEFAULT_SUBJECTS;

    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { subjects?: unknown }).subjects)
        ? (parsed as { subjects: unknown[] }).subjects
        : null;

    if (!list) return DEFAULT_SUBJECTS;

    const names = list
      .map((item) => {
        if (typeof item === 'string') return item.trim();
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { name?: unknown }).name === 'string'
        ) {
          return (item as { name: string }).name.trim();
        }
        return '';
      })
      .filter(Boolean);

    const unique = Array.from(new Set(names));
    return unique.length > 0 ? unique : DEFAULT_SUBJECTS;
  } catch {
    return DEFAULT_SUBJECTS;
  }
}

function loadScheduleFromStorage(): Record<string, string[]> {
  const fallback = Object.fromEntries(
    ALL_POSSIBLE_DAYS.map((day) => [day, EMPTY_DAY()])
  );
  try {
    const raw = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      ALL_POSSIBLE_DAYS.map((day) => {
        const list = parsed?.[day];
        if (!Array.isArray(list)) return [day, EMPTY_DAY()];
        return [
          day,
          Array.from({ length: LESSON_TIMES.length }, (_, i) =>
            typeof list[i] === 'string' ? list[i] : ''
          ),
        ];
      })
    );
  } catch {
    return fallback;
  }
}

export default function Schedule() {
  const [saturdayEnabled, setSaturdayEnabled] = useState<boolean>(() =>
    loadSaturdayEnabled()
  );
  const days = useMemo(
    () => (saturdayEnabled ? [...BASE_DAYS, SATURDAY_NAME] : BASE_DAYS),
    [saturdayEnabled]
  );
  const dayCodes = useMemo(
    () => (saturdayEnabled ? [...BASE_DAY_CODES, SATURDAY_CODE] : BASE_DAY_CODES),
    [saturdayEnabled]
  );

  const todayIndex = useMemo(
    () => getTodayWeekdayIndex(days.length),
    [days.length]
  );
  const [currentDayIndex, setCurrentDayIndex] = useState<number>(() =>
    getTodayWeekdayIndex(loadSaturdayEnabled() ? 6 : 5)
  );
  const [scheduleData, setScheduleData] = useState<Record<string, string[]>>(
    () => loadScheduleFromStorage()
  );
  const [availableSubjects, setAvailableSubjects] = useState<string[]>(() =>
    loadSubjectsFromStorage()
  );
  const [openLessonIndex, setOpenLessonIndex] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const skipNextScheduleSyncRef = useRef(false);
  const skipNextSaturdaySyncRef = useRef(false);

  const hydrateFromStorage = useCallback(() => {
    const nextSaturday = loadSaturdayEnabled();
    const nextSchedule = loadScheduleFromStorage();
    const nextSubjects = loadSubjectsFromStorage();

    setScheduleData((prev) => {
      const prevJson = JSON.stringify(prev);
      const nextJson = JSON.stringify(nextSchedule);
      if (prevJson === nextJson) return prev;
      skipNextScheduleSyncRef.current = true;
      return nextSchedule;
    });

    setSaturdayEnabled((prev) => {
      if (prev === nextSaturday) return prev;
      skipNextSaturdaySyncRef.current = true;
      return nextSaturday;
    });

    setAvailableSubjects((prev) => {
      const prevJson = JSON.stringify(prev);
      const nextJson = JSON.stringify(nextSubjects);
      return prevJson === nextJson ? prev : nextSubjects;
    });
  }, []);

  useEffect(() => {
    window.addEventListener(SCHEDULE_HYDRATED_EVENT, hydrateFromStorage);
    window.addEventListener(DATA_SYNC_EVENT, hydrateFromStorage);
    window.addEventListener('storage', hydrateFromStorage);
    return () => {
      window.removeEventListener(SCHEDULE_HYDRATED_EVENT, hydrateFromStorage);
      window.removeEventListener(DATA_SYNC_EVENT, hydrateFromStorage);
      window.removeEventListener('storage', hydrateFromStorage);
    };
  }, [hydrateFromStorage]);

  useEffect(() => {
    if (skipNextSaturdaySyncRef.current) {
      skipNextSaturdaySyncRef.current = false;
      return;
    }
    try {
      const currentStored = window.localStorage.getItem(
        SATURDAY_ENABLED_STORAGE_KEY
      );
      const nextStored = String(saturdayEnabled);
      if (currentStored !== nextStored) {
        window.localStorage.setItem(SATURDAY_ENABLED_STORAGE_KEY, nextStored);
        window.dispatchEvent(new Event(DATA_SYNC_EVENT));
      }
    } catch {
      // Игнорируем ошибки хранилища
    }
  }, [saturdayEnabled]);

  useEffect(() => {
    if (skipNextScheduleSyncRef.current) {
      skipNextScheduleSyncRef.current = false;
      return;
    }
    try {
      const nextJson = JSON.stringify(scheduleData);
      const currentJson = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
      if (currentJson !== nextJson) {
        window.localStorage.setItem(SCHEDULE_STORAGE_KEY, nextJson);
        window.dispatchEvent(new Event(DATA_SYNC_EVENT));
      }
    } catch {
      // Игнорируем ошибки хранилища
    }
  }, [scheduleData]);

  const safeDayIndex = currentDayIndex < days.length ? currentDayIndex : 0;
  const currentDay = days[safeDayIndex];
  const currentLessons = scheduleData[currentDay] ?? EMPTY_DAY();

  const daySummary = useMemo(() => {
    const filledIndices = currentLessons
      .map((lesson, idx) => (lesson.trim() ? idx : -1))
      .filter((idx) => idx !== -1);

    const count = filledIndices.length;
    const firstTime =
      count > 0 ? LESSON_TIMES[filledIndices[0]].split('–')[0] : null;
    const lastTime =
      count > 0 ? LESSON_TIMES[filledIndices[count - 1]].split('–')[1] : null;

    return {
      count,
      label: `${count} ${formatLessonsWord(count)}`,
      timeRange: firstTime && lastTime ? `${firstTime}–${lastTime}` : null,
    };
  }, [currentLessons]);

  const dailyCounts = useMemo(
    () =>
      days.map((day) => ({
        day,
        count: (scheduleData[day] ?? []).filter(
          (item) => item.trim().length > 0
        ).length,
      })),
    [days, scheduleData]
  );

  const filteredSubjects = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    if (!query) return availableSubjects;
    return availableSubjects.filter((subject) =>
      subject.toLowerCase().includes(query)
    );
  }, [availableSubjects, searchQuery]);

  const closeSelector = () => {
    setOpenLessonIndex(null);
    setSearchQuery('');
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  };

  const changeDay = (direction: number) => {
    setCurrentDayIndex((index) => {
      const normalized = index < days.length ? index : 0;
      return (normalized + direction + days.length) % days.length;
    });
    closeSelector();
  };

  const toggleSaturday = () => {
    setSaturdayEnabled((prev) => {
      const next = !prev;
      if (!next && currentDayIndex === BASE_DAYS.length) {
        setCurrentDayIndex(0);
      } else if (next) {
        setCurrentDayIndex(BASE_DAYS.length);
      }
      return next;
    });
    closeSelector();
  };

  const selectSubject = (subject: string, lessonIndex: number) => {
    setScheduleData((previous) => ({
      ...previous,
      [currentDay]: (previous[currentDay] ?? EMPTY_DAY()).map(
        (lesson, index) => (index === lessonIndex ? subject : lesson)
      ),
    }));
    closeSelector();
  };

  const clearCurrentDay = () => {
    setScheduleData((previous) => ({
      ...previous,
      [currentDay]: EMPTY_DAY(),
    }));
    closeSelector();
  };

  return (
    <section className="mx-auto w-full max-w-4xl space-y-4 sm:space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3 pl-14 sm:pl-16 md:pl-0">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-800 bg-slate-900 text-slate-300 sm:h-11 sm:w-11">
            <svg
              className="h-5 w-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <circle
                cx="5"
                cy="7"
                r="1.5"
                className="fill-emerald-400 stroke-emerald-400"
              />
              <path d="M10 7h10" />
              <circle
                cx="5"
                cy="12"
                r="1.2"
                className="fill-slate-500 stroke-none"
              />
              <path d="M10 12h10" />
              <circle
                cx="5"
                cy="17"
                r="1.2"
                className="fill-slate-500 stroke-none"
              />
              <path d="M10 17h7" />
            </svg>
          </div>
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-white sm:text-2xl">
              Расписание
            </h1>
            <p className="truncate text-xs text-slate-400 sm:text-sm">
              {currentDay} •{' '}
              <span className="font-medium text-emerald-400">
                {daySummary.label}
              </span>
              {daySummary.timeRange ? ` (${daySummary.timeRange})` : ''}
            </p>
          </div>
        </div>

        {safeDayIndex !== todayIndex && (
          <button
            type="button"
            onClick={() => {
              setCurrentDayIndex(todayIndex);
              closeSelector();
            }}
            className="min-h-[36px] cursor-pointer rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/20"
          >
            Сегодня ({dayCodes[todayIndex]})
          </button>
        )}
      </header>

      {/* Навигация по дням + боковая кнопка добавления субботы */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-2 sm:p-2.5">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            aria-label="Предыдущий день"
            onClick={() => changeDay(-1)}
            className="cursor-pointer rounded-xl p-2.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 text-center">
            <p className="truncate text-base font-bold text-emerald-400 sm:text-lg">
              {currentDay}
            </p>
            <p className="text-xs text-slate-500">{daySummary.label}</p>
          </div>
          <button
            type="button"
            aria-label="Следующий день"
            onClick={() => changeDay(1)}
            className="cursor-pointer rounded-xl p-2.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-2.5 flex items-stretch gap-1 border-t border-slate-800 pt-2.5 sm:gap-1.5">
          <div
            className={`grid min-w-0 flex-1 gap-1 sm:gap-1.5 ${
              saturdayEnabled ? 'grid-cols-6' : 'grid-cols-5'
            }`}
          >
            {days.map((day, index) => {
              const isSelected = safeDayIndex === index;
              const isToday = todayIndex === index;
              const count = dailyCounts[index]?.count ?? 0;

              return (
                <button
                  type="button"
                  key={day}
                  onClick={() => {
                    setCurrentDayIndex(index);
                    closeSelector();
                  }}
                  className={`flex min-w-0 flex-col items-center justify-center rounded-xl px-0.5 py-2 transition-colors cursor-pointer sm:px-1 ${
                    isSelected
                      ? 'border border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
                      : 'border border-transparent text-slate-400 hover:bg-slate-800/80 hover:text-slate-200'
                  }`}
                >
                  <span className="text-[11px] font-semibold sm:text-xs">
                    {dayCodes[index]}
                    {isToday && (
                      <span className="ml-0.5 inline-block h-1.5 w-1.5 rounded-full bg-emerald-400 align-middle sm:ml-1" />
                    )}
                  </span>
                  <span className="mt-0.5 h-3.5 truncate font-mono text-[10px] text-slate-500 sm:text-[11px]">
                    {count > 0 ? `${count} ур.` : ''}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={toggleSaturday}
            title={saturdayEnabled ? 'Убрать субботу' : 'Добавить субботу'}
            className={`flex shrink-0 flex-col items-center justify-center rounded-xl border px-2 text-xs font-medium transition-colors cursor-pointer sm:px-3 ${
              saturdayEnabled
                ? 'border-slate-700 bg-slate-800/70 text-slate-300 hover:border-rose-500/40 hover:text-rose-300'
                : 'border-dashed border-slate-700/90 bg-slate-950/50 text-slate-400 hover:border-emerald-500/45 hover:text-emerald-300'
            }`}
          >
            <span className="font-mono text-[11px] font-semibold sm:text-xs">
              {saturdayEnabled ? '× СБ' : '+ СБ'}
            </span>
            <span className="mt-0.5 text-[10px] text-slate-500">
              {saturdayEnabled ? 'скрыть' : 'день'}
            </span>
          </button>
        </div>
      </div>

      {/* Список уроков */}
      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3 sm:p-5">
        <div className="mb-3 flex items-center justify-between gap-2 px-1 sm:px-2">
          <div className="flex items-center gap-2 sm:gap-2.5">
            <p className="text-sm font-semibold text-slate-300">Уроки</p>
            <span className="rounded-md bg-slate-800/90 px-2 py-0.5 font-mono text-xs text-emerald-400">
              {daySummary.label}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <p className="hidden text-xs text-slate-500 sm:block">
              {daySummary.count} из {LESSON_TIMES.length} заполнено
            </p>
            {daySummary.count > 0 && (
              <button
                type="button"
                onClick={clearCurrentDay}
                className="min-h-[34px] cursor-pointer px-1.5 text-xs text-slate-500 transition-colors hover:text-rose-400"
              >
                Очистить день
              </button>
            )}
          </div>
        </div>

        <div className="space-y-2">
          {currentLessons.map((lesson, index) => {
            const isOpen = openLessonIndex === index;
            const hasLesson = Boolean(lesson.trim());

            return (
              <div
                key={LESSON_TIMES[index]}
                className={`rounded-xl border transition-colors ${
                  hasLesson
                    ? 'border-slate-800 bg-slate-950/85'
                    : 'border-slate-800/70 bg-slate-950/45'
                }`}
              >
                <div className="flex items-center gap-2.5 p-2.5 sm:gap-3 sm:p-4">
                  <div className="w-8 shrink-0 text-center sm:w-9">
                    <p
                      className={`font-mono text-sm font-bold ${
                        hasLesson ? 'text-emerald-400' : 'text-slate-500'
                      }`}
                    >
                      {index + 1}
                    </p>
                    <p className="mt-0.5 text-[10px] text-slate-600">урок</p>
                  </div>
                  <div className="hidden w-24 shrink-0 font-mono text-xs text-slate-500 sm:block">
                    {LESSON_TIMES[index]}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAvailableSubjects(loadSubjectsFromStorage());
                      setOpenLessonIndex(isOpen ? null : index);
                      setSearchQuery('');
                    }}
                    className={`min-h-[42px] min-w-0 flex-1 select-none rounded-lg border px-3 py-2 text-left text-sm transition-colors cursor-pointer ${
                      isOpen
                        ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-300'
                        : hasLesson
                          ? 'border-slate-700/90 text-slate-100 hover:border-slate-600'
                          : 'border-dashed border-slate-800 text-slate-500 hover:border-emerald-500/50 hover:text-slate-300'
                    }`}
                  >
                    <span className="block truncate">
                      {lesson || 'Выбрать предмет'}
                    </span>
                  </button>
                  {hasLesson && !isOpen && (
                    <button
                      type="button"
                      aria-label={`Очистить урок ${index + 1}`}
                      onClick={() => selectSubject('', index)}
                      className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-rose-500/10 hover:text-rose-400"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                {isOpen && (
                  <div className="border-t border-slate-800 p-3 sm:p-4">
                    <div className="relative">
                      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
                      <input
                        autoFocus
                        type="search"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') closeSelector();
                        }}
                        placeholder="Поиск предмета"
                        className="h-11 w-full rounded-lg border border-slate-700 bg-slate-900 pr-3 pl-9 text-sm text-white outline-none placeholder:text-slate-600 focus:border-emerald-500/70"
                      />
                    </div>
                    <div className="hide-scrollbar mt-2 max-h-52 overflow-y-auto">
                      {filteredSubjects.length > 0 ? (
                        filteredSubjects.map((subject) => (
                          <button
                            type="button"
                            key={subject}
                            onClick={() => selectSubject(subject, index)}
                            className="min-h-[40px] w-full cursor-pointer rounded-lg px-3 py-2 text-left text-sm text-slate-300 transition-colors hover:bg-emerald-500/10 hover:text-emerald-300"
                          >
                            {subject}
                          </button>
                        ))
                      ) : (
                        <p className="px-3 py-4 text-center text-sm text-slate-500">
                          Предмет не найден
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => selectSubject('', index)}
                      className="mt-2 min-h-[38px] w-full cursor-pointer rounded-lg border border-slate-800 px-3 py-2 text-left text-xs text-slate-500 transition-colors hover:border-rose-500/30 hover:text-rose-400"
                    >
                      Оставить урок пустым
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
