import { supabase } from '../lib/supabase';
import type {
  AiAction,
  AiChatMessageItem,
  AiChatSession,
  AiProviderKind,
  AiQuizPayload,
  AiQuizQuestion,
  FlashcardItem,
  GradeEntry,
  HomeworkItem,
  HomeworkPriority,
  WorkType,
} from '../types';

export type AiProviderId = AiProviderKind;

export interface AiProviderOption {
  id: AiProviderId;
  label: string;
  modelName: string;
  configured: boolean;
  networkHint: string;
}

export interface AttachedImagePayload {
  base64Data: string;
  mimeType: string;
  fileName?: string;
}

export interface AiHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
  quiz?: AiQuizPayload | null;
}

interface ScheduleDayPatchAction {
  type: 'set_schedule_day';
  day: string;
  lessons: string[];
  clearExisting?: boolean;
}

interface ScheduleWeekPatchAction {
  type: 'set_schedule_week';
  schedule: Record<string, string[]>;
  replaceWeek?: boolean;
}

type ExtendedAiAction =
  | AiAction
  | ScheduleDayPatchAction
  | ScheduleWeekPatchAction;

const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const SCHEDULE_STORAGE_KEY = 'priority_schedule_rb_v1';
const SATURDAY_ENABLED_STORAGE_KEY = 'priority_schedule_saturday_v1';
export const HOMEWORK_STORAGE_KEY = 'priority_homework_rb_v1';
export const SELECTED_AI_PROVIDER_STORAGE_KEY = 'priority_ai_provider_v1';
const CHAT_SESSIONS_STORAGE_PREFIX = 'priority_ai_sessions_v1_';
const AI_CHATS_TABLE = 'ai_chat_sessions';
const DATA_SYNC_EVENT = 'priority:data-updated';
const SCHEDULE_HYDRATED_EVENT = 'priority:schedule-hydrated';

const DEFAULT_CF_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const DEFAULT_COHERE_MODEL = 'command-a-03-2025';
const DEFAULT_GEMINI_MODEL = 'gemini-3.1-flash-lite';

const COHERE_CHAT_COMPLETIONS_URL =
  'https://api.cohere.com/compatibility/v1/chat/completions';
const GEMINI_API_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/models';

const BASE_DAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница'];
const ALL_DAYS = [...BASE_DAYS, 'Суббота'];
const LESSONS_PER_DAY = 8;

const WORK_TYPES: readonly WorkType[] = [
  'Контрольная работа',
  'Самостоятельная работа',
  'Ответ у доски',
  'Домашнее задание',
  'Тест / диктант',
];

const DAY_NAME_TO_JS_DAY: Record<string, number> = {
  Понедельник: 1,
  Вторник: 2,
  Среда: 3,
  Четверг: 4,
  Пятница: 5,
  Суббота: 6,
};

export const FLASHCARDS_STORAGE_KEY = 'priority_flashcards_rb_v1';

export function loadFlashcardsFromStorage(): FlashcardItem[] {
  try {
    const raw = window.localStorage.getItem(FLASHCARDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FlashcardItem =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as FlashcardItem).id === 'string' &&
        typeof (item as FlashcardItem).front === 'string' &&
        typeof (item as FlashcardItem).back === 'string'
    );
  } catch {
    return [];
  }
}

export function saveFlashcardsToStorage(cards: readonly FlashcardItem[]): void {
  try {
    window.localStorage.setItem(FLASHCARDS_STORAGE_KEY, JSON.stringify(cards));
    notifyDataUpdated();
  } catch {
    // ignore
  }
}

export function addFlashcardsBatch(
  newCards: Array<{
    front: string;
    back: string;
    subjectName?: string;
    source?: 'manual' | 'quiz';
    needsReview?: boolean;
  }>
): FlashcardItem[] {
  const existing = loadFlashcardsFromStorage();
  const stamped = Date.now();
  const created: FlashcardItem[] = newCards
    .filter((c) => c.front.trim() && c.back.trim())
    .map((c, idx) => ({
      id: `fc-${stamped}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      front: c.front.trim(),
      back: c.back.trim(),
      subjectName: safeStr(c.subjectName).trim() || 'Общее',
      source: c.source ?? 'quiz',
      needsReview: c.needsReview ?? true,
      createdAt: stamped + idx,
    }));

  const merged = [...created, ...existing];
  saveFlashcardsToStorage(merged);
  return created;
}

function safeStr(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function isProviderId(val: unknown): val is AiProviderId {
  return val === 'cloudflare' || val === 'cohere' || val === 'gemini';
}

function unescapeEscapedNewlines(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\\r\\n/g, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '  ');
}

function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatIsoDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function clamp1to10(val: number): number {
  const num = Number.isFinite(val) ? val : 5;
  const rounded = Math.round(num);
  if (rounded < 1) return 1;
  if (rounded > 10) return 10;
  return rounded;
}

function roundRb1to10(val: number): number {
  const floor = Math.floor(val);
  const fraction = val - floor;
  return fraction >= 0.5 - 1e-9
    ? clamp1to10(floor + 1)
    : clamp1to10(floor);
}

function normalizeWorkType(raw?: unknown): WorkType {
  const str = safeStr(raw);
  if (str && (WORK_TYPES as readonly string[]).includes(str)) {
    return str as WorkType;
  }
  return 'Тест / диктант';
}

function normalizePriority(raw?: unknown): HomeworkPriority {
  const str = safeStr(raw);
  if (str === 'high' || str === 'medium' || str === 'low') {
    return str;
  }
  return 'medium';
}

function notifyDataUpdated(): void {
  try {
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  } catch {
    // ignore
  }
}

export function getAvailableAiProviders(): AiProviderOption[] {
  const cfAccountId = safeStr(import.meta.env.VITE_CF_ACCOUNT_ID).trim();
  const cfApiToken = safeStr(import.meta.env.VITE_CF_API_TOKEN).trim();
  const cfModel =
    safeStr(import.meta.env.VITE_CF_AI_MODEL).trim() || DEFAULT_CF_MODEL;

  const cohereKey = safeStr(import.meta.env.VITE_COHERE_API_KEY).trim();
  const cohereModel =
    safeStr(import.meta.env.VITE_COHERE_MODEL).trim() || DEFAULT_COHERE_MODEL;

  const geminiKey = safeStr(import.meta.env.VITE_GEMINI_API_KEY).trim();
  const geminiModel =
    safeStr(import.meta.env.VITE_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

  return [
    {
      id: 'cloudflare',
      label: 'Cloudflare Workers AI',
      modelName: cfModel,
      configured: Boolean(cfAccountId && cfApiToken),
      networkHint: 'Работает без VPN',
    },
    {
      id: 'cohere',
      label: 'Cohere',
      modelName: cohereModel,
      configured: Boolean(cohereKey),
      networkHint: 'Требуется VPN',
    },
    {
      id: 'gemini',
      label: 'Google Gemini',
      modelName: geminiModel,
      configured: Boolean(geminiKey),
      networkHint: 'Поддерживает фото и конспекты (Требуется VPN)',
    },
  ];
}

export function loadSelectedAiProvider(): AiProviderId {
  const providers = getAvailableAiProviders();
  try {
    const saved = window.localStorage.getItem(SELECTED_AI_PROVIDER_STORAGE_KEY);
    if (isProviderId(saved)) {
      return saved;
    }
  } catch {
    // ignore
  }

  const firstConfigured = providers.find((p) => p.configured);
  return firstConfigured ? firstConfigured.id : 'cloudflare';
}

export function saveSelectedAiProvider(provider: AiProviderId): void {
  try {
    window.localStorage.setItem(SELECTED_AI_PROVIDER_STORAGE_KEY, provider);
  } catch {
    // ignore
  }
}

export function createDefaultWelcomeMessage(): AiChatMessageItem {
  return {
    id: 'welcome',
    role: 'assistant',
    text: 'Закинь фото расписания или страниц параграфа, напиши оценки, ДЗ или попроси сделать тест.',
    createdAt: Date.now(),
  };
}

export function createNewAiChatSession(
  provider: AiProviderId = loadSelectedAiProvider()
): AiChatSession {
  const now = Date.now();
  return {
    id: `chat-${now}-${Math.random().toString(36).slice(2, 7)}`,
    title: 'Новый чат',
    provider,
    messages: [createDefaultWelcomeMessage()],
    updatedAt: now,
  };
}

export function deriveChatTitleFromMessages(
  messages: readonly AiChatMessageItem[]
): string {
  const firstUserMsg = messages.find((m) => m.role === 'user');
  if (!firstUserMsg) return 'Новый чат';
  const clean = safeStr(firstUserMsg.text).replace(/\s+/g, ' ').trim();
  if (!clean) return 'Фото-разбор';
  return clean.length > 36 ? `${clean.slice(0, 36).trim()}…` : clean;
}

function getSessionStorageKey(userId?: string | null): string {
  return `${CHAT_SESSIONS_STORAGE_PREFIX}${userId || 'guest'}`;
}

function sanitizeMessages(raw: unknown): AiChatMessageItem[] {
  if (!Array.isArray(raw)) return [createDefaultWelcomeMessage()];
  const cleaned: AiChatMessageItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role =
      rec.role === 'user' ? 'user' : rec.role === 'assistant' ? 'assistant' : null;
    const text = safeStr(rec.text);
    if (!role || !text) continue;

    const images = Array.isArray(rec.images)
      ? rec.images
          .map((img) => {
            if (!img || typeof img !== 'object') return null;
            const imgObj = img as Record<string, unknown>;
            const previewUrl = safeStr(imgObj.previewUrl);
            if (!previewUrl) return null;
            return {
              previewUrl,
              fileName: safeStr(imgObj.fileName) || undefined,
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
      : undefined;

    const appliedLogs = Array.isArray(rec.appliedLogs)
      ? rec.appliedLogs.map((l) => safeStr(l)).filter(Boolean)
      : undefined;

    const quiz = role === 'assistant' ? sanitizeQuiz(rec.quiz) : null;

    cleaned.push({
      id: safeStr(rec.id) || `msg-${Math.random().toString(36).slice(2, 8)}`,
      role,
      text,
      images: images && images.length > 0 ? images : undefined,
      quiz: quiz ?? undefined,
      appliedLogs: appliedLogs && appliedLogs.length > 0 ? appliedLogs : undefined,
      createdAt:
        typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt)
          ? rec.createdAt
          : Date.now(),
    });
  }
  return cleaned.length > 0 ? cleaned : [createDefaultWelcomeMessage()];
}

function sanitizeSessions(raw: unknown): AiChatSession[] {
  if (!Array.isArray(raw)) return [];
  const defaultProvider = loadSelectedAiProvider();
  const list: AiChatSession[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = safeStr(obj.id).trim();
    if (!id) continue;
    const messages = sanitizeMessages(obj.messages);
    const provider = isProviderId(obj.provider) ? obj.provider : defaultProvider;
    const updatedAt =
      typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt)
        ? obj.updatedAt
        : Date.now();
    const rawTitle = safeStr(obj.title).trim();
    list.push({
      id,
      title: rawTitle || deriveChatTitleFromMessages(messages),
      provider,
      messages,
      updatedAt,
    });
  }
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function loadLocalAiChatSessions(userId?: string | null): AiChatSession[] {
  try {
    const raw = window.localStorage.getItem(getSessionStorageKey(userId));
    if (!raw) return [];
    return sanitizeSessions(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveLocalAiChatSessions(
  userId: string | null | undefined,
  sessions: readonly AiChatSession[]
): void {
  try {
    const sorted = [...sessions].sort((a, b) => b.updatedAt - a.updatedAt);
    window.localStorage.setItem(
      getSessionStorageKey(userId),
      JSON.stringify(sorted)
    );
  } catch {
    // ignore
  }
}

export async function resolveSupabaseUserId(
  fallbackUserId?: string | null
): Promise<string | null> {
  if (supabase) {
    try {
      const { data, error } = await supabase.auth.getUser();
      if (!error && data.user?.id) {
        return data.user.id;
      }
    } catch {
      // ignore
    }
  }
  return fallbackUserId || null;
}

export async function syncAiChatSessions(
  userId: string | null | undefined,
  localSessions: readonly AiChatSession[]
): Promise<AiChatSession[]> {
  saveLocalAiChatSessions(userId, localSessions);
  if (!supabase || !userId) {
    return [...localSessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  try {
    const { data, error } = await supabase
      .from(AI_CHATS_TABLE)
      .select('id, title, provider, messages, updated_at')
      .eq('user_id', userId)
      .order('updated_at', { ascending: false });

    if (error) {
      return [...localSessions].sort((a, b) => b.updatedAt - a.updatedAt);
    }

    const remoteSessions: AiChatSession[] = (Array.isArray(data) ? data : []).map(
      (row) => {
        const r = row as Record<string, unknown>;
        const msgs = sanitizeMessages(r.messages);
        const parsedTime =
          typeof r.updated_at === 'string' ? Date.parse(r.updated_at) : NaN;
        return {
          id: safeStr(r.id),
          title: safeStr(r.title).trim() || deriveChatTitleFromMessages(msgs),
          provider: isProviderId(r.provider)
            ? r.provider
            : loadSelectedAiProvider(),
          messages: msgs,
          updatedAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
        };
      }
    );

    const mergedById = new Map<string, AiChatSession>();
    for (const rem of remoteSessions) {
      if (rem.id) mergedById.set(rem.id, rem);
    }
    for (const loc of localSessions) {
      const existing = mergedById.get(loc.id);
      if (!existing || loc.updatedAt > existing.updatedAt) {
        mergedById.set(loc.id, loc);
      }
    }

    const merged = Array.from(mergedById.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
    saveLocalAiChatSessions(userId, merged);

    for (const loc of localSessions) {
      const rem = remoteSessions.find((x) => x.id === loc.id);
      if (!rem || loc.updatedAt > rem.updatedAt) {
        void upsertAiChatSessionToSupabase(userId, loc);
      }
    }

    return merged;
  } catch {
    return [...localSessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }
}

export async function upsertAiChatSessionToSupabase(
  userId: string | null | undefined,
  session: AiChatSession
): Promise<void> {
  if (!supabase || !userId || !session.id) return;
  try {
    await supabase.from(AI_CHATS_TABLE).upsert(
      {
        id: session.id,
        user_id: userId,
        title: session.title,
        provider: session.provider,
        messages: session.messages,
        updated_at: new Date(session.updatedAt).toISOString(),
      },
      { onConflict: 'id' }
    );
  } catch {
    // ignore
  }
}

export async function deleteAiChatSessionFromSupabase(
  userId: string | null | undefined,
  sessionId: string
): Promise<void> {
  if (!supabase || !userId || !sessionId) return;
  try {
    await supabase
      .from(AI_CHATS_TABLE)
      .delete()
      .eq('id', sessionId)
      .eq('user_id', userId);
  } catch {
    // ignore
  }
}

export function loadHomeworkFromStorage(): HomeworkItem[] {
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

export function saveHomeworkToStorage(items: HomeworkItem[]): void {
  try {
    window.localStorage.setItem(HOMEWORK_STORAGE_KEY, JSON.stringify(items));
    notifyDataUpdated();
  } catch {
    // ignore
  }
}

function computeAverageSummaryForAi(
  desiredAverage: number,
  subjects: Array<{
    name: string;
    q1: number | null;
    q2: number | null;
    q3: number | null;
    q4: number | null;
    yearGrade: number | null;
    targetGrade: number | null;
  }>,
  grades: GradeEntry[]
): {
  currentAverage: number | null;
  desiredAverage: number;
  diffToGoal: number | null;
  basis: string;
} {
  const yearVals = subjects
    .map((s) => s.yearGrade)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  if (yearVals.length > 0) {
    const currentAverage = Number(
      (yearVals.reduce((a, b) => a + b, 0) / yearVals.length).toFixed(2)
    );
    return {
      currentAverage,
      desiredAverage,
      diffToGoal: Number((currentAverage - desiredAverage).toFixed(2)),
      basis: 'по годовым оценкам предметов',
    };
  }

  const bySubject = new Map<string, number[]>();
  for (const g of grades) {
    if (typeof g.value !== 'number' || !Number.isFinite(g.value)) continue;
    const key =
      safeStr(g.subjectId).trim() ||
      safeStr(g.subjectName).trim().toLowerCase() ||
      'unknown';
    const arr = bySubject.get(key) ?? [];
    arr.push(clamp1to10(g.value));
    bySubject.set(key, arr);
  }

  const roundedSubjectAvgs: number[] = [];
  bySubject.forEach((vals) => {
    if (vals.length > 0) {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      roundedSubjectAvgs.push(roundRb1to10(avg));
    }
  });

  if (roundedSubjectAvgs.length > 0) {
    const currentAverage = Number(
      (
        roundedSubjectAvgs.reduce((a, b) => a + b, 0) / roundedSubjectAvgs.length
      ).toFixed(2)
    );
    return {
      currentAverage,
      desiredAverage,
      diffToGoal: Number((currentAverage - desiredAverage).toFixed(2)),
      basis: `по округлённым баллам ${roundedSubjectAvgs.length} предметов`,
    };
  }

  return {
    currentAverage: null,
    desiredAverage,
    diffToGoal: null,
    basis: 'оценок пока нет',
  };
}

function buildStudentContextText(): string {
  let subjectsSummary = 'Нет данных о предметах';
  let subjectNames: string[] = [];
  let desiredAverage = 8.0;
  let parsedSubjects: Array<{
    name: string;
    q1: number | null;
    q2: number | null;
    q3: number | null;
    q4: number | null;
    yearGrade: number | null;
    targetGrade: number | null;
  }> = [];

  try {
    const rawSubjects = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (rawSubjects) {
      const parsed = JSON.parse(rawSubjects) as {
        desiredAverage?: number;
        completedQuarters?: number[];
        lockedQuarters?: number[];
        yearCalculated?: boolean;
        subjects?: Array<{
          name?: string;
          q1?: number | null;
          q2?: number | null;
          q3?: number | null;
          q4?: number | null;
          yearGrade?: number | null;
          targetGrade?: number | null;
        }>;
      };
      if (
        typeof parsed.desiredAverage === 'number' &&
        Number.isFinite(parsed.desiredAverage)
      ) {
        desiredAverage = parsed.desiredAverage;
      }
      if (Array.isArray(parsed.subjects)) {
        parsedSubjects = parsed.subjects.map((s) => ({
          name: safeStr(s.name),
          q1: s.q1 ?? null,
          q2: s.q2 ?? null,
          q3: s.q3 ?? null,
          q4: s.q4 ?? null,
          yearGrade: s.yearGrade ?? null,
          targetGrade: s.targetGrade ?? null,
        }));
        subjectNames = parsedSubjects
          .map((s) => s.name.trim())
          .filter((n): n is string => Boolean(n));
        subjectsSummary = JSON.stringify({
          desiredAverage,
          completedQuarters: parsed.completedQuarters ?? [],
          lockedQuarters: parsed.lockedQuarters ?? [],
          yearCalculated: Boolean(parsed.yearCalculated),
          subjects: parsedSubjects,
        });
      }
    }
  } catch {
    // ignore
  }

  let fullGradesList: GradeEntry[] = [];
  let recentGrades: Array<{
    subjectName: string;
    value: number;
    workType: string;
    comment: string;
    date: string;
  }> = [];
  try {
    const rawGrades = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (rawGrades) {
      const parsed = JSON.parse(rawGrades) as GradeEntry[];
      if (Array.isArray(parsed)) {
        fullGradesList = parsed;
        recentGrades = parsed.slice(0, 25).map((g) => ({
          subjectName: safeStr(g.subjectName),
          value: Number(g.value) || 0,
          workType: safeStr(g.workType),
          comment: safeStr(g.comment),
          date: safeStr(g.date),
        }));
      }
    }
  } catch {
    // ignore
  }

  const avgStats = computeAverageSummaryForAi(
    desiredAverage,
    parsedSubjects,
    fullGradesList
  );

  let scheduleSummary = '{}';
  let saturdayEnabled = false;
  try {
    saturdayEnabled =
      window.localStorage.getItem(SATURDAY_ENABLED_STORAGE_KEY) === 'true';
    const rawSchedule = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
    if (rawSchedule) {
      scheduleSummary = rawSchedule;
    }
  } catch {
    // ignore
  }

  const homework = loadHomeworkFromStorage().filter((h) => !h.completed);

  return [
    `Сегодняшняя дата: ${getTodayIsoDate()}`,
    `СВОДКА ПО СРЕДНЕМУ БАЛЛУ: текущий СБ = ${avgStats.currentAverage !== null ? avgStats.currentAverage.toFixed(2) : 'нет данных'} (${avgStats.basis}), желаемый СБ = ${avgStats.desiredAverage.toFixed(1)}, разница к цели = ${avgStats.diffToGoal !== null ? (avgStats.diffToGoal >= 0 ? `+${avgStats.diffToGoal.toFixed(2)}` : avgStats.diffToGoal.toFixed(2)) : 'нет данных'}.`,
    `Суббота в расписании включена: ${saturdayEnabled ? 'да' : 'нет'}`,
    `Список предметов пользователя: ${subjectNames.join(', ') || 'стандартный набор РБ'}`,
    `Предметы, четверти и цели: ${subjectsSummary}`,
    `Последние оценки (10-балльная шкала РБ): ${JSON.stringify(recentGrades)}`,
    `Расписание уроков (слоты 1..8): ${scheduleSummary}`,
    `Активные домашние задания: ${JSON.stringify(homework)}`,
  ].join('\n');
}

function matchSubject(
  rawName: unknown,
  subjectsList: Array<{ id: string; name: string }>
): { id: string; name: string } {
  const clean = safeStr(rawName).trim();
  const lower = clean.toLowerCase();
  if (!clean) {
    return { id: 'subj-item', name: 'Предмет' };
  }

  const exact = subjectsList.find((s) => safeStr(s.name).toLowerCase() === lower);
  if (exact) return exact;

  const partial = subjectsList.find((s) => {
    const sLower = safeStr(s.name).toLowerCase();
    return sLower && (sLower.includes(lower) || lower.includes(sLower));
  });
  if (partial) return partial;

  return {
    id: `subj-${lower.replace(/[^a-zа-яё0-9]+/gi, '-') || 'item'}`,
    name: clean,
  };
}

function normalizeDayName(rawDay: unknown): string | null {
  const clean = safeStr(rawDay).trim().toLowerCase();
  const map: Record<string, string> = {
    пн: 'Понедельник',
    понедельник: 'Понедельник',
    вт: 'Вторник',
    вторник: 'Вторник',
    ср: 'Среда',
    среда: 'Среда',
    чт: 'Четверг',
    четверг: 'Четверг',
    пт: 'Пятница',
    пятница: 'Пятница',
    сб: 'Суббота',
    суббота: 'Суббота',
  };
  return map[clean] ?? null;
}

function isSaturdayEnabledForLesson(): boolean {
  try {
    return window.localStorage.getItem(SATURDAY_ENABLED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function readScheduleMapForLesson(): Record<string, unknown> {
  try {
    const rawSched = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
    if (!rawSched) return {};
    const parsed: unknown = JSON.parse(rawSched);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function resolveNextLessonDateForSubject(subjectName: string): string {
  const cleanSubject = safeStr(subjectName).trim().toLowerCase();
  const todayStr = getTodayIsoDate();
  if (!cleanSubject) return todayStr;

  const saturdayEnabled = isSaturdayEnabledForLesson();
  const scheduleObj = readScheduleMapForLesson();
  const activeDays = saturdayEnabled ? ALL_DAYS : BASE_DAYS;
  const lessonDaysJs = new Set<number>();

  for (const dayName of activeDays) {
    const jsDay = DAY_NAME_TO_JS_DAY[dayName];
    const slots = scheduleObj[dayName];
    if (typeof jsDay === 'number' && Array.isArray(slots)) {
      const hasSubject = slots.some((slot) => {
        if (typeof slot !== 'string') return false;
        const normalizedSlot = slot.trim().toLowerCase();
        if (!normalizedSlot) return false;
        return (
          normalizedSlot === cleanSubject ||
          normalizedSlot.includes(cleanSubject) ||
          cleanSubject.includes(normalizedSlot)
        );
      });
      if (hasSubject) {
        lessonDaysJs.add(jsDay);
      }
    }
  }

  if (lessonDaysJs.size === 0) {
    return todayStr;
  }

  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  for (let offset = 1; offset <= 14; offset += 1) {
    const candidate = new Date(start);
    candidate.setDate(start.getDate() + offset);
    if (lessonDaysJs.has(candidate.getDay())) {
      return formatIsoDate(candidate);
    }
  }

  return todayStr;
}

function normalizeLessonSlotArray(
  rawLessons: unknown,
  subjectsList: Array<{ id: string; name: string }>
): string[] {
  const arr = Array.isArray(rawLessons) ? rawLessons : [];
  return Array.from({ length: LESSONS_PER_DAY }, (_, idx) => {
    const title = safeStr(arr[idx]).trim();
    return title ? matchSubject(title, subjectsList).name : '';
  });
}

export function applyAiActions(actions: readonly ExtendedAiAction[]): string[] {
  const appliedLogs: string[] = [];
  if (!Array.isArray(actions) || actions.length === 0) return appliedLogs;

  let subjectsObj: {
    desiredAverage: number;
    completedQuarters: number[];
    lockedQuarters: number[];
    yearCalculated: boolean;
    subjects: Array<{
      id: string;
      name: string;
      q1: number | null;
      q2: number | null;
      q3: number | null;
      q4: number | null;
      yearGrade: number | null;
      targetGrade: number | null;
    }>;
  } = {
    desiredAverage: 8,
    completedQuarters: [],
    lockedQuarters: [],
    yearCalculated: false,
    subjects: [],
  };

  try {
    const raw = window.localStorage.getItem(SUBJECTS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        subjectsObj = {
          desiredAverage:
            typeof parsed.desiredAverage === 'number' ? parsed.desiredAverage : 8,
          completedQuarters: Array.isArray(parsed.completedQuarters)
            ? parsed.completedQuarters
            : [],
          lockedQuarters: Array.isArray(parsed.lockedQuarters)
            ? parsed.lockedQuarters
            : [],
          yearCalculated: Boolean(parsed.yearCalculated),
          subjects: Array.isArray(parsed.subjects) ? parsed.subjects : [],
        };
      }
    }
  } catch {
    // ignore
  }

  let gradesList: GradeEntry[] = [];
  try {
    const rawGrades = window.localStorage.getItem(GRADES_STORAGE_KEY);
    if (rawGrades) {
      const parsed = JSON.parse(rawGrades);
      if (Array.isArray(parsed)) gradesList = parsed;
    }
  } catch {
    // ignore
  }

  const scheduleObj: Record<string, string[]> = Object.fromEntries(
    ALL_DAYS.map((d) => [d, Array.from({ length: LESSONS_PER_DAY }, () => '')])
  );
  try {
    const rawSched = window.localStorage.getItem(SCHEDULE_STORAGE_KEY);
    if (rawSched) {
      const parsed = JSON.parse(rawSched) as Record<string, unknown>;
      for (const d of ALL_DAYS) {
        const list = parsed?.[d];
        scheduleObj[d] = Array.isArray(list)
          ? Array.from({ length: LESSONS_PER_DAY }, (_, i) =>
              typeof list[i] === 'string' ? list[i] : ''
            )
          : Array.from({ length: LESSONS_PER_DAY }, () => '');
      }
    }
  } catch {
    // ignore
  }

  let homeworkList = loadHomeworkFromStorage();
  let subjectsChanged = false;
  let gradesChanged = false;
  let homeworkChanged = false;
  let scheduleChanged = false;
  let saturdayChangedToTrue = false;

  for (const action of actions) {
    if (!action || typeof action !== 'object') continue;

    if (action.type === 'add_grade') {
      const val = clamp1to10(Number(action.value));
      const matched = matchSubject(action.subjectName, subjectsObj.subjects);
      const rawDate = safeStr(action.date).trim();
      const entry: GradeEntry = {
        id: `ai-grade-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        subjectId: matched.id,
        subjectName: matched.name,
        value: val,
        workType: normalizeWorkType(action.workType),
        comment: safeStr(action.comment).trim() || 'Добавлено через ИИ-чат',
        date: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getTodayIsoDate(),
        createdAt: Date.now(),
      };
      gradesList = [entry, ...gradesList];
      gradesChanged = true;
      appliedLogs.push(`Оценка ${val} по «${matched.name}» добавлена в журнал.`);
    }

    if (action.type === 'add_homework') {
      const matched = matchSubject(action.subjectName, subjectsObj.subjects);
      const rawDueDate = safeStr(action.dueDate).trim();
      const resolvedDueDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDueDate)
        ? rawDueDate
        : resolveNextLessonDateForSubject(matched.name);
      const taskText = safeStr(action.task).trim();
      const reasonText = safeStr(action.reason).trim();
      const item: HomeworkItem = {
        id: `ai-hw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        subjectName: matched.name,
        task: taskText,
        dueDate: resolvedDueDate,
        priority: normalizePriority(action.priority),
        reason: reasonText || undefined,
        completed: false,
        createdAt: Date.now(),
      };
      if (item.task) {
        homeworkList = [item, ...homeworkList];
        homeworkChanged = true;
        appliedLogs.push(
          `ДЗ по «${matched.name}» записано на ${item.dueDate}: ${item.task}.`
        );
      }
    }

    if (action.type === 'set_target_grade') {
      const target = clamp1to10(Number(action.targetGrade));
      const rawSubj = safeStr(action.subjectName).trim();
      if (rawSubj) {
        const matched = matchSubject(rawSubj, subjectsObj.subjects);
        subjectsObj.subjects = subjectsObj.subjects.map((s) =>
          s.id === matched.id || s.name === matched.name
            ? { ...s, targetGrade: target }
            : s
        );
        subjectsChanged = true;
        appliedLogs.push(`Цель по «${matched.name}» изменена на ${target}.`);
      } else {
        subjectsObj.desiredAverage = target;
        subjectsChanged = true;
        appliedLogs.push(`Желаемый средний балл обновлён до ${target}.`);
      }
    }

    if (action.type === 'set_schedule_lesson') {
      const dayName = normalizeDayName(action.day);
      const slotIdx = Number(action.lessonNumber) - 1;
      if (
        dayName &&
        Number.isInteger(slotIdx) &&
        slotIdx >= 0 &&
        slotIdx < LESSONS_PER_DAY
      ) {
        const subjTitle = safeStr(action.subjectName).trim();
        const matched = subjTitle
          ? matchSubject(subjTitle, subjectsObj.subjects).name
          : '';
        const currentDayArr =
          scheduleObj[dayName] ??
          Array.from({ length: LESSONS_PER_DAY }, () => '');
        currentDayArr[slotIdx] = matched;
        scheduleObj[dayName] = currentDayArr;
        scheduleChanged = true;

        if (dayName === 'Суббота' && matched) {
          saturdayChangedToTrue = true;
        }
        appliedLogs.push(
          matched
            ? `Расписание: ${dayName}, ${slotIdx + 1}-й урок → «${matched}».`
            : `Расписание: ${dayName}, ${slotIdx + 1}-й урок очищен.`
        );
      }
    }

    if (action.type === 'set_schedule_day') {
      const dayName = normalizeDayName(action.day);
      if (dayName) {
        const incomingSlots = normalizeLessonSlotArray(
          action.lessons,
          subjectsObj.subjects
        );
        const shouldClear = action.clearExisting !== false;
        const baseArr = shouldClear
          ? Array.from({ length: LESSONS_PER_DAY }, () => '')
          : [...(scheduleObj[dayName] ?? Array.from({ length: LESSONS_PER_DAY }, () => ''))];

        for (let i = 0; i < LESSONS_PER_DAY; i += 1) {
          if (shouldClear || incomingSlots[i]) {
            baseArr[i] = incomingSlots[i];
          }
        }

        scheduleObj[dayName] = baseArr;
        scheduleChanged = true;

        const filledCount = baseArr.filter(Boolean).length;
        if (dayName === 'Суббота' && filledCount > 0) {
          saturdayChangedToTrue = true;
        }

        appliedLogs.push(
          filledCount > 0
            ? `Расписание на ${dayName} заполнено (${filledCount} ${filledCount === 1 ? 'урок' : filledCount < 5 ? 'урока' : 'уроков'}).`
            : `Расписание на ${dayName} очищено.`
        );
      }
    }

    if (action.type === 'set_schedule_week') {
      const rawMap =
        action.schedule && typeof action.schedule === 'object'
          ? action.schedule
          : {};
      const shouldReplace = action.replaceWeek !== false;

      if (shouldReplace) {
        for (const d of ALL_DAYS) {
          scheduleObj[d] = Array.from({ length: LESSONS_PER_DAY }, () => '');
        }
      }

      let updatedDaysCount = 0;
      let totalFilledLessons = 0;

      for (const [rawDayKey, rawDayLessons] of Object.entries(rawMap)) {
        const dayName = normalizeDayName(rawDayKey);
        if (!dayName) continue;

        const normalizedSlots = normalizeLessonSlotArray(
          rawDayLessons,
          subjectsObj.subjects
        );
        const currentSlots = shouldReplace
          ? Array.from({ length: LESSONS_PER_DAY }, () => '')
          : [...(scheduleObj[dayName] ?? Array.from({ length: LESSONS_PER_DAY }, () => ''))];

        for (let i = 0; i < LESSONS_PER_DAY; i += 1) {
          if (shouldReplace || normalizedSlots[i]) {
            currentSlots[i] = normalizedSlots[i];
          }
        }

        scheduleObj[dayName] = currentSlots;
        scheduleChanged = true;
        updatedDaysCount += 1;

        const dayLessonsCount = currentSlots.filter(Boolean).length;
        totalFilledLessons += dayLessonsCount;
        if (dayName === 'Суббота' && dayLessonsCount > 0) {
          saturdayChangedToTrue = true;
        }
      }

      if (updatedDaysCount > 0) {
        appliedLogs.push(
          `Расписание обновлено: дней — ${updatedDaysCount}, заполнено уроков — ${totalFilledLessons}.`
        );
      }
    }
  }

  try {
    if (gradesChanged) {
      window.localStorage.setItem(GRADES_STORAGE_KEY, JSON.stringify(gradesList));
    }
    if (homeworkChanged) {
      window.localStorage.setItem(
        HOMEWORK_STORAGE_KEY,
        JSON.stringify(homeworkList)
      );
    }
    if (subjectsChanged) {
      window.localStorage.setItem(
        SUBJECTS_STORAGE_KEY,
        JSON.stringify(subjectsObj)
      );
    }
    if (scheduleChanged) {
      if (saturdayChangedToTrue) {
        window.localStorage.setItem(SATURDAY_ENABLED_STORAGE_KEY, 'true');
      }
      window.localStorage.setItem(
        SCHEDULE_STORAGE_KEY,
        JSON.stringify(scheduleObj)
      );
      window.dispatchEvent(new Event(SCHEDULE_HYDRATED_EVENT));
    }
  } catch {
    // ignore
  }

  if (gradesChanged || homeworkChanged || subjectsChanged || scheduleChanged) {
    notifyDataUpdated();
  }

  return appliedLogs;
}

function rescueReplyFromMalformedJson(raw: string): string | null {
  const keyMatch = raw.match(/"reply"\s*:\s*"/);
  if (!keyMatch || keyMatch.index === undefined) return null;

  const startIdx = keyMatch.index + keyMatch[0].length;
  let out = '';
  let escaping = false;

  for (let i = startIdx; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaping) {
      if (ch === 'n') out += '\n';
      else if (ch === 'r') out += '';
      else if (ch === 't') out += '  ';
      else out += ch;
      escaping = false;
      continue;
    }

    if (ch === '\\') {
      escaping = true;
      continue;
    }

    if (ch === '"') {
      const rest = raw.slice(i + 1).trimStart();
      if (rest.startsWith(',') || rest.startsWith('}')) {
        return out.trim();
      }
      out += '"';
      continue;
    }

    out += ch;
  }

  return out.trim() || null;
}

function rescueActionsFromMalformedJson(raw: string): ExtendedAiAction[] {
  const actionsIdx = raw.indexOf('"actions"');
  if (actionsIdx === -1) return [];
  const arrStart = raw.indexOf('[', actionsIdx);
  if (arrStart === -1) return [];

  let depth = 0;
  let inString = false;
  let escaping = false;

  for (let i = arrStart; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaping) {
        escaping = false;
      } else if (ch === '\\') {
        escaping = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        const slice = raw.slice(arrStart, i + 1);
        try {
          const parsed = JSON.parse(slice);
          return Array.isArray(parsed) ? (parsed as ExtendedAiAction[]) : [];
        } catch {
          return [];
        }
      }
    }
  }

  return [];
}

function extractJsonBlock(text: string): {
  reply: string;
  actions: ExtendedAiAction[];
  quiz: AiQuizPayload | null;
} {
  const trimmed = safeStr(text).trim();
  if (!trimmed) {
    return { reply: '', actions: [], quiz: null };
  }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? safeStr(fenceMatch[1]).trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate) as {
      reply?: unknown;
      actions?: unknown;
      quiz?: unknown;
    };
    if (parsed && typeof parsed === 'object') {
      const parsedReply = unescapeEscapedNewlines(safeStr(parsed.reply)).trim();
      const actions = Array.isArray(parsed.actions)
        ? (parsed.actions as ExtendedAiAction[])
        : [];
      const quiz = sanitizeQuiz(parsed.quiz);
      if (parsedReply || quiz || actions.length > 0) {
        return {
          reply:
            parsedReply ||
            (quiz
              ? 'Накидал тест — проверь себя и жми «Проверить».'
              : 'Готово, данные обновлены.'),
          actions,
          quiz,
        };
      }
    }
  } catch {
    // ignore
  }

  const rescuedReply = rescueReplyFromMalformedJson(candidate);
  const rescuedActions = rescueActionsFromMalformedJson(candidate);
  if (rescuedReply || rescuedActions.length > 0) {
    return {
      reply: rescuedReply || 'Готово, данные обновлены.',
      actions: rescuedActions,
      quiz: null,
    };
  }

  return {
    reply: unescapeEscapedNewlines(trimmed),
    actions: rescuedActions,
    quiz: null,
  };
}

function formatQuizForContext(quiz: AiQuizPayload): string {
  const qs = quiz.questions
    .map((q, idx) => {
      const opts = q.options
        .map((opt, oIdx) =>
          oIdx === q.correctIndex ? `[ВЕРНЫЙ ОТВЕТ] ${opt}` : opt
        )
        .join(' | ');
      const expl = q.explanation ? ` | Пояснение: ${q.explanation}` : '';
      return `Вопрос ${idx + 1}: "${q.question}" -> Варианты: ${opts}${expl}`;
    })
    .join('\n');

  return [
    `[КОНТЕКСТ ТЕСТА ИЗ ЭТОГО ЧАТА]`,
    `Название теста: "${quiz.title}"${quiz.subjectName ? ` (${quiz.subjectName})` : ''}`,
    qs,
    `[/КОНТЕКСТ ТЕСТА]`,
  ].join('\n');
}

function prepareChatHistoryForModel(history: readonly AiHistoryTurn[]): {
  memorySummary: string;
  recentTurns: Array<{ role: 'user' | 'assistant'; content: string }>;
} {
  if (!Array.isArray(history) || history.length === 0) {
    return { memorySummary: '', recentTurns: [] };
  }

  const recentCount = 10;
  const older =
    history.length > recentCount ? history.slice(0, -recentCount) : [];
  const recent = history.slice(-recentCount);

  let memorySummary = '';
  if (older.length > 0) {
    const lines = older.slice(-24).map((turn) => {
      const who = turn.role === 'user' ? 'Ученик' : 'Ассистент';
      const plain = safeStr(turn.text).replace(/\s+/g, ' ').trim();
      const shortText =
        plain.length > 130 ? `${plain.slice(0, 130).trim()}…` : plain;
      const quizTag = turn.quiz
        ? ` [тест: «${turn.quiz.title}», вопросов: ${turn.quiz.questions.length}]`
        : '';
      return `- ${who}: ${shortText}${quizTag}`;
    });
    memorySummary = `СЖАТАЯ ПАМЯТЬ РАННЕЙ ЧАСТИ БЕСЕДЫ:\n${lines.join('\n')}`;
  }

  const recentTurns = recent
    .map((turn) => {
      const base = safeStr(turn.text).trim();
      const quizDetails =
        turn.role === 'assistant' && turn.quiz
          ? `\n${formatQuizForContext(turn.quiz)}`
          : '';
      return {
        role: turn.role,
        content: `${base}${quizDetails}`.trim(),
      };
    })
    .filter((t) => Boolean(t.content));

  return { memorySummary, recentTurns };
}

function buildSystemInstruction(memorySummary = ''): string {
  const contextText = buildStudentContextText();
  const nameRule = 'Обращайся к ученику на «ты» по-дружески и по делу.';

  return [
    'Ты — ИИ-ассистент учебного приложения Priority для школьника (белорусская 10-балльная шкала).',
    nameRule,
    'ВСЕГДА опирайся на средний балл ученика (текущий СБ, желаемый СБ, разницу к цели и баллы по предметам/четвертям): учитывай их при расстановке приоритетов, разборе слабых тем, составлении планов подтягивания и комментариях к успехам/просадкам.',
    'Ты помнишь контекст этой беседы и все тесты, которые уже создавались в этом чате (вопросы, варианты, верные ответы и пояснения). Если ученик спрашивает, почему в тесте неправильно, просит разобрать конкретный вопрос или повторить тест — опирайся прямо на этот тест из истории.',
    'Ты видишь предметы, четверти, цели, оценки, расписание и домашку ученика.',
    'Твоя задача: разбирать параграфы и конспекты (в том числе по одному или нескольким прикреплённым фото страниц учебника или тетради), заполнять расписание уроков по фото или тексту (полностью на день или неделю), делать понятные выжимки, давать мини-тесты, подробно и понятно разбирать ошибки в тестах, расставлять приоритеты по баллам и целям, а также обновлять данные через actions.',
    'Если ученик прикрепил фото расписания (или нескольких дней/страниц): аккуратно распознай дни недели, номера уроков (1..8) и названия предметов, сопоставь их со списком предметов ученика (если предмет похож — используй точное название из списка предметов ученика) и заполни расписание через "set_schedule_week" или "set_schedule_day". Пустые слоты обозначай пустой строкой "". Если в расписании есть уроки в субботу — укажи "Суббота".',
    'Если ученик прикрепил фото параграфа, конспекта или задания (не расписания): аккуратно распознай текст и формулы со всех изображений по порядку, кратко и понятно перескажи суть по пунктам и предложи 2–3 вопроса для самопроверки (или выполни конкретную просьбу ученика по этим фото).',
    'ФОРМАТИРОВАНИЕ В "reply" (активно используй при объяснениях, разборах тестов и конспектах):',
    '- Крупные заголовки разделов делай через "## Заголовок" или "### Подзаголовок".',
    '- Важные слова и термины выделяй **жирным**, акценты — *курсивом*.',
    '- Перечисления и пошаговые разборы делай списками ("1. ...", "2. ..." или "- ...").',
    '- Правила, определения и важные выводы оформляй цитатами через "> ...".',
    'Когда создаёшь интерактивный тест (quiz), НЕ пиши шаблонные фразы вроде «Тест готов, выбирай варианты ниже и жми проверить ответы». Вместо этого каждый раз пиши 1 короткую, живую и разную реплику под контекст темы (например, подкинь лёгкую подколку, настрой на проверку или отметь, на чём стоит поймать себя в вопросах).',
    '- Код или шаблоны оформляй в блоках ```...```.',
    'Всегда отвечай СТРОГО в валидном JSON без лишнего текста вокруг, экранируя переносы строк как \\n и кавычки внутри строк как \\":',
    '{"reply":"ответ пользователю на русском","actions":[...]}',
    'Допустимые элементы в "actions":',
    'Если ученик не указал конкретную дату сдачи ДЗ, не выдумывай "dueDate" — опусти это поле, и приложение само подставит дату ближайшего урока по расписанию',
    '- {"type":"add_grade","subjectName":"...","value":8,"workType":"Тест / диктант","comment":"...","date":"YYYY-MM-DD"}',
    '- {"type":"add_homework","subjectName":"...","task":"...","priority":"high|medium|low","reason":"..."} (поле "dueDate":"YYYY-MM-DD" добавляй ТОЛЬКО если ученик явно назвал дату сдачи)',
    '- {"type":"set_target_grade","subjectName":"опционально","targetGrade":8}',
    '- {"type":"set_schedule_lesson","day":"Понедельник|Вторник|Среда|Четверг|Пятница|Суббота","lessonNumber":1,"subjectName":"..."}',
    '- {"type":"set_schedule_day","day":"Понедельник|Вторник|Среда|Четверг|Пятница|Суббота","lessons":["Урок 1","Урок 2","","",""],"clearExisting":true}',
    '- {"type":"set_schedule_week","replaceWeek":true,"schedule":{"Понедельник":["..."],"Вторник":["..."],"Среда":["..."],"Четверг":["..."],"Пятница":["..."],"Суббота":["..."]}}',
    '',
    'ВАЖНО: Если ученик просит тест, мини-тест или проверку знаний — ОБЯЗАТЕЛЬНО верни структурированный объект "quiz" в JSON, а в "reply" напиши только 1 короткую живую фразу (без шаблонов «Тест готов, выбирай варианты ниже и жми проверить ответы»), НЕ переписывай вопросы и варианты текстом в "reply":',
    '{"title":"Название теста","subjectName":"Предмет","questions":[{"id":"q1","question":"Вопрос?","options":["Вариант 1","Вариант 2","Вариант 3","Вариант 4"],"correctIndex":0,"explanation":"Короткое пояснение"}]}',
    'В "quiz": "correctIndex" — индекс правильного ответа (0, 1, 2...), "options" — массив из 2–4 строк.',
    memorySummary ? `${memorySummary}\n` : '',
    'КОНТЕКСТ УЧЕНИКА:',
    contextText,
  ]
    .filter(Boolean)
    .join('\n');
}

async function callCloudflareProvider(
  userMessage: string,
  history: readonly AiHistoryTurn[],
  systemInstruction: string
): Promise<string> {
  const accountId = safeStr(import.meta.env.VITE_CF_ACCOUNT_ID).trim();
  const apiToken = safeStr(import.meta.env.VITE_CF_API_TOKEN).trim();

  if (!accountId || !apiToken) {
    throw new Error(
      'Не заданы VITE_CF_ACCOUNT_ID или VITE_CF_API_TOKEN в .env.local.'
    );
  }

  const model =
    safeStr(import.meta.env.VITE_CF_AI_MODEL).trim() || DEFAULT_CF_MODEL;

  const { recentTurns } = prepareChatHistoryForModel(history);

  const messages = [
    { role: 'system', content: systemInstruction },
    ...recentTurns.map((msg) => ({
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: msg.content,
    })),
    { role: 'user', content: safeStr(userMessage) },
  ];

  const url = `/cf-ai/client/v4/accounts/${encodeURIComponent(
    accountId
  )}/ai/v1/chat/completions`;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiToken}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.4,
      max_tokens: 2200,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(
      `Ошибка Cloudflare Workers AI (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const data = (await response.json()) as {
    result?: {
      response?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    choices?: Array<{ message?: { content?: string } }>;
  };

  return safeStr(
    data.choices?.[0]?.message?.content ??
      data.result?.choices?.[0]?.message?.content ??
      data.result?.response
  ).trim();
}

async function callCohereProvider(
  userMessage: string,
  history: readonly AiHistoryTurn[],
  systemInstruction: string
): Promise<string> {
  const apiKey = safeStr(import.meta.env.VITE_COHERE_API_KEY).trim();
  if (!apiKey) {
    throw new Error('Не задан VITE_COHERE_API_KEY в .env.local.');
  }

  const model =
    safeStr(import.meta.env.VITE_COHERE_MODEL).trim() || DEFAULT_COHERE_MODEL;

  const { recentTurns } = prepareChatHistoryForModel(history);

  const messages = [
    { role: 'system', content: systemInstruction },
    ...recentTurns.map((msg) => ({
      role: msg.role === 'assistant' ? 'assistant' : 'user',
      content: msg.content,
    })),
    { role: 'user', content: safeStr(userMessage) },
  ];

  const response = await fetch(COHERE_CHAT_COMPLETIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      temperature: 0.4,
      max_tokens: 2200,
      response_format: { type: 'json_object' },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(
      `Ошибка Cohere API (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };

  return safeStr(data.choices?.[0]?.message?.content).trim();
}

async function callGeminiProvider(
  userMessage: string,
  history: readonly AiHistoryTurn[],
  systemInstruction: string,
  images: readonly AttachedImagePayload[] = []
): Promise<string> {
  const apiKey = safeStr(import.meta.env.VITE_GEMINI_API_KEY).trim();
  if (!apiKey) {
    throw new Error(
      'Для распознавания фото или работы через Google Gemini нужен VITE_GEMINI_API_KEY в .env.local.'
    );
  }

  const model =
    safeStr(import.meta.env.VITE_GEMINI_MODEL).trim() || DEFAULT_GEMINI_MODEL;

  const validImages = images.filter(
    (img) => Boolean(img && img.base64Data && img.mimeType)
  );

  const promptText =
    safeStr(userMessage).trim() ||
    (validImages.length > 1
      ? `Распознай текст со всех прикреплённых фото (${validImages.length} шт.) по порядку и сделай понятный краткий пересказ параграфа.`
      : 'Распознай текст с этого фото и сделай понятный краткий пересказ параграфа.');

  const userParts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [{ text: promptText }];

  for (const img of validImages) {
    userParts.push({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64Data,
      },
    });
  }

  const { recentTurns } = prepareChatHistoryForModel(history);

  const contents = [
    ...recentTurns.map((msg) => ({
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: msg.content }],
    })),
    {
      role: 'user',
      parts: userParts,
    },
  ];

  const url = `${GEMINI_API_BASE_URL}/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 2400,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(
      `Ошибка Gemini API (${response.status}): ${errText.slice(0, 200)}`
    );
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const parts = data.candidates?.[0]?.content?.parts ?? [];
  return parts
    .map((p) => safeStr(p.text))
    .join('\n')
    .trim();
}

function sanitizeQuiz(raw: unknown): AiQuizPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawQuestions = Array.isArray(obj.questions) ? obj.questions : [];
  const questions: AiQuizQuestion[] = [];

  rawQuestions.forEach((q, idx) => {
    if (!q || typeof q !== 'object') return;
    const qr = q as Record<string, unknown>;
    const questionText = safeStr(qr.question).trim();
    const rawOptions = Array.isArray(qr.options) ? qr.options : [];
    const options = rawOptions
      .map((opt) => safeStr(opt).trim())
      .filter(Boolean);

    if (!questionText || options.length < 2) return;

    const rawIdx = Number(qr.correctIndex);
    let correctIndex = 0;
    if (Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < options.length) {
      correctIndex = rawIdx;
    } else if (typeof qr.correctIndex === 'string') {
      const letterMap: Record<string, number> = {
        а: 0,
        a: 0,
        б: 1,
        b: 1,
        в: 2,
        c: 2,
        г: 3,
        d: 3,
      };
      const mapped = letterMap[qr.correctIndex.trim().toLowerCase()];
      if (typeof mapped === 'number' && mapped < options.length) {
        correctIndex = mapped;
      }
    }

    questions.push({
      id: safeStr(qr.id).trim() || `q-${idx + 1}`,
      question: questionText,
      options,
      correctIndex,
      explanation: safeStr(qr.explanation).trim() || undefined,
    });
  });

  if (questions.length === 0) return null;

  return {
    title: safeStr(obj.title).trim() || 'Интерактивный тест',
    subjectName: safeStr(obj.subjectName).trim() || undefined,
    questions,
  };
}

export async function sendAiMessage(
  userMessage: string,
  history: readonly AiHistoryTurn[],
  provider: AiProviderId = loadSelectedAiProvider(),
  images: readonly AttachedImagePayload[] = []
): Promise<{
  reply: string;
  appliedLogs: string[];
  usedProvider: AiProviderId;
  quiz?: AiQuizPayload | null;
}> {
  const { memorySummary } = prepareChatHistoryForModel(history);
  const systemInstruction = buildSystemInstruction(memorySummary);
  const hasImages = Array.isArray(images) && images.length > 0;
  const effectiveProvider: AiProviderId = hasImages ? 'gemini' : provider;

  const rawText =
    effectiveProvider === 'cloudflare'
      ? await callCloudflareProvider(userMessage, history, systemInstruction)
      : effectiveProvider === 'cohere'
        ? await callCohereProvider(userMessage, history, systemInstruction)
        : await callGeminiProvider(
            userMessage,
            history,
            systemInstruction,
            images
          );

  if (!rawText) {
    throw new Error('Модель вернула пустой ответ.');
  }

  const { reply, actions, quiz } = extractJsonBlock(rawText);
  const appliedLogs = applyAiActions(actions);
  return {
    reply,
    appliedLogs,
    usedProvider: effectiveProvider,
    quiz,
  };
}