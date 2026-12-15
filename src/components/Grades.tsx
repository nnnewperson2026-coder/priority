import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  GraduationCap,
  Plus,
  Trash2,
  Search,
  Calendar,
  FileText,
  Filter,
  Archive,
  ArrowLeft,
} from 'lucide-react';

export type WorkType =
  | 'Контрольная работа'
  | 'Самостоятельная работа'
  | 'Ответ у доски'
  | 'Домашнее задание'
  | 'Тест / диктант';

export interface GradeEntry {
  id: string;
  subjectId: string;
  subjectName: string;
  value: number;
  workType: WorkType;
  comment: string;
  date: string;
  createdAt: number;
}

type QuarterNum = 1 | 2 | 3 | 4;

interface ArchiveItem {
  id: string;
  quarter: QuarterNum | null;
  subjectName: string;
  value: number;
  workType: string;
  comment: string;
  date: string;
  sortKey: number;
}

interface SubjectOption {
  id: string;
  name: string;
}

const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const ARCHIVE_STORAGE_KEY = 'priority_quarters_archive_rb_v1';
const DATA_SYNC_EVENT = 'priority:data-updated';

const WORK_TYPES: readonly WorkType[] = [
  'Контрольная работа',
  'Самостоятельная работа',
  'Ответ у доски',
  'Домашнее задание',
  'Тест / диктант',
];

const FALLBACK_SUBJECTS: readonly SubjectOption[] = [
  { id: 'subj-1-белорусский-язык', name: 'Белорусский язык' },
  { id: 'subj-2-белорусская-литература', name: 'Белорусская литература' },
  { id: 'subj-3-русский-язык', name: 'Русский язык' },
  { id: 'subj-4-русская-литература', name: 'Русская литература' },
  { id: 'subj-5-иностранный-язык', name: 'Иностранный язык' },
  { id: 'subj-6-математика', name: 'Математика' },
  { id: 'subj-7-информатика', name: 'Информатика' },
  { id: 'subj-8-история-беларуси', name: 'История Беларуси' },
  { id: 'subj-9-всемирная-история', name: 'Всемирная история' },
  { id: 'subj-10-обществоведение', name: 'Обществоведение' },
  { id: 'subj-11-география', name: 'География' },
  { id: 'subj-12-биология', name: 'Биология' },
  { id: 'subj-13-физика', name: 'Физика' },
  { id: 'subj-14-астрономия', name: 'Астрономия' },
  { id: 'subj-15-химия', name: 'Химия' },
  {
    id: 'subj-16-физическая-культура-и-здоровье',
    name: 'Физическая культура и здоровье',
  },
];

function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function clampGrade1to10(num: number): number | null {
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < 1 || rounded > 10) return null;
  return rounded;
}

function roundRbGrade(avg: number): number {
  const floor = Math.floor(avg);
  const frac = avg - floor;
  const rounded = frac >= 0.5 - 1e-9 ? floor + 1 : floor;
  return Math.min(10, Math.max(1, rounded));
}

function buildDemoGradesForSubjects(
  subjectsList: readonly SubjectOption[]
): GradeEntry[] {
  const targetQuarterGrades: readonly number[] = [
    9, 9, 9, 9, 9, 9, 9, 9, 9, 10, 10, 10, 10, 10, 10, 10,
  ];

  const samplesFor9: readonly (readonly number[])[] = [
    [9, 9],
    [9, 9, 8],
    [10, 9, 8, 9],
    [9, 9, 9, 9],
  ];
  const samplesFor10: readonly (readonly number[])[] = [
    [10, 10],
    [10, 9, 10],
    [10, 10, 9, 10],
    [10, 10, 10, 9],
  ];

  const sampleWorkTypes: readonly WorkType[] = [
    'Контрольная работа',
    'Самостоятельная работа',
    'Ответ у доски',
    'Домашнее задание',
  ];

  const baseNow = Date.now();
  const today = getTodayIsoDate();
  const generated: GradeEntry[] = [];
  let seq = 0;

  subjectsList.forEach((subj, idx) => {
    const desiredQ =
      targetQuarterGrades[idx % targetQuarterGrades.length] ?? 9;
    const pool = desiredQ === 10 ? samplesFor10 : samplesFor9;
    let chosen = pool[idx % pool.length];

    const avg = chosen.reduce((acc, v) => acc + v, 0) / chosen.length;
    if (roundRbGrade(avg) !== desiredQ) {
      chosen = desiredQ === 10 ? [10, 10] : [9, 9];
    }

    chosen.forEach((val, gIdx) => {
      seq += 1;
      generated.push({
        id: `demo-${baseNow}-${seq}-${Math.random().toString(36).slice(2, 6)}`,
        subjectId: subj.id,
        subjectName: subj.name,
        value: val,
        workType: sampleWorkTypes[(idx + gIdx) % sampleWorkTypes.length],
        comment: `Демо-работа ${gIdx + 1}`,
        date: today,
        createdAt: baseNow - seq * 1000,
      });
    });
  });

  return generated.sort((a, b) => b.createdAt - a.createdAt);
}

function parseGrade1to10(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return clampGrade1to10(parsed);
}

function isWorkType(val: unknown): val is WorkType {
  return (
    typeof val === 'string' &&
    (WORK_TYPES as readonly string[]).includes(val)
  );
}

function loadSubjectsFromStorage(): SubjectOption[] {
  try {
    const raw = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (!raw) return [...FALLBACK_SUBJECTS];
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null)
      return [...FALLBACK_SUBJECTS];

    const record = parsed as { subjects?: unknown };
    if (!Array.isArray(record.subjects) || record.subjects.length === 0) {
      return [...FALLBACK_SUBJECTS];
    }

    const mapped: SubjectOption[] = [];
    record.subjects.forEach((item, index) => {
      if (typeof item === 'object' && item !== null) {
        const obj = item as { id?: unknown; name?: unknown };
        if (typeof obj.name === 'string' && obj.name.trim().length > 0) {
          const cleanName = obj.name.trim();
          const cleanId =
            typeof obj.id === 'string' && obj.id.trim().length > 0
              ? obj.id.trim()
              : `subj-${index + 1}-${cleanName}`;
          mapped.push({ id: cleanId, name: cleanName });
        }
      }
    });

    return mapped.length > 0 ? mapped : [...FALLBACK_SUBJECTS];
  } catch {
    return [...FALLBACK_SUBJECTS];
  }
}

function loadGradesFromStorage(
  subjectsList: readonly SubjectOption[]
): GradeEntry[] {
  try {
    const raw = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const byId = new Map(subjectsList.map((s) => [s.id, s.name]));
    const byName = new Map(
      subjectsList.map((s) => [s.name.toLowerCase(), s.id])
    );

    const result: GradeEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const obj = item as Record<string, unknown>;

      const val =
        typeof obj.value === 'number' ? clampGrade1to10(obj.value) : null;
      if (val === null) continue;

      const rawName =
        typeof obj.subjectName === 'string' && obj.subjectName.trim().length > 0
          ? obj.subjectName.trim()
          : undefined;
      const rawId =
        typeof obj.subjectId === 'string' && obj.subjectId.trim().length > 0
          ? obj.subjectId.trim()
          : undefined;

      let resolvedId = rawId ?? '';
      let resolvedName = rawName ?? '';

      if (resolvedId && byId.has(resolvedId)) {
        resolvedName = byId.get(resolvedId) ?? resolvedName;
      } else if (resolvedName && byName.has(resolvedName.toLowerCase())) {
        resolvedId = byName.get(resolvedName.toLowerCase()) ?? resolvedId;
      }

      if (!resolvedId && subjectsList.length > 0) {
        resolvedId = subjectsList[0].id;
      }
      if (!resolvedName) {
        resolvedName =
          byId.get(resolvedId) ?? subjectsList[0]?.name ?? 'Предмет';
      }

      const workType: WorkType = isWorkType(obj.workType)
        ? obj.workType
        : 'Контрольная работа';
      const comment = typeof obj.comment === 'string' ? obj.comment.trim() : '';
      const date =
        typeof obj.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.date)
          ? obj.date
          : getTodayIsoDate();
      const createdAt =
        typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
          ? obj.createdAt
          : Date.now();
      const id =
        typeof obj.id === 'string' && obj.id.trim().length > 0
          ? obj.id.trim()
          : `grade-${createdAt}-${Math.random().toString(36).slice(2, 7)}`;

      result.push({
        id,
        subjectId: resolvedId,
        subjectName: resolvedName,
        value: val,
        workType,
        comment,
        date,
        createdAt,
      });
    }

    return result.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

function loadArchiveGroupedByQuarter(
  subjectsList: readonly SubjectOption[],
  currentGrades: readonly GradeEntry[]
): Record<QuarterNum, ArchiveItem[]> & { other: ArchiveItem[] } {
  const byId = new Map(subjectsList.map((s) => [s.id, s.name]));
  const all: ArchiveItem[] = [];

  try {
    const raw = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach((entry, idx) => {
          if (typeof entry !== 'object' || entry === null) return;
          const obj = entry as Record<string, unknown>;
          const val =
            typeof obj.value === 'number' ? clampGrade1to10(obj.value) : null;
          if (val === null) return;

          const q: QuarterNum | null =
            obj.quarter === 1 ||
            obj.quarter === 2 ||
            obj.quarter === 3 ||
            obj.quarter === 4
              ? obj.quarter
              : null;

          const subjId =
            typeof obj.subjectId === 'string' ? obj.subjectId.trim() : '';
          const subjName =
            typeof obj.subjectName === 'string' &&
            obj.subjectName.trim().length > 0
              ? obj.subjectName.trim()
              : (byId.get(subjId) ?? 'Предмет');

          const archivedAt =
            typeof obj.archivedAt === 'number' && Number.isFinite(obj.archivedAt)
              ? obj.archivedAt
              : 0;
          const createdAt =
            typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
              ? obj.createdAt
              : 0;

          all.push({
            id:
              typeof obj.id === 'string' && obj.id.trim().length > 0
                ? obj.id.trim()
                : `arch-${idx}`,
            quarter: q,
            subjectName: subjName,
            value: val,
            workType:
              typeof obj.workType === 'string' && obj.workType.trim().length > 0
                ? obj.workType.trim()
                : 'Текущая работа',
            comment: typeof obj.comment === 'string' ? obj.comment.trim() : '',
            date:
              typeof obj.date === 'string' && obj.date.trim()
                ? obj.date.trim()
                : '—',
            sortKey: archivedAt || createdAt,
          });
        });
      }
    }
  } catch {
    // Игнорируем ошибки чтения архива
  }

  if (all.length === 0 && currentGrades.length > 0) {
    currentGrades.forEach((g) => {
      all.push({
        id: g.id,
        quarter: null,
        subjectName: g.subjectName,
        value: g.value,
        workType: g.workType,
        comment: g.comment,
        date: g.date,
        sortKey: g.createdAt,
      });
    });
  }

  const byQuarter: Record<QuarterNum, ArchiveItem[]> & {
    other: ArchiveItem[];
  } = {
    1: [],
    2: [],
    3: [],
    4: [],
    other: [],
  };

  for (const item of all) {
    if (item.quarter !== null) {
      byQuarter[item.quarter].push(item);
    } else {
      byQuarter.other.push(item);
    }
  }

  ([1, 2, 3, 4] as const).forEach((q) => {
    byQuarter[q].sort(
      (a, b) =>
        a.subjectName.localeCompare(b.subjectName, 'ru') ||
        b.sortKey - a.sortKey
    );
  });
  byQuarter.other.sort(
    (a, b) =>
      a.subjectName.localeCompare(b.subjectName, 'ru') || b.sortKey - a.sortKey
  );

  return byQuarter;
}

function getGradeBadgeClasses(value: number): string {
  if (value >= 9) {
    return 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300';
  }
  if (value >= 7) {
    return 'border-teal-400/35 bg-teal-500/15 text-teal-300';
  }
  if (value >= 4) {
    return 'border-amber-400/35 bg-amber-500/15 text-amber-300';
  }
  return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
}

function getWorkTypeBadgeClasses(workType: string): string {
  switch (workType) {
    case 'Контрольная работа':
      return 'border-emerald-500/30 bg-emerald-950/50 text-emerald-200';
    case 'Самостоятельная работа':
      return 'border-slate-700 bg-slate-800/80 text-slate-200';
    case 'Ответ у доски':
      return 'border-teal-500/30 bg-teal-950/40 text-teal-200';
    case 'Домашнее задание':
      return 'border-slate-700/80 bg-slate-900 text-slate-300';
    case 'Тест / диктант':
      return 'border-slate-700 bg-slate-800/70 text-slate-200';
    default:
      return 'border-slate-700 bg-slate-800/70 text-slate-200';
  }
}

function persistGradesAndNotify(nextGrades: GradeEntry[]): void {
  try {
    window.localStorage.setItem(GRADES_STORAGE_KEY, JSON.stringify(nextGrades));
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  } catch {
    // Игнорируем ошибки хранилища
  }
}

export default function Grades() {
  const subjects = useMemo<SubjectOption[]>(() => loadSubjectsFromStorage(), []);

  const [grades, setGrades] = useState<GradeEntry[]>(() =>
    loadGradesFromStorage(subjects)
  );
  const [isArchivePage, setIsArchivePage] = useState<boolean>(false);
  const [archiveRevision, setArchiveRevision] = useState<number>(0);

  const [selectedSubjectId, setSelectedSubjectId] = useState<string>(
    () => subjects[0]?.id ?? ''
  );
  const [gradeInput, setGradeInput] = useState<string>('8');
  const [workType, setWorkType] = useState<WorkType>('Контрольная работа');
  const [comment, setComment] = useState<string>('');
  const [date, setDate] = useState<string>(() => getTodayIsoDate());
  const [formError, setFormError] = useState<string | null>(null);

  const [filterSubjectId, setFilterSubjectId] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const syncGradesFromStorage = useCallback(() => {
    const freshSubjects = loadSubjectsFromStorage();
    setGrades(loadGradesFromStorage(freshSubjects));
    setArchiveRevision((r) => r + 1);
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (
        e.key === GRADES_STORAGE_KEY ||
        e.key === ARCHIVE_STORAGE_KEY ||
        e.key === null
      ) {
        syncGradesFromStorage();
      }
    };
    const onCustomSync = () => {
      syncGradesFromStorage();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener(DATA_SYNC_EVENT, onCustomSync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(DATA_SYNC_EVENT, onCustomSync);
    };
  }, [syncGradesFromStorage]);

  const effectiveSubjectId = subjects.some((s) => s.id === selectedSubjectId)
    ? selectedSubjectId
    : (subjects[0]?.id ?? '');

  const handleGradeInputChange = (raw: string) => {
    setGradeInput(raw);
    if (formError) setFormError(null);
  };

  const handleQuickGradePick = (value: number) => {
    setGradeInput(String(value));
    if (formError) setFormError(null);
  };

  const handleAddGrade = (e: React.FormEvent) => {
    e.preventDefault();

    const parsedValue = parseGrade1to10(gradeInput);
    if (parsedValue === null) {
      setFormError('Введите целую оценку от 1 до 10.');
      return;
    }

    const activeSubject =
      subjects.find((s) => s.id === effectiveSubjectId) ?? subjects[0];
    if (!activeSubject) {
      setFormError('Не найден предмет для выставления оценки.');
      return;
    }

    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? date
      : getTodayIsoDate();
    const now = Date.now();

    const newEntry: GradeEntry = {
      id: `grade-${now}-${Math.random().toString(36).slice(2, 7)}`,
      subjectId: activeSubject.id,
      subjectName: activeSubject.name,
      value: parsedValue,
      workType,
      comment: comment.trim(),
      date: validDate,
      createdAt: now,
    };

    setGrades((prev) => {
      const next = [newEntry, ...prev];
      persistGradesAndNotify(next);
      return next;
    });
    setComment('');
    setFormError(null);
  };

  const handleDeleteGrade = (id: string) => {
    setGrades((prev) => {
      const next = prev.filter((item) => item.id !== id);
      persistGradesAndNotify(next);
      return next;
    });
  };

  const handleLoadDemoGrades = () => {
    const demoList = buildDemoGradesForSubjects(subjects);
    setGrades(demoList);
    persistGradesAndNotify(demoList);
    setFilterSubjectId('ALL');
    setSearchQuery('');
    setFormError(null);
  };

  const filteredGrades = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return grades
      .filter((item) => {
        if (filterSubjectId !== 'ALL' && item.subjectId !== filterSubjectId) {
          return false;
        }
        if (!query) return true;
        return (
          item.subjectName.toLowerCase().includes(query) ||
          item.workType.toLowerCase().includes(query) ||
          item.comment.toLowerCase().includes(query)
        );
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }, [grades, filterSubjectId, searchQuery]);

  const journalStats = useMemo(() => {
    if (grades.length === 0) {
      return { count: 0, average: null };
    }

    const bySubject = new Map<string, number[]>();
    for (const item of grades) {
      const key = item.subjectId || item.subjectName;
      const list = bySubject.get(key) ?? [];
      list.push(item.value);
      bySubject.set(key, list);
    }

    const quarterGrades: number[] = [];
    bySubject.forEach((values) => {
      if (values.length > 0) {
        const avg = values.reduce((acc, v) => acc + v, 0) / values.length;
        quarterGrades.push(roundRbGrade(avg));
      }
    });

    if (quarterGrades.length === 0) {
      return { count: grades.length, average: null };
    }

    const quartersSum = quarterGrades.reduce((acc, q) => acc + q, 0);
    return {
      count: grades.length,
      average: Number((quartersSum / quarterGrades.length).toFixed(2)),
    };
  }, [grades]);

  const archiveByQuarter = useMemo(() => {
    void archiveRevision;
    void isArchivePage;
    return loadArchiveGroupedByQuarter(subjects, grades);
  }, [subjects, grades, archiveRevision, isArchivePage]);

  if (isArchivePage) {
    const quartersList: readonly QuarterNum[] = [1, 2, 3, 4];
    const totalArchived =
      archiveByQuarter[1].length +
      archiveByQuarter[2].length +
      archiveByQuarter[3].length +
      archiveByQuarter[4].length +
      archiveByQuarter.other.length;

    return (
      <div className="space-y-5 sm:space-y-6">
        <div className="flex flex-col justify-between gap-3.5 pl-14 sm:gap-4 sm:pl-16 md:flex-row md:items-end md:pl-0">
          <div className="min-w-0">
            <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-[11px] text-slate-300 sm:text-xs">
              <Archive className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="truncate">
                Архив по четвертям • 10-балльная шкала
              </span>
            </div>
            <h1 className="mt-2 text-2xl font-bold text-white sm:text-3xl">
              Архив оценок
            </h1>
            <p className="mt-1 text-xs text-slate-400 sm:text-sm">
              Оценки по четвертям и предметам из закрытых периодов
            </p>
          </div>

          <button
            type="button"
            onClick={() => setIsArchivePage(false)}
            className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-2 self-stretch rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:text-white sm:self-start md:self-auto"
          >
            <ArrowLeft className="h-3.5 w-3.5 text-emerald-400" />
            <span>Назад к оценкам</span>
          </button>
        </div>

        {totalArchived === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-12 text-center sm:px-6">
            <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-emerald-400">
              <Archive className="h-5 w-5" />
            </div>
            <h3 className="mt-3 text-base font-semibold text-white">
              В архиве пока нет оценок
            </h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
              Когда закроете четверть во вкладке «Предметы», оценки появятся
              здесь по четвертям.
            </p>
          </div>
        ) : (
          <div className="space-y-4 sm:space-y-6">
            {quartersList.map((qNum) => {
              const list = archiveByQuarter[qNum];
              return (
                <section
                  key={qNum}
                  className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5"
                >
                  <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                    <h2 className="text-base font-semibold text-white">
                      {qNum} четверть
                    </h2>
                    <span className="text-xs text-slate-400">
                      Оценок: {list.length}
                    </span>
                  </div>

                  {list.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      За {qNum}-ю четверть оценок в архиве нет.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {list.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3 sm:flex-row sm:items-center sm:p-3.5"
                        >
                          <div className="flex min-w-0 items-center gap-3">
                            <div
                              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-base font-bold ${getGradeBadgeClasses(
                                entry.value
                              )}`}
                            >
                              {entry.value}
                            </div>

                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-sm font-semibold text-white">
                                  {entry.subjectName}
                                </span>
                                <span
                                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getWorkTypeBadgeClasses(
                                    entry.workType
                                  )}`}
                                >
                                  {entry.workType}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
                                <span className="inline-flex items-center gap-1">
                                  <Calendar className="h-3 w-3 text-slate-500" />
                                  {entry.date}
                                </span>
                                {entry.comment && (
                                  <span className="break-words text-slate-300">
                                    • {entry.comment}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              );
            })}

            {archiveByQuarter.other.length > 0 && (
              <section className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
                <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
                  <h2 className="text-base font-semibold text-white">
                    Без указания четверти
                  </h2>
                  <span className="text-xs text-slate-400">
                    Оценок: {archiveByQuarter.other.length}
                  </span>
                </div>
                <div className="space-y-2">
                  {archiveByQuarter.other.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex flex-col justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3 sm:flex-row sm:items-center sm:p-3.5"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div
                          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-base font-bold ${getGradeBadgeClasses(
                            entry.value
                          )}`}
                        >
                          {entry.value}
                        </div>
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="truncate text-sm font-semibold text-white">
                              {entry.subjectName}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getWorkTypeBadgeClasses(
                                entry.workType
                              )}`}
                            >
                              {entry.workType}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="h-3 w-3 text-slate-500" />
                              {entry.date}
                            </span>
                            {entry.comment && (
                              <span className="break-words text-slate-300">
                                • {entry.comment}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col justify-between gap-3.5 pl-14 sm:gap-4 sm:pl-16 md:flex-row md:items-end md:pl-0">
        <div className="min-w-0">
          <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-[11px] text-slate-300 sm:text-xs">
            <GraduationCap className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">
              Текущие отметки • 10-балльная шкала
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-bold text-white sm:text-3xl">
            Оценки
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Фиксируйте отметки за контрольные, самостоятельные и ответы на
            уроках
          </p>
        </div>

        <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-4 sm:px-4 sm:py-3">
          <div className="flex items-center justify-between gap-4 sm:justify-start">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Записей в журнале
              </div>
              <div className="mt-0.5 text-lg font-semibold text-white">
                {journalStats.count}
              </div>
            </div>
            <div className="h-8 w-px bg-slate-800" />
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400">
                Средний по четвертям
              </div>
              <div className="mt-0.5 text-lg font-semibold text-emerald-300">
                {journalStats.average !== null
                  ? journalStats.average.toFixed(2)
                  : '—'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleLoadDemoGrades}
            className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2 text-xs font-medium text-emerald-200 transition hover:border-emerald-400/60 hover:bg-emerald-950/50 sm:w-auto"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Загрузить демо данные</span>
          </button>
        </div>
      </div>

      <form
        onSubmit={handleAddGrade}
        className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5"
      >
        <div className="flex items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200 sm:text-sm">
            Новая оценка
          </h2>
          <span className="text-xs text-slate-400">Шкала от 1 до 10</span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-12">
          <div className="sm:col-span-2 lg:col-span-4">
            <label
              htmlFor="grade-subject"
              className="block text-xs font-medium text-slate-400"
            >
              Предмет
            </label>
            <select
              id="grade-subject"
              value={effectiveSubjectId}
              onChange={(e) => setSelectedSubjectId(e.target.value)}
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white outline-none transition focus:border-emerald-500"
            >
              {subjects.map((subj) => (
                <option key={subj.id} value={subj.id}>
                  {subj.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="grade-value"
              className="block text-xs font-medium text-slate-400"
            >
              Оценка (1–10)
            </label>
            <input
              id="grade-value"
              type="number"
              min={1}
              max={10}
              step={1}
              value={gradeInput}
              onChange={(e) => handleGradeInputChange(e.target.value)}
              placeholder="1–10"
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm font-semibold text-white outline-none transition focus:border-emerald-500"
            />
          </div>

          <div className="lg:col-span-3">
            <label
              htmlFor="grade-work-type"
              className="block text-xs font-medium text-slate-400"
            >
              Тип работы
            </label>
            <select
              id="grade-work-type"
              value={workType}
              onChange={(e) => {
                if (isWorkType(e.target.value)) {
                  setWorkType(e.target.value);
                }
              }}
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white outline-none transition focus:border-emerald-500"
            >
              {WORK_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 lg:col-span-2">
            <label
              htmlFor="grade-date"
              className="block text-xs font-medium text-slate-400"
            >
              Дата
            </label>
            <input
              id="grade-date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-emerald-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 pt-1 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-5">
            <span className="block text-xs font-medium text-slate-400">
              Быстрый выбор балла
            </span>
            <div className="mt-1.5 grid grid-cols-5 gap-1.5 sm:flex sm:flex-wrap">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((num) => {
                const isSelected = gradeInput.trim() === String(num);
                return (
                  <button
                    key={num}
                    type="button"
                    onClick={() => handleQuickGradePick(num)}
                    className={`h-9 cursor-pointer rounded-lg border text-xs font-semibold transition sm:h-8 sm:w-8 ${
                      isSelected
                        ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                        : 'border-slate-800 bg-slate-950 text-slate-300 hover:border-slate-700 hover:text-white'
                    }`}
                  >
                    {num}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-5">
            <label
              htmlFor="grade-comment"
              className="block text-xs font-medium text-slate-400"
            >
              Комментарий или тема (необязательно)
            </label>
            <input
              id="grade-comment"
              type="text"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder="Например: §14 Закон Ома, вариант 2"
              className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-500"
            />
          </div>

          <div className="lg:col-span-2">
            <button
              type="submit"
              className="inline-flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white transition hover:bg-emerald-500"
            >
              <Plus className="h-4 w-4" />
              <span>Добавить</span>
            </button>
          </div>
        </div>

        {formError && (
          <p className="text-xs font-medium text-rose-400" role="alert">
            {formError}
          </p>
        )}
      </form>

      <div className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
        <div className="flex h-11 flex-1 items-center gap-2.5 rounded-xl border border-slate-800 bg-slate-950 px-3.5">
          <Search className="h-4 w-4 shrink-0 text-slate-500" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Поиск по предмету, типу работы или заметке..."
            aria-label="Поиск по оценкам"
            className="w-full bg-transparent text-sm text-white placeholder-slate-500 outline-none"
          />
        </div>

        <div className="flex items-center gap-2 sm:w-64">
          <Filter className="h-4 w-4 shrink-0 text-slate-400" />
          <select
            value={filterSubjectId}
            onChange={(e) => setFilterSubjectId(e.target.value)}
            aria-label="Фильтр по предмету"
            className="h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3 text-sm text-white outline-none transition focus:border-emerald-500"
          >
            <option value="ALL">Все предметы</option>
            {subjects.map((subj) => (
              <option key={subj.id} value={subj.id}>
                {subj.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filteredGrades.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 px-4 py-12 text-center sm:px-6">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-slate-800 bg-slate-900 text-emerald-400">
            <FileText className="h-5 w-5" />
          </div>
          <h3 className="mt-3 text-base font-semibold text-white">
            {grades.length === 0 ? 'Оценок пока нет' : 'Ничего не найдено'}
          </h3>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-400">
            {grades.length === 0
              ? 'Добавьте первую отметку через форму выше — она сохранится в браузере и появится в истории.'
              : 'Попробуйте сбросить фильтр по предмету или изменить поисковый запрос.'}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredGrades.map((entry) => (
            <div
              key={entry.id}
              className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 transition-colors hover:border-slate-700/80 sm:flex-row sm:items-center sm:p-4"
            >
              <div className="flex min-w-0 items-start gap-3 sm:items-center sm:gap-3.5">
                <div
                  className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-lg font-bold ${getGradeBadgeClasses(
                    entry.value
                  )}`}
                >
                  {entry.value}
                </div>

                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-semibold text-white sm:text-base">
                      {entry.subjectName}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${getWorkTypeBadgeClasses(
                        entry.workType
                      )}`}
                    >
                      {entry.workType}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5 text-slate-500" />
                      {entry.date}
                    </span>
                    {entry.comment && (
                      <span className="break-words text-slate-300">
                        • {entry.comment}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex justify-end sm:justify-normal">
                <button
                  type="button"
                  onClick={() => handleDeleteGrade(entry.id)}
                  aria-label={`Удалить оценку ${entry.value} по предмету ${entry.subjectName}`}
                  title="Удалить оценку"
                  className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-xl border border-transparent px-3 py-1.5 text-xs font-medium text-slate-400 transition-colors hover:border-rose-500/30 hover:bg-rose-950/30 hover:text-rose-300"
                >
                  <Trash2 className="h-4 w-4" />
                  <span className="sm:hidden">Удалить</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="flex justify-center pt-1 sm:pt-2">
        <button
          type="button"
          onClick={() => setIsArchivePage(true)}
          className="inline-flex min-h-[42px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-5 py-2.5 text-sm font-medium text-slate-200 transition hover:border-emerald-500/40 hover:text-white sm:w-auto"
        >
          <Archive className="h-4 w-4 text-emerald-400" />
          <span>Архив</span>
        </button>
      </div>
    </div>
  );
}