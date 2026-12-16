import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  Plus,
  Trash2,
  RotateCcw,
  Flag,
  Lock,
  Calculator,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  ArchivedGradeEntry,
  QuarterGrade,
  QuarterNumber,
  SubjectItem,
} from '../types';

interface RawGradeItem {
  id?: unknown;
  subjectId?: unknown;
  subjectName?: unknown;
  value?: unknown;
  workType?: unknown;
  comment?: unknown;
  date?: unknown;
  createdAt?: unknown;
}

interface SubjectsStorageData {
  desiredAverage: number;
  completedQuarters: QuarterNumber[];
  yearCalculated: boolean;
  subjects: SubjectItem[];
}

const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const ARCHIVE_STORAGE_KEY = 'priority_quarters_archive_rb_v1';
const CACHED_ACTIVE_USER_KEY = 'priority_active_user_v1';
const USER_STATE_TABLE = 'user_state';
const DATA_SYNC_EVENT = 'priority:data-updated';

const ALL_QUARTERS: readonly QuarterNumber[] = [1, 2, 3, 4];

const QUARTER_KEYS: Record<QuarterNumber, 'q1' | 'q2' | 'q3' | 'q4'> = {
  1: 'q1',
  2: 'q2',
  3: 'q3',
  4: 'q4',
};

const DEFAULT_SUBJECTS_NAMES: readonly string[] = [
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

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function clampGrade1to10(value: number): number {
  const rounded = Math.round(value);
  if (rounded < 1) return 1;
  if (rounded > 10) return 10;
  return rounded;
}

function parseGrade1to10OrNull(raw: string): number | null {
  const trimmed = raw.trim().replace(',', '.');
  if (trimmed === '') return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return null;
  return clampGrade1to10(num);
}

function roundRb(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  return fraction >= 0.5 - 1e-9
    ? clampGrade1to10(floor + 1)
    : clampGrade1to10(floor);
}

function calcAverageRounded(values: readonly number[]): {
  exact: number | null;
  rounded: number | null;
} {
  const valid = values.filter(
    (v) => typeof v === 'number' && Number.isFinite(v)
  );
  if (valid.length === 0) return { exact: null, rounded: null };
  const avg = valid.reduce((acc, cur) => acc + cur, 0) / valid.length;
  return {
    exact: Number(avg.toFixed(2)),
    rounded: roundRb(avg),
  };
}

function calcFinalYearFromFourQuarters(item: SubjectItem): number | null {
  if (
    item.q1 === null ||
    item.q2 === null ||
    item.q3 === null ||
    item.q4 === null
  ) {
    return null;
  }
  return calcAverageRounded([item.q1, item.q2, item.q3, item.q4]).rounded;
}

function normalizeCompletedQuarters(raw: unknown): QuarterNumber[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<QuarterNumber>();
  for (const item of raw) {
    if (item === 1 || item === 2 || item === 3 || item === 4) {
      set.add(item);
    }
  }
  return ALL_QUARTERS.filter((q) => set.has(q));
}

function getNextActiveQuarter(
  completed: readonly QuarterNumber[]
): QuarterNumber | null {
  for (const q of ALL_QUARTERS) {
    if (!completed.includes(q)) {
      return q;
    }
  }
  return null;
}

function createDefaultSubjects(): SubjectItem[] {
  return DEFAULT_SUBJECTS_NAMES.map((name, idx) => ({
    id: `subj-${idx + 1}-${name.toLowerCase().replace(/[^a-zа-яё0-9]/gi, '-')}`,
    name,
    q1: null,
    q2: null,
    q3: null,
    q4: null,
    yearGrade: null,
    targetGrade: 8,
  }));
}

function loadSubjectsFromStorage(): SubjectsStorageData {
  const fallback: SubjectsStorageData = {
    desiredAverage: 8.0,
    completedQuarters: [],
    yearCalculated: false,
    subjects: createDefaultSubjects(),
  };

  try {
    const raw = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return fallback;

    const obj = parsed as Record<string, unknown>;
    const rawDesired =
      typeof obj.desiredAverage === 'number' && Number.isFinite(obj.desiredAverage)
        ? Math.min(10, Math.max(1, Number(obj.desiredAverage.toFixed(1))))
        : 8.0;

    const completedQuarters = normalizeCompletedQuarters(obj.completedQuarters);
    const allFourDone = completedQuarters.length === 4;
    const yearCalculated = Boolean(obj.yearCalculated) && allFourDone;

    if (!Array.isArray(obj.subjects) || obj.subjects.length === 0) {
      return {
        desiredAverage: rawDesired,
        completedQuarters,
        yearCalculated: false,
        subjects: createDefaultSubjects(),
      };
    }

    const sanitized: SubjectItem[] = [];
    obj.subjects.forEach((entry, idx) => {
      if (typeof entry !== 'object' || entry === null) return;
      const item = entry as Record<string, unknown>;
      const name =
        typeof item.name === 'string' && item.name.trim().length > 0
          ? item.name.trim()
          : `Предмет ${idx + 1}`;
      const q1 =
        typeof item.q1 === 'number' && Number.isFinite(item.q1)
          ? clampGrade1to10(item.q1)
          : null;
      const q2 =
        typeof item.q2 === 'number' && Number.isFinite(item.q2)
          ? clampGrade1to10(item.q2)
          : null;
      const q3 =
        typeof item.q3 === 'number' && Number.isFinite(item.q3)
          ? clampGrade1to10(item.q3)
          : null;
      const q4 =
        typeof item.q4 === 'number' && Number.isFinite(item.q4)
          ? clampGrade1to10(item.q4)
          : null;
      const targetGrade =
        item.targetGrade === null
          ? null
          : typeof item.targetGrade === 'number' &&
              Number.isFinite(item.targetGrade)
            ? clampGrade1to10(item.targetGrade)
            : 8;

      const yearGrade =
        yearCalculated &&
        typeof item.yearGrade === 'number' &&
        Number.isFinite(item.yearGrade)
          ? clampGrade1to10(item.yearGrade)
          : null;

      sanitized.push({
        id:
          typeof item.id === 'string' && item.id.trim().length > 0
            ? item.id.trim()
            : `subj-${idx + 1}-${normalizeKey(name).replace(/[^a-zа-яё0-9]/gi, '-')}`,
        name,
        q1,
        q2,
        q3,
        q4,
        yearGrade,
        targetGrade,
      });
    });

    return {
      desiredAverage: rawDesired,
      completedQuarters,
      yearCalculated,
      subjects: sanitized.length > 0 ? sanitized : createDefaultSubjects(),
    };
  } catch {
    return fallback;
  }
}

function loadRawCurrentGradesFromStorage(): RawGradeItem[] {
  try {
    const raw = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is RawGradeItem => typeof item === 'object' && item !== null
    );
  } catch {
    return [];
  }
}

interface LiveStorageSummary {
  currentGradesCount: number;
  archivedGradesCount: number;
  calculatedAverage: number | null;
  targetAverage: number | null;
  desiredAverage: number;
  filledYearCount: number;
  hasCalculatedYearGrades: boolean;
}

function readLiveSummaryFromStorage(): LiveStorageSummary {
  let currentGradesCount = 0;
  let archivedGradesCount = 0;
  const currentBySubject = new Map<string, number[]>();

  try {
    const rawGrades = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (rawGrades) {
      const parsed: unknown = JSON.parse(rawGrades);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (typeof item !== 'object' || item === null) continue;
          const obj = item as {
            value?: unknown;
            subjectId?: unknown;
            subjectName?: unknown;
          };
          if (typeof obj.value === 'number' && Number.isFinite(obj.value)) {
            currentGradesCount += 1;
            const key =
              typeof obj.subjectId === 'string' && obj.subjectId.trim()
                ? obj.subjectId.trim()
                : typeof obj.subjectName === 'string' && obj.subjectName.trim()
                  ? obj.subjectName.trim()
                  : `unknown-${currentGradesCount}`;
            const list = currentBySubject.get(key) ?? [];
            list.push(obj.value);
            currentBySubject.set(key, list);
          }
        }
      }
    }
  } catch {
    currentGradesCount = 0;
  }

  try {
    const rawArchive = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
    if (rawArchive) {
      const parsed: unknown = JSON.parse(rawArchive);
      if (Array.isArray(parsed)) {
        archivedGradesCount = parsed.filter(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            typeof (item as { value?: unknown }).value === 'number' &&
            Number.isFinite((item as { value: number }).value)
        ).length;
      }
    }
  } catch {
    archivedGradesCount = 0;
  }

  const subjectsData = loadSubjectsFromStorage();
  const yearVals = subjectsData.yearCalculated
    ? subjectsData.subjects
        .map((s) => s.yearGrade)
        .filter((g): g is number => typeof g === 'number' && Number.isFinite(g))
    : [];

  const targetVals = subjectsData.subjects
    .map((s) => s.targetGrade)
    .filter((g): g is number => typeof g === 'number' && Number.isFinite(g));

  const liveQuarterGrades: number[] = [];
  currentBySubject.forEach((vals) => {
    if (vals.length > 0) {
      const avg = vals.reduce((acc, v) => acc + v, 0) / vals.length;
      liveQuarterGrades.push(roundRb(avg));
    }
  });

  const hasCalculatedYearGrades = yearVals.length > 0;
  const currentQuarterAvg =
    liveQuarterGrades.length > 0
      ? Number(
          (
            liveQuarterGrades.reduce((acc, v) => acc + v, 0) /
            liveQuarterGrades.length
          ).toFixed(2)
        )
      : null;

  const targetAverage =
    targetVals.length > 0
      ? Number(
          (targetVals.reduce((acc, v) => acc + v, 0) / targetVals.length).toFixed(
            2
          )
        )
      : null;

  const calculatedAverage = hasCalculatedYearGrades
    ? Number(
        (yearVals.reduce((acc, v) => acc + v, 0) / yearVals.length).toFixed(2)
      )
    : (currentQuarterAvg ?? null);

  return {
    currentGradesCount,
    archivedGradesCount,
    calculatedAverage,
    targetAverage,
    desiredAverage: subjectsData.desiredAverage,
    filledYearCount: yearVals.length,
    hasCalculatedYearGrades,
  };
}

function loadArchiveFromStorage(): ArchivedGradeEntry[] {
  try {
    const raw = window.localStorage.getItem(ARCHIVE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const list: ArchivedGradeEntry[] = [];
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue;
      const obj = item as Record<string, unknown>;
      const qNum =
        obj.quarter === 1 ||
        obj.quarter === 2 ||
        obj.quarter === 3 ||
        obj.quarter === 4
          ? obj.quarter
          : null;
      const val =
        typeof obj.value === 'number' && Number.isFinite(obj.value)
          ? clampGrade1to10(obj.value)
          : null;
      if (qNum === null || val === null) continue;

      const subjectName =
        typeof obj.subjectName === 'string' && obj.subjectName.trim().length > 0
          ? obj.subjectName.trim()
          : 'Предмет';
      const subjectId =
        typeof obj.subjectId === 'string' && obj.subjectId.trim().length > 0
          ? obj.subjectId.trim()
          : subjectName;
      const workType =
        typeof obj.workType === 'string' && obj.workType.trim().length > 0
          ? obj.workType.trim()
          : 'Текущая работа';
      const comment = typeof obj.comment === 'string' ? obj.comment.trim() : '';
      const date =
        typeof obj.date === 'string' && obj.date.trim() ? obj.date.trim() : '—';
      const createdAt =
        typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt)
          ? obj.createdAt
          : Date.now();
      const archivedAt =
        typeof obj.archivedAt === 'number' && Number.isFinite(obj.archivedAt)
          ? obj.archivedAt
          : Date.now();
      const id =
        typeof obj.id === 'string' && obj.id.trim().length > 0
          ? obj.id.trim()
          : `arch-${qNum}-${createdAt}-${Math.random().toString(36).slice(2, 7)}`;

      list.push({
        id,
        quarter: qNum,
        subjectId,
        subjectName,
        value: val,
        workType,
        comment,
        date,
        createdAt,
        archivedAt,
      });
    }

    return list.sort(
      (a, b) => b.archivedAt - a.archivedAt || b.createdAt - a.createdAt
    );
  } catch {
    return [];
  }
}

function notifyDataUpdated(): void {
  try {
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  } catch {
    // Игнорируем в средах без Event
  }
}

async function getCurrentUserIdForDb(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.auth.getUser();
    if (!error && data.user?.id) {
      return data.user.id;
    }
  } catch {
    // ignore
  }
  try {
    const rawCached = window.localStorage.getItem(CACHED_ACTIVE_USER_KEY);
    if (rawCached) {
      const parsed = JSON.parse(rawCached) as { id?: unknown };
      if (typeof parsed.id === 'string' && parsed.id.trim()) {
        return parsed.id.trim();
      }
    }
  } catch {
    // ignore
  }
  return null;
}

async function syncAllToSupabase(params: {
  subjectsPayload: SubjectsStorageData;
  currentGrades?: RawGradeItem[];
  archivedGrades?: ArchivedGradeEntry[];
}): Promise<void> {
  if (!supabase) return;
  const userId = await getCurrentUserIdForDb();
  if (!userId) return;

  try {
    const row: Record<string, unknown> = {
      user_id: userId,
      subjects_data: params.subjectsPayload,
      updated_at: new Date().toISOString(),
    };
    if (params.currentGrades !== undefined) {
      row.grades_data = params.currentGrades;
    }
    if (params.archivedGrades !== undefined) {
      row.quarters_archive = params.archivedGrades;
    }

    const { error } = await supabase
      .from(USER_STATE_TABLE)
      .upsert(row, { onConflict: 'user_id' });

    if (error && (params.currentGrades !== undefined || params.archivedGrades !== undefined)) {
      await supabase.from(USER_STATE_TABLE).upsert(
        {
          user_id: userId,
          subjects_data: params.subjectsPayload,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );
    }
  } catch {
    // Игнорируем сетевые ошибки
  }
}

function matchGradeToSubject(
  grade: RawGradeItem,
  subjects: readonly SubjectItem[]
): SubjectItem | undefined {
  const rawId =
    typeof grade.subjectId === 'string' ? grade.subjectId.trim() : '';
  const rawName =
    typeof grade.subjectName === 'string' ? grade.subjectName.trim() : '';

  if (rawId) {
    const byId = subjects.find((s) => s.id === rawId);
    if (byId) return byId;
  }

  if (rawName) {
    const norm = normalizeKey(rawName);
    const byExactName = subjects.find((s) => normalizeKey(s.name) === norm);
    if (byExactName) return byExactName;

    const bySlug = subjects.find((s) => {
      const idNorm = normalizeKey(s.id);
      return idNorm === norm || idNorm.endsWith(`-${norm.replace(/\s+/g, '-')}`);
    });
    if (bySlug) return bySlug;
  }

  return undefined;
}

export default function Subjects() {
  const initialData = useMemo(() => loadSubjectsFromStorage(), []);

  const [desiredAverage, setDesiredAverage] = useState<number>(
    initialData.desiredAverage
  );
  const [completedQuarters, setCompletedQuarters] = useState<QuarterNumber[]>(
    initialData.completedQuarters
  );
  const [yearCalculated, setYearCalculated] = useState<boolean>(
    initialData.yearCalculated
  );
  const [subjects, setSubjects] = useState<SubjectItem[]>(initialData.subjects);

  const [rawCurrentGrades, setRawCurrentGrades] = useState<RawGradeItem[]>(() =>
    loadRawCurrentGradesFromStorage()
  );
  const [archivedCount, setArchivedCount] = useState<number>(
    () => loadArchiveFromStorage().length
  );

  const [isConfirmCloseOpen, setIsConfirmCloseOpen] = useState<boolean>(false);
  const [isConfirmSkipOpen, setIsConfirmSkipOpen] = useState<boolean>(false);
  const [isConfirmDeleteAllOpen, setIsConfirmDeleteAllOpen] =
    useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [editingCell, setEditingCell] = useState<{
    subjectId: string;
    quarter: QuarterNumber;
  } | null>(null);
  const [editingDraft, setEditingDraft] = useState<string>('');

  const [newSubjectName, setNewSubjectName] = useState<string>('');
  const [newSubjectTarget, setNewSubjectTarget] = useState<string>('8');

  const activeQuarter = useMemo<QuarterNumber | null>(
    () => getNextActiveQuarter(completedQuarters),
    [completedQuarters]
  );

  const allFourQuartersCompleted =
    completedQuarters.length === 4 ||
    subjects.every(
      (s) => s.q1 !== null && s.q2 !== null && s.q3 !== null && s.q4 !== null
    );

  const refreshGradesAndArchiveMeta = useCallback(() => {
    setRawCurrentGrades(loadRawCurrentGradesFromStorage());
    setArchivedCount(loadArchiveFromStorage().length);
  }, []);

  const writeSubjectsNow = useCallback((payload: SubjectsStorageData) => {
    try {
      window.localStorage.setItem(SUBJECTS_STORAGE_KEY, JSON.stringify(payload));
      notifyDataUpdated();
      void syncAllToSupabase({ subjectsPayload: payload });
    } catch {
      // Игнорируем ошибки хранилища
    }
  }, []);

  useEffect(() => {
    const syncFromStorage = () => {
      refreshGradesAndArchiveMeta();
      const fresh = loadSubjectsFromStorage();
      setDesiredAverage(fresh.desiredAverage);
      setCompletedQuarters(fresh.completedQuarters);
      setYearCalculated(fresh.yearCalculated);
      setSubjects(fresh.subjects);
    };

    const onStorage = (e: StorageEvent) => {
      if (
        e.key === GRADES_STORAGE_KEY ||
        e.key === ARCHIVE_STORAGE_KEY ||
        e.key === SUBJECTS_STORAGE_KEY ||
        e.key === null
      ) {
        syncFromStorage();
      }
    };

    const onCustomSync = () => {
      refreshGradesAndArchiveMeta();
      const fresh = loadSubjectsFromStorage();
      setDesiredAverage(fresh.desiredAverage);
      setCompletedQuarters(fresh.completedQuarters);
      setYearCalculated(fresh.yearCalculated);
      setSubjects(fresh.subjects);
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener(DATA_SYNC_EVENT, onCustomSync);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(DATA_SYNC_EVENT, onCustomSync);
    };
  }, [refreshGradesAndArchiveMeta]);

  const currentGradesBySubjectId = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const g of rawCurrentGrades) {
      if (typeof g.value !== 'number' || !Number.isFinite(g.value)) continue;
      const matched = matchGradeToSubject(g, subjects);
      if (!matched) continue;
      const clamped = clampGrade1to10(g.value);
      const existing = map.get(matched.id);
      if (existing) {
        existing.push(clamped);
      } else {
        map.set(matched.id, [clamped]);
      }
    }
    return map;
  }, [rawCurrentGrades, subjects]);

  const handleDesiredAverageChange = (raw: string) => {
    const normalized = raw.replace(',', '.');
    if (normalized === '') return;
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.min(10, Math.max(1, Number(parsed.toFixed(1))));
    setDesiredAverage(clamped);
    writeSubjectsNow({
      desiredAverage: clamped,
      completedQuarters,
      yearCalculated,
      subjects,
    });
  };

  const updateTargetGrade = (id: string, rawValue: string) => {
    const parsed = parseGrade1to10OrNull(rawValue);
    const updated = subjects.map((item) =>
      item.id === id ? { ...item, targetGrade: parsed } : item
    );
    setSubjects(updated);
    writeSubjectsNow({
      desiredAverage,
      completedQuarters,
      yearCalculated,
      subjects: updated,
    });
  };

  const startEditingPastQuarter = (
    subject: SubjectItem,
    qNum: QuarterNumber
  ) => {
    const qKey = QUARTER_KEYS[qNum];
    const currentVal = subject[qKey];
    setEditingCell({ subjectId: subject.id, quarter: qNum });
    setEditingDraft(currentVal !== null ? String(currentVal) : '');
  };

  const commitEditingPastQuarter = () => {
    if (!editingCell) return;
    const { subjectId, quarter } = editingCell;
    const qKey = QUARTER_KEYS[quarter];
    const parsedVal = parseGrade1to10OrNull(editingDraft);

    const updated = subjects.map((subj) => {
      if (subj.id !== subjectId) return subj;
      const nextSubj: SubjectItem = {
        ...subj,
        [qKey]: parsedVal,
      };
      if (yearCalculated) {
        nextSubj.yearGrade = calcFinalYearFromFourQuarters(nextSubj);
      }
      return nextSubj;
    });

    setSubjects(updated);
    setEditingCell(null);
    setEditingDraft('');

    const nextPayload: SubjectsStorageData = {
      desiredAverage,
      completedQuarters,
      yearCalculated,
      subjects: updated,
    };
    writeSubjectsNow(nextPayload);
    setStatusMessage(
      parsedVal !== null
        ? `Оценка за ${quarter}-ю четверть обновлена: ${parsedVal}.`
        : `Оценка за ${quarter}-ю четверть очищена.`
    );
  };

  const handleAddSubject = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newSubjectName.trim();
    if (!trimmed) return;

    const targetParsed = parseGrade1to10OrNull(newSubjectTarget);
    const created: SubjectItem = {
      id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: trimmed,
      q1: null,
      q2: null,
      q3: null,
      q4: null,
      yearGrade: null,
      targetGrade: targetParsed,
    };

    const updated = [...subjects, created];
    setSubjects(updated);
    setNewSubjectName('');
    setNewSubjectTarget('8');
    setStatusMessage(null);
    writeSubjectsNow({
      desiredAverage,
      completedQuarters,
      yearCalculated,
      subjects: updated,
    });
  };

  const handleDeleteSubject = (id: string) => {
    const updated = subjects.filter((item) => item.id !== id);
    setSubjects(updated);
    setStatusMessage(null);
    writeSubjectsNow({
      desiredAverage,
      completedQuarters,
      yearCalculated,
      subjects: updated,
    });
  };

  const handleResetToDefault = () => {
    const defaults = createDefaultSubjects();
    const nextPayload: SubjectsStorageData = {
      desiredAverage: 8.0,
      completedQuarters: [],
      yearCalculated: false,
      subjects: defaults,
    };
    setDesiredAverage(8.0);
    setCompletedQuarters([]);
    setYearCalculated(false);
    setSubjects(defaults);
    setEditingCell(null);
    setIsConfirmCloseOpen(false);
    setIsConfirmSkipOpen(false);
    setIsConfirmDeleteAllOpen(false);
    writeSubjectsNow(nextPayload);
    setStatusMessage(
      'Список сброшен к 16 предметам, прогресс четвертей начат с 1-й четверти.'
    );
  };

  const handleConfirmDeleteAllData = () => {
    try {
      window.localStorage.removeItem(SUBJECTS_STORAGE_KEY);
      window.localStorage.removeItem(GRADES_STORAGE_KEY);
      window.localStorage.removeItem(ARCHIVE_STORAGE_KEY);
    } catch {
      // Игнорируем ошибки хранилища
    }

    const defaults = createDefaultSubjects();
    const nextPayload: SubjectsStorageData = {
      desiredAverage: 8.0,
      completedQuarters: [],
      yearCalculated: false,
      subjects: defaults,
    };
    setDesiredAverage(8.0);
    setCompletedQuarters([]);
    setYearCalculated(false);
    setSubjects(defaults);
    setRawCurrentGrades([]);
    setArchivedCount(0);
    setEditingCell(null);
    setIsConfirmCloseOpen(false);
    setIsConfirmSkipOpen(false);
    setIsConfirmDeleteAllOpen(false);

    try {
      window.localStorage.setItem(
        SUBJECTS_STORAGE_KEY,
        JSON.stringify(nextPayload)
      );
      window.localStorage.setItem(GRADES_STORAGE_KEY, JSON.stringify([]));
      window.localStorage.setItem(ARCHIVE_STORAGE_KEY, JSON.stringify([]));
    } catch {
      // ignore
    }

    notifyDataUpdated();
    void syncAllToSupabase({
      subjectsPayload: nextPayload,
      currentGrades: [],
      archivedGrades: [],
    });
    setStatusMessage(
      'Все данные удалены: четверти, годовые оценки, текущие отметки и архив очищены.'
    );
  };

  const handleConfirmCloseActiveQuarter = () => {
    if (activeQuarter === null || completedQuarters.includes(activeQuarter)) {
      setIsConfirmCloseOpen(false);
      return;
    }

    const quarterToClose = activeQuarter;
    const quarterField = QUARTER_KEYS[quarterToClose];
    const now = Date.now();

    const updatedSubjects: SubjectItem[] = subjects.map((subj) => {
      const subjectCurrentGrades = currentGradesBySubjectId.get(subj.id) ?? [];
      const calc = calcAverageRounded(subjectCurrentGrades);

      const quarterValue: QuarterGrade =
        calc.rounded !== null ? calc.rounded : subj[quarterField];

      return {
        ...subj,
        [quarterField]: quarterValue,
        yearGrade: null,
      };
    });

    const newArchivedEntries: ArchivedGradeEntry[] = [];
    rawCurrentGrades.forEach((raw, index) => {
      if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return;
      const clampedVal = clampGrade1to10(raw.value);
      const matchedSubject = matchGradeToSubject(raw, updatedSubjects);
      const subjName =
        matchedSubject?.name ??
        (typeof raw.subjectName === 'string' && raw.subjectName.trim().length > 0
          ? raw.subjectName.trim()
          : 'Предмет');
      const subjId =
        matchedSubject?.id ??
        (typeof raw.subjectId === 'string' && raw.subjectId.trim()
          ? raw.subjectId.trim()
          : subjName);

      newArchivedEntries.push({
        id:
          typeof raw.id === 'string' && raw.id.trim().length > 0
            ? raw.id.trim()
            : `arch-q${quarterToClose}-${now}-${index}`,
        quarter: quarterToClose,
        subjectId: subjId,
        subjectName: subjName,
        value: clampedVal,
        workType:
          typeof raw.workType === 'string' && raw.workType.trim().length > 0
            ? raw.workType.trim()
            : 'Текущая работа',
        comment: typeof raw.comment === 'string' ? raw.comment.trim() : '',
        date:
          typeof raw.date === 'string' && raw.date.trim()
            ? raw.date.trim()
            : '—',
        createdAt:
          typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
            ? raw.createdAt
            : now,
        archivedAt: now,
      });
    });

    const nextCompleted: QuarterNumber[] = ALL_QUARTERS.filter(
      (q) => completedQuarters.includes(q) || q === quarterToClose
    );
    const existingArchive = loadArchiveFromStorage();
    const nextArchive =
      newArchivedEntries.length > 0
        ? [...newArchivedEntries, ...existingArchive]
        : existingArchive;

    const nextPayload: SubjectsStorageData = {
      desiredAverage,
      completedQuarters: nextCompleted,
      yearCalculated: false,
      subjects: updatedSubjects,
    };

    try {
      window.localStorage.setItem(
        ARCHIVE_STORAGE_KEY,
        JSON.stringify(nextArchive)
      );
      window.localStorage.setItem(GRADES_STORAGE_KEY, JSON.stringify([]));
      window.localStorage.setItem(
        SUBJECTS_STORAGE_KEY,
        JSON.stringify(nextPayload)
      );
    } catch {
      // Игнорируем ошибки хранилища
    }

    setSubjects(updatedSubjects);
    setCompletedQuarters(nextCompleted);
    setYearCalculated(false);
    setRawCurrentGrades([]);
    setArchivedCount(nextArchive.length);
    setEditingCell(null);
    setIsConfirmCloseOpen(false);
    setIsConfirmSkipOpen(false);
    notifyDataUpdated();
    void syncAllToSupabase({
      subjectsPayload: nextPayload,
      currentGrades: [],
      archivedGrades: nextArchive,
    });

    const nextQ = getNextActiveQuarter(nextCompleted);
    setStatusMessage(
      nextQ !== null
        ? `${quarterToClose}-я четверть завершена (${newArchivedEntries.length} оценок перенесено в архив «Оценок»). Активна ${nextQ}-я четверть.`
        : `4-я четверть завершена (${newArchivedEntries.length} оценок перенесено в архив «Оценок»). Все 4 четверти закрыты — теперь доступен подсчёт годового балла.`
    );
  };

  const handleSkipActiveQuarter = () => {
    if (activeQuarter === null || completedQuarters.includes(activeQuarter)) {
      setIsConfirmSkipOpen(false);
      return;
    }

    const quarterToSkip = activeQuarter;
    const quarterField = QUARTER_KEYS[quarterToSkip];

    const updatedSubjects: SubjectItem[] = subjects.map((subj) => {
      const subjectCurrentGrades = currentGradesBySubjectId.get(subj.id) ?? [];
      const calc = calcAverageRounded(subjectCurrentGrades);

      return {
        ...subj,
        [quarterField]:
          calc.rounded !== null ? calc.rounded : subj[quarterField],
        yearGrade: null,
      };
    });

    const nextCompleted: QuarterNumber[] = ALL_QUARTERS.filter(
      (q) => completedQuarters.includes(q) || q === quarterToSkip
    );

    const nextPayload: SubjectsStorageData = {
      desiredAverage,
      completedQuarters: nextCompleted,
      yearCalculated: false,
      subjects: updatedSubjects,
    };

    try {
      window.localStorage.setItem(GRADES_STORAGE_KEY, JSON.stringify([]));
      window.localStorage.setItem(
        SUBJECTS_STORAGE_KEY,
        JSON.stringify(nextPayload)
      );
    } catch {
      // Игнорируем ошибки хранилища
    }

    setSubjects(updatedSubjects);
    setCompletedQuarters(nextCompleted);
    setYearCalculated(false);
    setRawCurrentGrades([]);
    setEditingCell(null);
    setIsConfirmSkipOpen(false);
    setIsConfirmCloseOpen(false);
    notifyDataUpdated();
    void syncAllToSupabase({
      subjectsPayload: nextPayload,
      currentGrades: [],
    });

    const nextQ = getNextActiveQuarter(nextCompleted);
    setStatusMessage(
      nextQ !== null
        ? `${quarterToSkip}-я четверть пропущена и закрыта. Активна ${nextQ}-я четверть.`
        : `${quarterToSkip}-я четверть пропущена. Все 4 четверти закрыты — можно считать годовой балл.`
    );
  };

  const handleCalculateYearGrades = () => {
    if (!allFourQuartersCompleted) return;

    const updated = subjects.map((subj) => ({
      ...subj,
      yearGrade: calcFinalYearFromFourQuarters(subj),
    }));

    const nextPayload: SubjectsStorageData = {
      desiredAverage,
      completedQuarters,
      yearCalculated: true,
      subjects: updated,
    };

    setSubjects(updated);
    setYearCalculated(true);
    writeSubjectsNow(nextPayload);
    setStatusMessage(
      'Годовой балл рассчитан по всем 4 четвертям (округление от 0.5 вверх).'
    );
  };

  const stats = useMemo(() => {
    const yearValues = yearCalculated
      ? subjects
          .map((s) => s.yearGrade)
          .filter((g): g is number => g !== null && Number.isFinite(g))
      : [];

    const targetValues = subjects
      .map((s) => s.targetGrade)
      .filter((g): g is number => g !== null && Number.isFinite(g));

    const hasCalculatedYearGrades = yearValues.length > 0;
    const activeGrades = hasCalculatedYearGrades ? yearValues : targetValues;

    const calculatedAverage =
      activeGrades.length > 0
        ? Number(
            (
              activeGrades.reduce((acc, cur) => acc + cur, 0) /
              activeGrades.length
            ).toFixed(2)
          )
        : null;

    const targetAverage =
      targetValues.length > 0
        ? Number(
            (targetValues.reduce((acc, cur) => acc + cur, 0) / targetValues.length).toFixed(
              2
            )
          )
        : null;

    const diffFromDesired =
      calculatedAverage !== null
        ? Number((calculatedAverage - desiredAverage).toFixed(2))
        : null;

    return {
      totalSubjects: subjects.length,
      filledYearCount: yearValues.length,
      hasCalculatedYearGrades,
      calculatedAverage,
      targetAverage,
      diffFromDesired,
      currentGradesTotal: rawCurrentGrades.length,
      archivedCount,
    };
  }, [
    subjects,
    yearCalculated,
    desiredAverage,
    rawCurrentGrades.length,
    archivedCount,
  ]);

  const quarterAverages = useMemo(() => {
    return ALL_QUARTERS.map((qNum) => {
      const qKey = QUARTER_KEYS[qNum];
      const vals = subjects
        .map((s) => s[qKey])
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

      if (vals.length === 0) {
        return { quarter: qNum, average: null as number | null, count: 0 };
      }

      const avg = vals.reduce((acc, cur) => acc + cur, 0) / vals.length;
      return {
        quarter: qNum,
        average: Number(avg.toFixed(2)),
        count: vals.length,
      };
    });
  }, [subjects]);

  const [liveStorageSummary, setLiveStorageSummary] =
    useState<LiveStorageSummary>(() => readLiveSummaryFromStorage());

  useEffect(() => {
    const syncSummary = () => {
      setLiveStorageSummary(readLiveSummaryFromStorage());
    };

    syncSummary();
    window.addEventListener('storage', syncSummary);
    window.addEventListener(DATA_SYNC_EVENT, syncSummary);
    return () => {
      window.removeEventListener('storage', syncSummary);
      window.removeEventListener(DATA_SYNC_EVENT, syncSummary);
    };
  }, [subjects, yearCalculated, desiredAverage, rawCurrentGrades, archivedCount]);

  const effectiveCurrentAvg = liveStorageSummary.calculatedAverage;
  const effectiveDesiredAvg =
    typeof desiredAverage === 'number' && Number.isFinite(desiredAverage)
      ? desiredAverage
      : liveStorageSummary.desiredAverage;

  const liveDiffFromDesired =
    effectiveCurrentAvg !== null
      ? Number((effectiveCurrentAvg - effectiveDesiredAvg).toFixed(2))
      : null;

  const isLiveMeetingDesired =
    liveDiffFromDesired !== null && liveDiffFromDesired >= 0;

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col justify-between gap-3.5 pl-14 sm:gap-4 sm:pl-16 md:flex-row md:items-end md:pl-0">
        <div className="min-w-0">
          <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-[11px] text-slate-300 sm:text-xs">
            <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
            <span className="truncate">
              Школьная система РБ • Четверти 1–4 и годовой балл
            </span>
          </div>
          <h1 className="mt-2 text-2xl font-bold text-white sm:text-3xl">
            Предметы
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Последовательное закрытие четвертей, правка прошлых четвертей и
            расчёт года по 4 четвертям
          </p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center md:self-auto">
          <button
            type="button"
            onClick={handleResetToDefault}
            className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-slate-800 bg-slate-900/80 px-3.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-slate-700 hover:text-white"
            title="Сбросить предметы и прогресс четвертей"
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" />
            <span>Сбросить к стандарту (16)</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsConfirmDeleteAllOpen((prev) => !prev);
              setIsConfirmCloseOpen(false);
              setIsConfirmSkipOpen(false);
            }}
            className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-2 rounded-xl border border-rose-500/35 bg-rose-950/30 px-3.5 py-2 text-xs font-medium text-rose-300 transition-colors hover:border-rose-500/60 hover:bg-rose-950/50 hover:text-rose-200"
            title="Полностью очистить текущие оценки, четверти и архив"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span>Удалить все данные</span>
          </button>
        </div>
      </div>

      {isConfirmDeleteAllOpen && (
        <div className="flex flex-col justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/25 p-4 sm:flex-row sm:items-center">
          <div className="space-y-1 text-xs text-rose-100">
            <div className="font-semibold text-rose-300">
              Подтвердите полное удаление данных
            </div>
            <p className="text-rose-200/85">
              Сбросятся все предметы, четверти, годовые баллы, текущие оценки и
              весь архив прошлых четвертей.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setIsConfirmDeleteAllOpen(false)}
              className="min-h-[38px] flex-1 cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:text-white sm:flex-initial"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={handleConfirmDeleteAllData}
              className="min-h-[38px] flex-1 cursor-pointer rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 sm:flex-initial"
            >
              Удалить всё
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3.5 sm:gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              Желаемый средний балл
            </span>
          </div>

          <div className="mt-3 flex items-center gap-3">
            <input
              type="number"
              min={1}
              max={10}
              step={0.1}
              value={desiredAverage}
              onChange={(e) => handleDesiredAverageChange(e.target.value)}
              aria-label="Желаемый средний балл"
              className="h-11 w-28 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xl font-bold text-white outline-none transition focus:border-emerald-500"
            />
            <span className="text-xs text-slate-400">из 10.0 (шаг 0.1)</span>
          </div>

          <input
            type="range"
            min={1}
            max={10}
            step={0.1}
            value={desiredAverage}
            onChange={(e) => handleDesiredAverageChange(e.target.value)}
            aria-label="Ползунок желаемого среднего балла"
            className="mt-3 h-2 w-full cursor-pointer accent-emerald-500"
          />
        </div>

        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              Текущий Средний балл
            </span>
          </div>

          <div className="mt-3 flex items-baseline gap-3">
            <span className="text-2xl font-bold text-white sm:text-3xl">
              {liveStorageSummary.calculatedAverage !== null
                ? liveStorageSummary.calculatedAverage.toFixed(2)
                : '—'}
            </span>
          </div>

          <p className="mt-2 text-xs leading-5 text-slate-400">
            {liveStorageSummary.currentGradesCount === 0 &&
            liveStorageSummary.archivedGradesCount === 0 &&
            !liveStorageSummary.hasCalculatedYearGrades
              ? 'Добавьте оценки в «Оценках» или загрузите демо-данные'
              : `Текущих оценок в журнале: ${liveStorageSummary.currentGradesCount} • В архиве «Оценок»: ${liveStorageSummary.archivedGradesCount}`}
          </p>
        </div>

        <div
          className={`rounded-2xl border p-4 sm:p-5 ${
            liveDiffFromDesired === null
              ? 'border-slate-800 bg-slate-900/60'
              : isLiveMeetingDesired
                ? 'border-emerald-500/35 bg-emerald-950/20'
                : 'border-amber-500/35 bg-amber-950/20'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-slate-400">
              Разница с желаемым СБ
            </span>
            {liveDiffFromDesired !== null &&
              (isLiveMeetingDesired ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
              ))}
          </div>

          {liveDiffFromDesired === null ? (
            <p className="mt-3 text-sm text-slate-400">
              Добавьте оценки или цели, чтобы увидеть разницу.
            </p>
          ) : (
            <>
              <div
                className={`mt-3 text-lg font-bold sm:text-xl ${
                  isLiveMeetingDesired ? 'text-emerald-300' : 'text-amber-300'
                }`}
              >
                {isLiveMeetingDesired
                  ? `Выше цели на +${Math.abs(liveDiffFromDesired).toFixed(2)}`
                  : `Ниже цели на ${Math.abs(liveDiffFromDesired).toFixed(2)}`}
              </div>
              <p className="mt-2 text-xs leading-5 text-slate-400">
                {isLiveMeetingDesired
                  ? `Текущий балл ${effectiveCurrentAvg?.toFixed(2)} выше желаемого ${effectiveDesiredAvg.toFixed(1)}.`
                  : `Чтобы выйти на ${effectiveDesiredAvg.toFixed(1)}, нужно подтянуть оценки.`}
              </p>
            </>
          )}
        </div>
      </div>

      <div className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
        <div className="flex flex-col justify-between gap-4 xl:flex-row xl:items-center">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-emerald-300">
              <Flag className="h-3.5 w-3.5 shrink-0" />
              <span>Порядок закрытия четвертей: 1 → 2 → 3 → 4</span>
            </div>
            <h2 className="text-base font-semibold text-white">
              {activeQuarter !== null
                ? `Текущая активная четверть: ${activeQuarter}-я`
                : 'Все 4 четверти завершены'}
            </h2>
            <p className="text-xs leading-5 text-slate-400">
              При завершении активной четверти оценки переносятся в архив
              раздела «Оценки», а текущие оценки очищаются. Оценку закрытой
              четверти можно изменить по клику на ячейку.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
            {ALL_QUARTERS.map((qNum) => {
              const isCompleted = completedQuarters.includes(qNum);
              const isCurrentActive = activeQuarter === qNum;

              if (isCompleted) {
                return (
                  <button
                    key={qNum}
                    type="button"
                    disabled
                    aria-disabled="true"
                    title={`${qNum}-я четверть завершена (оценки в таблице можно редактировать по клику)`}
                    className="inline-flex min-h-[40px] cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs font-medium text-slate-400 opacity-85 sm:px-3.5"
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span>{qNum} четв. закрыта</span>
                  </button>
                );
              }

              if (isCurrentActive) {
                return (
                  <div
                    key={qNum}
                    className="col-span-2 flex flex-wrap gap-2 sm:col-span-1"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setIsConfirmCloseOpen((prev) => !prev);
                        setIsConfirmSkipOpen(false);
                        setIsConfirmDeleteAllOpen(false);
                      }}
                      className="inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500"
                    >
                      <Flag className="h-3.5 w-3.5 shrink-0" />
                      <span>Завершить {qNum}-ю</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsConfirmSkipOpen((prev) => !prev);
                        setIsConfirmCloseOpen(false);
                        setIsConfirmDeleteAllOpen(false);
                      }}
                      className="inline-flex min-h-[40px] cursor-pointer items-center justify-center rounded-xl border border-amber-500/35 bg-amber-950/25 px-3 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-950/45"
                      title={`Пропустить ${qNum}-ю четверть`}
                    >
                      Пропустить
                    </button>
                  </div>
                );
              }

              return (
                <button
                  key={qNum}
                  type="button"
                  disabled
                  aria-disabled="true"
                  title={`Сначала завершите предыдущие четверти до ${qNum}-й`}
                  className="inline-flex min-h-[40px] cursor-not-allowed items-center justify-center gap-1.5 rounded-xl border border-slate-800/70 bg-slate-950/50 px-3 py-2 text-xs font-medium text-slate-600"
                >
                  <span>{qNum} четв.</span>
                </button>
              );
            })}

            <button
              type="button"
              disabled={!allFourQuartersCompleted}
              aria-disabled={!allFourQuartersCompleted}
              onClick={handleCalculateYearGrades}
              title={
                allFourQuartersCompleted
                  ? 'Рассчитать итоговый годовой балл по всем 4 четвертям'
                  : 'Доступно после заполнения или завершения всех 4 четвертей'
              }
              className={`col-span-2 inline-flex min-h-[40px] items-center justify-center gap-2 rounded-xl border px-4 py-2 text-xs font-semibold transition sm:col-span-1 ${
                allFourQuartersCompleted
                  ? 'cursor-pointer border-emerald-400/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'cursor-not-allowed border-slate-800 bg-slate-950/60 text-slate-600'
              }`}
            >
              <Calculator className="h-3.5 w-3.5 shrink-0" />
              <span>
                {yearCalculated
                  ? 'Пересчитать годовой балл'
                  : 'Подсчитать годовой балл'}
              </span>
            </button>
          </div>
        </div>

        {isConfirmCloseOpen && activeQuarter !== null && (
          <div className="flex flex-col justify-between gap-4 rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 sm:flex-row sm:items-center">
            <div className="space-y-1 text-xs leading-5 text-slate-200">
              <div className="font-semibold text-amber-300">
                Подтвердите закрытие {activeQuarter}-й четверти
              </div>
              <p className="text-slate-300">
                Четвертная оценка запишется в столбец{' '}
                <strong>«{activeQuarter} четв.»</strong>, текущие оценки (
                <strong>{stats.currentGradesTotal} шт.</strong>) перейдут в
                архив {activeQuarter}-й четверти во вкладке «Оценки», а список
                текущих оценок очистится.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setIsConfirmCloseOpen(false)}
                className="min-h-[40px] flex-1 cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:text-white sm:flex-initial"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmCloseActiveQuarter}
                className="min-h-[40px] flex-1 cursor-pointer rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 sm:flex-initial"
              >
                Подтвердить завершение
              </button>
            </div>
          </div>
        )}

        {isConfirmSkipOpen && activeQuarter !== null && (
          <div className="flex flex-col justify-between gap-4 rounded-xl border border-amber-500/35 bg-amber-950/20 p-4 sm:flex-row sm:items-center">
            <div className="space-y-1 text-xs leading-5 text-slate-200">
              <div className="font-semibold text-amber-300">
                Пропустить {activeQuarter}-ю четверть?
              </div>
              <p className="text-slate-300">
                {activeQuarter}-я четверть закроется и переведёт вас на{' '}
                {activeQuarter < 4
                  ? `${activeQuarter + 1}-ю четверть`
                  : 'итоговый расчёт года'}
                .
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setIsConfirmSkipOpen(false)}
                className="min-h-[40px] flex-1 cursor-pointer rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:text-white sm:flex-initial"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleSkipActiveQuarter}
                className="min-h-[40px] flex-1 cursor-pointer rounded-xl bg-amber-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-amber-500 sm:flex-initial"
              >
                Пропустить четверть
              </button>
            </div>
          </div>
        )}

        {statusMessage && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/25 px-3.5 py-2.5 text-xs leading-5 text-emerald-200">
            {statusMessage}
          </div>
        )}
      </div>

      <form
        onSubmit={handleAddSubject}
        className="flex flex-col gap-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:flex-row sm:items-end"
      >
        <div className="flex-1">
          <label
            htmlFor="new-subject-name"
            className="block text-xs font-medium text-slate-400"
          >
            Добавить свой предмет
          </label>
          <input
            id="new-subject-name"
            type="text"
            value={newSubjectName}
            onChange={(e) => setNewSubjectName(e.target.value)}
            placeholder="Например: Черчение или Трудовое обучение"
            className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none transition focus:border-emerald-500"
          />
        </div>

        <div className="w-full sm:w-32">
          <label
            htmlFor="new-subject-target"
            className="block text-xs font-medium text-slate-400"
          >
            Цель (1–10)
          </label>
          <input
            id="new-subject-target"
            type="number"
            min={1}
            max={10}
            step={1}
            value={newSubjectTarget}
            onChange={(e) => setNewSubjectTarget(e.target.value)}
            className="mt-1.5 h-11 w-full rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white outline-none transition focus:border-emerald-500"
          />
        </div>

        <button
          type="submit"
          className="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white transition hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          <span>Добавить</span>
        </button>
      </form>

      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/60">
        <div className="border-b border-slate-800/80 bg-slate-900/50 px-4 py-2.5 text-xs leading-5 text-slate-400">
          В активной четверти виден живой расчёт по текущим оценкам из
          «Оценок», а фиксируется он при завершении четверти. По закрытым
          четвертям <strong className="text-slate-200">1–4 четв.</strong>{' '}
          можно кликнуть по оценке и поправить её (`1–10`). Поле{' '}
          <strong className="text-slate-200">«Год»</strong> рассчитывается по
          всем 4 четвертям.
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs sm:min-w-[780px] sm:text-sm">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-900/90 text-[11px] uppercase tracking-wider text-slate-400 sm:text-xs">
                <th className="sticky left-0 z-10 bg-slate-900 px-3 py-3 font-semibold text-slate-200 sm:px-4 sm:py-3.5">
                  Предмет
                </th>
                <th className="px-1.5 py-3 text-center font-medium sm:px-2.5 sm:py-3.5">
                  1 четв.
                </th>
                <th className="px-1.5 py-3 text-center font-medium sm:px-2.5 sm:py-3.5">
                  2 четв.
                </th>
                <th className="px-1.5 py-3 text-center font-medium sm:px-2.5 sm:py-3.5">
                  3 четв.
                </th>
                <th className="px-1.5 py-3 text-center font-medium sm:px-2.5 sm:py-3.5">
                  4 четв.
                </th>
                <th className="px-1.5 py-3 text-center font-medium sm:px-2.5 sm:py-3.5">
                  Год
                </th>
                <th className="px-1.5 py-3 text-center font-medium text-emerald-300 sm:px-2.5 sm:py-3.5">
                  Цель
                </th>
                <th className="px-2 py-3 text-right font-medium sm:px-3 sm:py-3.5">
                  Действия
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {subjects.map((subject) => {
                const subjCurrentGrades =
                  currentGradesBySubjectId.get(subject.id) ?? [];
                const currentQuarterCalc = calcAverageRounded(subjCurrentGrades);
                const displayedYearGrade = yearCalculated
                  ? subject.yearGrade
                  : calcFinalYearFromFourQuarters(subject);

                return (
                  <tr
                    key={subject.id}
                    className="transition-colors hover:bg-slate-800/30"
                  >
                    <td className="sticky left-0 z-10 bg-slate-900/95 px-3 py-2.5 font-medium text-white backdrop-blur sm:px-4 sm:py-3">
                      <div
                        className="max-w-[140px] truncate sm:max-w-[230px]"
                        title={subject.name}
                      >
                        {subject.name}
                      </div>
                      {activeQuarter !== null &&
                        currentQuarterCalc.rounded !== null && (
                          <div
                            className="mt-0.5 text-[10px] text-emerald-300/90 sm:text-[11px]"
                            title={`Среднее текущих оценок: ${currentQuarterCalc.exact?.toFixed(2)} (${subjCurrentGrades.join(', ')})`}
                          >
                            Тек. {activeQuarter} четв.:{' '}
                            <strong>{currentQuarterCalc.rounded}</strong> (
                            {currentQuarterCalc.exact?.toFixed(2)})
                          </div>
                        )}
                    </td>

                    {ALL_QUARTERS.map((qNum) => {
                      const qKey = QUARTER_KEYS[qNum];
                      const isClosed = completedQuarters.includes(qNum);
                      const savedQuarterVal = subject[qKey];
                      const isCurrentActive = activeQuarter === qNum;
                      const isEditingThis =
                        editingCell?.subjectId === subject.id &&
                        editingCell?.quarter === qNum;

                      if (isEditingThis) {
                        return (
                          <td
                            key={qNum}
                            className="px-1 py-2 text-center sm:px-2 sm:py-2.5"
                          >
                            <input
                              type="number"
                              min={1}
                              max={10}
                              step={1}
                              autoFocus
                              value={editingDraft}
                              onChange={(e) => setEditingDraft(e.target.value)}
                              onBlur={commitEditingPastQuarter}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitEditingPastQuarter();
                                } else if (e.key === 'Escape') {
                                  setEditingCell(null);
                                  setEditingDraft('');
                                }
                              }}
                              aria-label={`${subject.name}, редактировать ${qNum} четверть`}
                              className="mx-auto h-9 w-11 rounded-lg border border-emerald-400 bg-slate-950 px-1 text-center text-xs font-bold text-white outline-none sm:w-14 sm:px-2 sm:text-sm"
                            />
                          </td>
                        );
                      }

                      const livePreviewVal =
                        !isClosed &&
                        isCurrentActive &&
                        currentQuarterCalc.rounded !== null
                          ? currentQuarterCalc.rounded
                          : null;

                      const cellValue = isClosed
                        ? savedQuarterVal
                        : (savedQuarterVal ?? livePreviewVal);

                      if (isClosed) {
                        return (
                          <td
                            key={qNum}
                            className="px-1 py-2 text-center sm:px-2 sm:py-2.5"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                startEditingPastQuarter(subject, qNum)
                              }
                              title={`Оценка за ${qNum}-ю четверть — нажми, чтобы изменить`}
                              className={`mx-auto inline-flex h-9 w-11 cursor-pointer flex-col items-center justify-center rounded-lg border text-xs font-semibold transition sm:w-14 sm:text-sm ${
                                savedQuarterVal !== null
                                  ? 'border-slate-700 bg-slate-950 text-white hover:border-emerald-500/60'
                                  : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-600 hover:text-white'
                              }`}
                            >
                              <span>
                                {savedQuarterVal !== null
                                  ? savedQuarterVal
                                  : '—'}
                              </span>
                            </button>
                          </td>
                        );
                      }

                      const tooltipText =
                        livePreviewVal !== null
                          ? `Текущий расчёт по ${subjCurrentGrades.length} оценкам (среднее ${currentQuarterCalc.exact?.toFixed(2)}). Зафиксируется при закрытии ${qNum}-й четверти.`
                          : `${qNum}-я четверть ещё не завершена`;

                      return (
                        <td
                          key={qNum}
                          className="px-1 py-2 text-center sm:px-2 sm:py-2.5"
                        >
                          <div
                            title={tooltipText}
                            className={`mx-auto inline-flex h-9 w-11 flex-col items-center justify-center rounded-lg border text-xs font-semibold select-none sm:w-14 sm:text-sm ${
                              livePreviewVal !== null
                                ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-300'
                                : 'border-slate-800/70 bg-slate-950/40 text-slate-600'
                            }`}
                          >
                            <span>{cellValue !== null ? cellValue : '—'}</span>
                            {!isClosed && livePreviewVal !== null && (
                              <span className="text-[9px] leading-none text-emerald-400/80">
                                тек.
                              </span>
                            )}
                          </div>
                        </td>
                      );
                    })}

                    <td className="px-1 py-2 text-center sm:px-2 sm:py-2.5">
                      <div
                        title={
                          allFourQuartersCompleted
                            ? 'Итоговый годовой балл по 4 четвертям (округление от 0.5 вверх)'
                            : 'Годовой балл доступен после заполнения или закрытия всех 4 четвертей'
                        }
                        className={`mx-auto inline-flex h-9 w-11 items-center justify-center rounded-lg border text-xs font-bold select-none sm:w-14 sm:text-sm ${
                          displayedYearGrade !== null
                            ? 'border-emerald-500/40 bg-emerald-950/25 text-emerald-300'
                            : 'border-slate-800/70 bg-slate-950/40 text-slate-600'
                        }`}
                      >
                        {displayedYearGrade !== null
                          ? displayedYearGrade
                          : '—'}
                      </div>
                    </td>

                    <td className="px-1 py-2 text-center sm:px-2 sm:py-2.5">
                      <input
                        type="number"
                        min={1}
                        max={10}
                        step={1}
                        value={subject.targetGrade ?? ''}
                        onChange={(e) =>
                          updateTargetGrade(subject.id, e.target.value)
                        }
                        placeholder="—"
                        aria-label={`${subject.name}, Цель`}
                        className="h-9 w-12 rounded-lg border border-emerald-500/30 bg-slate-950 px-1.5 text-center text-xs font-semibold text-emerald-200 placeholder-slate-600 outline-none transition focus:border-emerald-400 sm:w-14 sm:px-2 sm:text-sm"
                      />
                    </td>

                    <td className="px-1.5 py-2 text-right sm:px-3 sm:py-2.5">
                      <button
                        type="button"
                        onClick={() => handleDeleteSubject(subject.id)}
                        aria-label={`Удалить ${subject.name}`}
                        title="Удалить предмет"
                        className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-950/40 hover:text-rose-300"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5">
        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Средний балл по четвертям
          </h2>
          <span className="text-xs text-slate-500">
            По предметам с оценкой в четверти
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
          {quarterAverages.map((item) => (
            <div
              key={item.quarter}
              className="rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-3 sm:px-4"
            >
              <div className="text-xs text-slate-400">
                {item.quarter} четверть
              </div>
              <div className="mt-1 text-lg font-bold text-emerald-300 sm:text-xl">
                {item.average !== null ? item.average.toFixed(2) : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                Предметов: {item.count}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}