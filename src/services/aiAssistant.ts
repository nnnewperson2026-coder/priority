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

const SUBJECTS_STORAGE_KEY = 'priority_subjects_rb_v1';
const GRADES_STORAGE_KEY = 'priority_grades_rb_v1';
const SCHEDULE_STORAGE_KEY = 'priority_schedule_rb_v1';
const SATURDAY_ENABLED_STORAGE_KEY = 'priority_schedule_saturday_v1';
export const HOMEWORK_STORAGE_KEY = 'priority_homework_rb_v1';
export const SELECTED_AI_PROVIDER_STORAGE_KEY = 'priority_ai_provider_v1';
export const FLASHCARDS_STORAGE_KEY = 'priority_flashcards_rb_v1';

const CHAT_SESSIONS_STORAGE_PREFIX = 'priority_ai_sessions_v1_';
const PENDING_CHAT_SYNC_PREFIX = 'priority_ai_pending_sync_v1_';
const AI_CHATS_TABLE = 'ai_chat_sessions';
const FLASHCARDS_TABLE = 'flashcards';
const HOMEWORK_TABLE = 'homework';
const USER_PROFILES_TABLE = 'user_profiles';
const PENDING_HOMEWORK_SYNC_PREFIX = 'priority_hw_pending_sync_v1_';
const PENDING_FLASHCARD_SYNC_PREFIX = 'priority_fc_pending_sync_v1_';
const DELETED_HOMEWORK_IDS_PREFIX = 'priority_hw_deleted_ids_v1_';
const DELETED_FLASHCARD_IDS_PREFIX = 'priority_fc_deleted_ids_v1_';

const DATA_SYNC_EVENT = 'priority:data-updated';
const SCHEDULE_HYDRATED_EVENT = 'priority:schedule-hydrated';

const MAX_STORED_MESSAGE_CHARS = 12000;
const MAX_STORED_SESSIONS = 30;
const FALLBACK_STORED_SESSIONS = 15;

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

function safeStr(val: unknown): string {
  return typeof val === 'string' ? val : '';
}

function isProviderId(val: unknown): val is AiProviderId {
  return val === 'cloudflare' || val === 'cohere' || val === 'gemini';
}

function notifyDataUpdated(): void {
  try {
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  } catch {
    // ignore
  }
}

function resolveCurrentUserId(explicitUserId?: string | null): string | null {
  if (explicitUserId && explicitUserId.trim()) return explicitUserId.trim();
  try {
    const raw = window.localStorage.getItem('priority_active_user_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as { id?: unknown };
      if (typeof parsed.id === 'string' && parsed.id.trim()) {
        return parsed.id.trim();
      }
    }
  } catch {
    // ignore
  }
  return null;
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
    try {
      const { data, error } = await supabase.auth.getSession();
      if (!error && data.session?.user?.id) {
        return data.session.user.id;
      }
    } catch {
      // ignore
    }
  }
  return fallbackUserId?.trim() || resolveCurrentUserId(null);
}

export async function syncScheduleToSupabase(
  scheduleMap: Record<string, string[]>,
  saturdayEnabled: boolean,
  explicitUserId?: string | null
): Promise<boolean> {
  if (!supabase) return false;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) return false;

  try {
    const { data: existingRow } = await supabase
      .from(USER_PROFILES_TABLE)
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

    const nextAppState: Record<string, unknown> = {
      ...currentAppState,
      [SCHEDULE_STORAGE_KEY]: JSON.stringify(scheduleMap),
      [SATURDAY_ENABLED_STORAGE_KEY]: String(saturdayEnabled),
    };

    const { error } = await supabase.from(USER_PROFILES_TABLE).upsert(
      {
        user_id: uid,
        app_state: nextAppState,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );

    return !error;
  } catch {
    return false;
  }
}

function readIdSet(key: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string' && Boolean(x))
        : []
    );
  } catch {
    return new Set();
  }
}

function writeIdSet(key: string, ids: Set<string>): void {
  try {
    if (ids.size === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(Array.from(ids)));
  } catch {
    // ignore
  }
}

function getPendingHomeworkSyncKey(userId?: string | null): string {
  return `${PENDING_HOMEWORK_SYNC_PREFIX}${userId || 'guest'}`;
}

function getPendingFlashcardSyncKey(userId?: string | null): string {
  return `${PENDING_FLASHCARD_SYNC_PREFIX}${userId || 'guest'}`;
}

function getDeletedHomeworkIdsKey(userId?: string | null): string {
  return `${DELETED_HOMEWORK_IDS_PREFIX}${userId || 'guest'}`;
}

function getDeletedFlashcardIdsKey(userId?: string | null): string {
  return `${DELETED_FLASHCARD_IDS_PREFIX}${userId || 'guest'}`;
}

function mapRemoteHomeworkRow(row: unknown): HomeworkItem | null {
  if (!row || typeof row !== 'object') return null;
  const r = row as Record<string, unknown>;
  const id = safeStr(r.id).trim();
  const task = safeStr(r.task).trim();
  if (!id || !task) return null;

  const parsedTime =
    typeof r.created_at === 'string' ? Date.parse(r.created_at) : NaN;
  const cleanReason = safeStr(r.reason).trim();

  const item: HomeworkItem = {
    id,
    subjectName: safeStr(r.subject_name).trim() || 'Предмет',
    task,
    dueDate: safeStr(r.due_date).trim() || getTodayIsoDate(),
    priority: normalizePriority(r.priority),
    completed: Boolean(r.completed),
    createdAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
  };

  if (cleanReason) {
    item.reason = cleanReason;
  }

  return item;
}

export async function upsertHomeworkToSupabase(
  item: HomeworkItem,
  explicitUserId?: string | null
): Promise<boolean> {
  if (!item.id) return false;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) {
    const guestPending = readIdSet(getPendingHomeworkSyncKey(null));
    guestPending.add(item.id);
    writeIdSet(getPendingHomeworkSyncKey(null), guestPending);
    return false;
  }

  const deletedKey = getDeletedHomeworkIdsKey(uid);
  const deleted = readIdSet(deletedKey);
  deleted.delete(item.id);
  writeIdSet(deletedKey, deleted);

  const pendingKey = getPendingHomeworkSyncKey(uid);
  const pending = readIdSet(pendingKey);

  if (!supabase) {
    pending.add(item.id);
    writeIdSet(pendingKey, pending);
    return false;
  }

  try {
    const { error } = await supabase.from(HOMEWORK_TABLE).upsert(
      {
        id: item.id,
        user_id: uid,
        subject_name: item.subjectName,
        task: item.task,
        due_date: item.dueDate,
        priority: item.priority,
        reason: item.reason ?? null,
        completed: Boolean(item.completed),
        created_at: new Date(item.createdAt || Date.now()).toISOString(),
      },
      { onConflict: 'id' }
    );

    if (error) {
      pending.add(item.id);
      writeIdSet(pendingKey, pending);
      return false;
    }

    pending.delete(item.id);
    writeIdSet(pendingKey, pending);
    return true;
  } catch {
    pending.add(item.id);
    writeIdSet(pendingKey, pending);
    return false;
  }
}

export async function deleteHomeworkFromSupabase(
  homeworkId: string,
  explicitUserId?: string | null
): Promise<boolean> {
  if (!homeworkId) return false;
  const uid = await resolveSupabaseUserId(explicitUserId);

  const targetKey = uid || 'guest';
  const deletedKey = getDeletedHomeworkIdsKey(targetKey);
  const deleted = readIdSet(deletedKey);
  deleted.add(homeworkId);
  writeIdSet(deletedKey, deleted);

  const pendingKey = getPendingHomeworkSyncKey(targetKey);
  const pending = readIdSet(pendingKey);
  pending.delete(homeworkId);
  writeIdSet(pendingKey, pending);

  if (!supabase || !uid) return false;

  try {
    const { error } = await supabase
      .from(HOMEWORK_TABLE)
      .delete()
      .eq('id', homeworkId)
      .eq('user_id', uid);

    if (!error) {
      deleted.delete(homeworkId);
      writeIdSet(deletedKey, deleted);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function syncHomeworkWithSupabase(
  localItems: readonly HomeworkItem[] = loadHomeworkFromStorage(),
  explicitUserId?: string | null
): Promise<HomeworkItem[]> {
  const normalizedLocal = [...localItems].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );

  if (!supabase) return normalizedLocal;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) return normalizedLocal;

  const deletedKey = getDeletedHomeworkIdsKey(uid);
  const deletedIds = readIdSet(deletedKey);
  const guestDeleted = readIdSet(getDeletedHomeworkIdsKey(null));
  for (const id of guestDeleted) {
    deletedIds.add(id);
    guestDeleted.delete(id);
  }
  writeIdSet(getDeletedHomeworkIdsKey(null), guestDeleted);

  for (const delId of Array.from(deletedIds)) {
    const { error } = await supabase
      .from(HOMEWORK_TABLE)
      .delete()
      .eq('id', delId)
      .eq('user_id', uid);
    if (!error) {
      deletedIds.delete(delId);
    }
  }
  writeIdSet(deletedKey, deletedIds);

  const pendingKey = getPendingHomeworkSyncKey(uid);
  const pendingIds = readIdSet(pendingKey);
  const guestPending = readIdSet(getPendingHomeworkSyncKey(null));
  for (const id of guestPending) {
    if (!deletedIds.has(id)) {
      pendingIds.add(id);
    }
    guestPending.delete(id);
  }
  writeIdSet(getPendingHomeworkSyncKey(null), guestPending);

  try {
    const { data, error } = await supabase
      .from(HOMEWORK_TABLE)
      .select(
        'id, subject_name, task, due_date, priority, reason, completed, created_at'
      )
      .eq('user_id', uid)
      .order('created_at', { ascending: false });

    if (error) {
      return normalizedLocal.filter((x) => !deletedIds.has(x.id));
    }

    const remoteItems: HomeworkItem[] = (Array.isArray(data) ? data : [])
      .map(mapRemoteHomeworkRow)
      .filter((x): x is HomeworkItem => x !== null && !deletedIds.has(x.id));

    const mergedMap = new Map<string, HomeworkItem>();
    for (const rem of remoteItems) {
      mergedMap.set(rem.id, rem);
    }

    for (const loc of normalizedLocal) {
      if (deletedIds.has(loc.id)) continue;
      if (!mergedMap.has(loc.id)) {
        mergedMap.set(loc.id, loc);
        void upsertHomeworkToSupabase(loc, uid);
      } else if (pendingIds.has(loc.id)) {
        mergedMap.set(loc.id, loc);
      }
    }

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
    );

    try {
      window.localStorage.setItem(HOMEWORK_STORAGE_KEY, JSON.stringify(merged));
      notifyDataUpdated();
    } catch {
      // ignore
    }

    for (const item of merged) {
      if (pendingIds.has(item.id)) {
        void upsertHomeworkToSupabase(item, uid);
      }
    }

    return merged;
  } catch {
    return normalizedLocal.filter((x) => !deletedIds.has(x.id));
  }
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

export async function upsertFlashcardToSupabase(
  card: FlashcardItem,
  explicitUserId?: string | null
): Promise<boolean> {
  if (!card.id) return false;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) {
    const guestPending = readIdSet(getPendingFlashcardSyncKey(null));
    guestPending.add(card.id);
    writeIdSet(getPendingFlashcardSyncKey(null), guestPending);
    return false;
  }

  const deletedKey = getDeletedFlashcardIdsKey(uid);
  const deleted = readIdSet(deletedKey);
  deleted.delete(card.id);
  writeIdSet(deletedKey, deleted);

  const pendingKey = getPendingFlashcardSyncKey(uid);
  const pending = readIdSet(pendingKey);

  if (!supabase) {
    pending.add(card.id);
    writeIdSet(pendingKey, pending);
    return false;
  }

  try {
    const { error } = await supabase.from(FLASHCARDS_TABLE).upsert(
      {
        id: card.id,
        user_id: uid,
        front: card.front,
        back: card.back,
        subject_name: card.subjectName || 'Общее',
        source: card.source || 'manual',
        needs_review: Boolean(card.needsReview),
        created_at: new Date(card.createdAt || Date.now()).toISOString(),
      },
      { onConflict: 'id' }
    );

    if (error) {
      pending.add(card.id);
      writeIdSet(pendingKey, pending);
      return false;
    }

    pending.delete(card.id);
    writeIdSet(pendingKey, pending);
    return true;
  } catch {
    pending.add(card.id);
    writeIdSet(pendingKey, pending);
    return false;
  }
}

export async function deleteFlashcardFromSupabase(
  cardId: string,
  explicitUserId?: string | null
): Promise<boolean> {
  if (!cardId) return false;
  const uid = await resolveSupabaseUserId(explicitUserId);

  const targetKey = uid || 'guest';
  const deletedKey = getDeletedFlashcardIdsKey(targetKey);
  const deleted = readIdSet(deletedKey);
  deleted.add(cardId);
  writeIdSet(deletedKey, deleted);

  const pendingKey = getPendingFlashcardSyncKey(targetKey);
  const pending = readIdSet(pendingKey);
  pending.delete(cardId);
  writeIdSet(pendingKey, pending);

  if (!supabase || !uid) return false;

  try {
    const { error } = await supabase
      .from(FLASHCARDS_TABLE)
      .delete()
      .eq('id', cardId)
      .eq('user_id', uid);

    if (!error) {
      deleted.delete(cardId);
      writeIdSet(deletedKey, deleted);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function syncFlashcardsWithSupabase(
  localCards: readonly FlashcardItem[] = loadFlashcardsFromStorage(),
  explicitUserId?: string | null
): Promise<FlashcardItem[]> {
  const normalizedLocal = [...localCards].sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );

  if (!supabase) return normalizedLocal;
  const uid = await resolveSupabaseUserId(explicitUserId);
  if (!uid) return normalizedLocal;

  const deletedKey = getDeletedFlashcardIdsKey(uid);
  const deletedIds = readIdSet(deletedKey);
  const guestDeleted = readIdSet(getDeletedFlashcardIdsKey(null));
  for (const id of guestDeleted) {
    deletedIds.add(id);
    guestDeleted.delete(id);
  }
  writeIdSet(getDeletedFlashcardIdsKey(null), guestDeleted);

  for (const delId of Array.from(deletedIds)) {
    const { error } = await supabase
      .from(FLASHCARDS_TABLE)
      .delete()
      .eq('id', delId)
      .eq('user_id', uid);
    if (!error) {
      deletedIds.delete(delId);
    }
  }
  writeIdSet(deletedKey, deletedIds);

  const pendingKey = getPendingFlashcardSyncKey(uid);
  const pendingIds = readIdSet(pendingKey);
  const guestPending = readIdSet(getPendingFlashcardSyncKey(null));
  for (const id of guestPending) {
    if (!deletedIds.has(id)) {
      pendingIds.add(id);
    }
    guestPending.delete(id);
  }
  writeIdSet(getPendingFlashcardSyncKey(null), guestPending);

  try {
    const { data, error } = await supabase
      .from(FLASHCARDS_TABLE)
      .select(
        'id, front, back, subject_name, source, needs_review, created_at'
      )
      .eq('user_id', uid)
      .order('created_at', { ascending: false });

    if (error) {
      return normalizedLocal.filter((c) => !deletedIds.has(c.id));
    }

    const remoteCards: FlashcardItem[] = (Array.isArray(data) ? data : [])
      .map((row) => {
        const r = row as Record<string, unknown>;
        const id = safeStr(r.id).trim();
        const front = safeStr(r.front).trim();
        const back = safeStr(r.back).trim();
        if (!id || !front || !back || deletedIds.has(id)) return null;
        const parsedTime =
          typeof r.created_at === 'string' ? Date.parse(r.created_at) : NaN;
        return {
          id,
          front,
          back,
          subjectName: safeStr(r.subject_name).trim() || 'Общее',
          source: r.source === 'quiz' ? 'quiz' : 'manual',
          needsReview:
            typeof r.needs_review === 'boolean' ? r.needs_review : true,
          createdAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
        } satisfies FlashcardItem;
      })
      .filter((x): x is FlashcardItem => Boolean(x));

    const mergedMap = new Map<string, FlashcardItem>();
    for (const rem of remoteCards) {
      mergedMap.set(rem.id, rem);
    }
    for (const loc of normalizedLocal) {
      if (deletedIds.has(loc.id)) continue;
      if (!mergedMap.has(loc.id)) {
        mergedMap.set(loc.id, loc);
        void upsertFlashcardToSupabase(loc, uid);
      } else if (pendingIds.has(loc.id)) {
        mergedMap.set(loc.id, loc);
      }
    }

    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
    );

    try {
      window.localStorage.setItem(
        FLASHCARDS_STORAGE_KEY,
        JSON.stringify(merged)
      );
      notifyDataUpdated();
    } catch {
      // ignore
    }

    for (const card of merged) {
      if (pendingIds.has(card.id)) {
        void upsertFlashcardToSupabase(card, uid);
      }
    }

    return merged;
  } catch {
    return normalizedLocal.filter((c) => !deletedIds.has(c.id));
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
  for (const card of created) {
    void upsertFlashcardToSupabase(card);
  }
  return created;
}

export function isPersistableChatSession(session: AiChatSession): boolean {
  const cleanTitle = safeStr(session.title).trim();
  if (!cleanTitle || cleanTitle === 'Новый чат') {
    return false;
  }
  const hasRealUserMessage = session.messages.some(
    (m) => m.role === 'user' && safeStr(m.text).trim().length > 0
  );
  return hasRealUserMessage;
}

export function sanitizeChatTitle(rawTitle: unknown): string {
  const cleaned = safeStr(rawTitle)
    .replace(/[`*_#=!~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.toLowerCase() === 'новый чат') {
    return '';
  }
  return cleaned.length > 42 ? `${cleaned.slice(0, 42).trim()}…` : cleaned;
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
    text: 'Закинь фото расписания или страниц параграфа, напиши оценки, ДЗ, попроси изменить расписание, сделать карточки или мини-тест.',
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
  if (!clean) return 'Новый чат';
  return clean.length > 36 ? `${clean.slice(0, 36).trim()}…` : clean;
}

function getSessionStorageKey(userId?: string | null): string {
  return `${CHAT_SESSIONS_STORAGE_PREFIX}${userId || 'guest'}`;
}

function getPendingSyncKey(userId?: string | null): string {
  return `${PENDING_CHAT_SYNC_PREFIX}${userId || 'guest'}`;
}

function loadPendingSyncIds(userId?: string | null): Set<string> {
  return readIdSet(getPendingSyncKey(userId));
}

function savePendingSyncIds(
  userId: string | null | undefined,
  ids: Set<string>
): void {
  writeIdSet(getPendingSyncKey(userId), ids);
}

export function compactMessagesForStorage(
  messages: readonly AiChatMessageItem[]
): AiChatMessageItem[] {
  return messages.map((m) => {
    const rawText = safeStr(m.text);
    const trimmedText =
      rawText.length > MAX_STORED_MESSAGE_CHARS
        ? `${rawText.slice(0, MAX_STORED_MESSAGE_CHARS).trim()}…`
        : rawText;

    const compactImages = Array.isArray(m.images)
      ? m.images
          .map((img) => {
            if (!img || typeof img !== 'object') return null;
            const previewUrl = safeStr(img.previewUrl);
            const fileName = safeStr(img.fileName).trim() || undefined;
            if (previewUrl.startsWith('data:')) {
              return fileName ? { previewUrl: '', fileName } : null;
            }
            return previewUrl || fileName
              ? { previewUrl, fileName }
              : null;
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x))
      : undefined;

    return {
      ...m,
      text: trimmedText,
      images:
        compactImages && compactImages.length > 0 ? compactImages : undefined,
    };
  });
}

export function compactSessionForStorage(session: AiChatSession): AiChatSession {
  const compactedMessages = compactMessagesForStorage(session.messages);
  const rawTitle = safeStr(session.title).trim();
  const hasUserMsg = compactedMessages.some(
    (m) => m.role === 'user' && safeStr(m.text).trim().length > 0
  );
  const resolvedTitle =
    rawTitle && rawTitle !== 'Новый чат'
      ? rawTitle
      : hasUserMsg
        ? deriveChatTitleFromMessages(compactedMessages)
        : 'Новый чат';

  return {
    ...session,
    title: resolvedTitle,
    messages: compactedMessages,
  };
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
            const fileName = safeStr(imgObj.fileName).trim() || undefined;
            if (!previewUrl && !fileName) return null;
            return {
              previewUrl: previewUrl.startsWith('data:') ? '' : previewUrl,
              fileName,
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
    const candidate = compactSessionForStorage({
      id,
      title: rawTitle || 'Новый чат',
      provider,
      messages,
      updatedAt,
    });
    if (!isPersistableChatSession(candidate)) continue;
    list.push(candidate);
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
  const compacted = [...sessions]
    .map(compactSessionForStorage)
    .filter(isPersistableChatSession)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_STORED_SESSIONS);

  try {
    window.localStorage.setItem(
      getSessionStorageKey(userId),
      JSON.stringify(compacted)
    );
  } catch {
    try {
      window.localStorage.setItem(
        getSessionStorageKey(userId),
        JSON.stringify(compacted.slice(0, FALLBACK_STORED_SESSIONS))
      );
    } catch {
      // ignore
    }
  }
}

export async function upsertAiChatSessionToSupabase(
  userId: string | null | undefined,
  session: AiChatSession
): Promise<boolean> {
  const compact = compactSessionForStorage(session);
  if (!isPersistableChatSession(compact)) return false;
  const uid = await resolveSupabaseUserId(userId);
  if (!supabase || !uid || !compact.id) return false;

  const pending = loadPendingSyncIds(uid);

  try {
    const { error } = await supabase.from(AI_CHATS_TABLE).upsert(
      {
        id: compact.id,
        user_id: uid,
        title: compact.title,
        provider: compact.provider,
        messages: compact.messages,
        updated_at: new Date(compact.updatedAt).toISOString(),
      },
      { onConflict: 'id' }
    );

    if (error) {
      pending.add(compact.id);
      savePendingSyncIds(uid, pending);
      return false;
    }

    pending.delete(compact.id);
    savePendingSyncIds(uid, pending);
    return true;
  } catch {
    pending.add(compact.id);
    savePendingSyncIds(uid, pending);
    return false;
  }
}

export async function deleteAiChatSessionFromSupabase(
  userId: string | null | undefined,
  sessionId: string
): Promise<boolean> {
  if (!sessionId) return false;
  const uid = await resolveSupabaseUserId(userId);
  if (!uid) return false;

  const pending = loadPendingSyncIds(uid);
  pending.delete(sessionId);
  savePendingSyncIds(uid, pending);

  if (!supabase) return false;

  try {
    const { error } = await supabase
      .from(AI_CHATS_TABLE)
      .delete()
      .eq('id', sessionId)
      .eq('user_id', uid);

    return !error;
  } catch {
    return false;
  }
}

export async function syncAiChatSessions(
  userId: string | null | undefined,
  localSessions: readonly AiChatSession[]
): Promise<AiChatSession[]> {
  const uid = await resolveSupabaseUserId(userId);
  const normalizedLocal = [...localSessions]
    .map(compactSessionForStorage)
    .filter(isPersistableChatSession)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  saveLocalAiChatSessions(uid, normalizedLocal);

  if (!supabase || !uid) {
    return normalizedLocal;
  }

  try {
    const { data, error } = await supabase
      .from(AI_CHATS_TABLE)
      .select('id, title, provider, messages, updated_at')
      .eq('user_id', uid)
      .order('updated_at', { ascending: false });

    if (error) {
      return normalizedLocal;
    }

    const remoteSessions: AiChatSession[] = (Array.isArray(data) ? data : [])
      .map((row) => {
        const r = row as Record<string, unknown>;
        const id = safeStr(r.id).trim();
        if (!id) return null;
        const msgs = sanitizeMessages(r.messages);
        const parsedTime =
          typeof r.updated_at === 'string' ? Date.parse(r.updated_at) : NaN;
        const candidate = compactSessionForStorage({
          id,
          title: safeStr(r.title).trim() || 'Новый чат',
          provider: isProviderId(r.provider)
            ? r.provider
            : loadSelectedAiProvider(),
          messages: msgs,
          updatedAt: Number.isFinite(parsedTime) ? parsedTime : Date.now(),
        });
        return isPersistableChatSession(candidate) ? candidate : null;
      })
      .filter((x): x is AiChatSession => Boolean(x));

    const pending = loadPendingSyncIds(uid);
    const mergedById = new Map<string, AiChatSession>();

    for (const rem of remoteSessions) {
      mergedById.set(rem.id, rem);
    }

    for (const loc of normalizedLocal) {
      const rem = mergedById.get(loc.id);
      if (!rem) {
        mergedById.set(loc.id, loc);
      } else if (loc.updatedAt > rem.updatedAt) {
        mergedById.set(loc.id, loc);
      } else if (
        loc.updatedAt === rem.updatedAt &&
        loc.messages.length > rem.messages.length
      ) {
        mergedById.set(loc.id, loc);
      }
    }

    const merged = Array.from(mergedById.values()).sort(
      (a, b) => b.updatedAt - a.updatedAt
    );
    saveLocalAiChatSessions(uid, merged);

    for (const item of merged) {
      const rem = remoteSessions.find((x) => x.id === item.id);
      const needsPush =
        pending.has(item.id) ||
        !rem ||
        item.updatedAt > rem.updatedAt ||
        item.messages.length > rem.messages.length;

      if (needsPush) {
        void upsertAiChatSessionToSupabase(uid, item);
      }
    }

    return merged;
  } catch {
    return normalizedLocal;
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
  const existingFlashcardsCount = loadFlashcardsFromStorage().length;

  return [
    `Сегодняшняя дата: ${getTodayIsoDate()}`,
    `СВОДКА ПО СРЕДНЕМУ БАЛЛУ: текущий СБ = ${avgStats.currentAverage !== null ? avgStats.currentAverage.toFixed(2) : 'нет данных'} (${avgStats.basis}), желаемый СБ = ${avgStats.desiredAverage.toFixed(1)}, разница к цели = ${avgStats.diffToGoal !== null ? (avgStats.diffToGoal >= 0 ? `+${avgStats.diffToGoal.toFixed(2)}` : avgStats.diffToGoal.toFixed(2)) : 'нет данных'}.`,
    `Суббота в расписании включена: ${saturdayEnabled ? 'да' : 'нет'}`,
    `Карточек сейчас в базе: ${existingFlashcardsCount}`,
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

function formatDayDiffSummary(
  dayName: string,
  beforeSlots: readonly string[],
  afterSlots: readonly string[]
): string {
  const changes: string[] = [];
  for (let i = 0; i < LESSONS_PER_DAY; i += 1) {
    const prevVal = safeStr(beforeSlots[i]).trim();
    const nextVal = safeStr(afterSlots[i]).trim();
    if (prevVal !== nextVal) {
      if (prevVal && nextVal) {
        changes.push(`${i + 1}-й: ${prevVal} → ${nextVal}`);
      } else if (!prevVal && nextVal) {
        changes.push(`${i + 1}-й: пусто → ${nextVal}`);
      } else if (prevVal && !nextVal) {
        changes.push(`${i + 1}-й: ${prevVal} → очищено`);
      }
    }
  }
  if (changes.length === 0) {
    return `Расписание на ${dayName} без изменений.`;
  }
  return `Расписание (${dayName}): ${changes.join(', ')}.`;
}

export function applyAiActions(actions: readonly AiAction[]): {
  appliedLogs: string[];
  scheduleChanged: boolean;
  scheduleMap: Record<string, string[]>;
  saturdayEnabled: boolean;
} {
  const appliedLogs: string[] = [];
  let saturdayEnabled = isSaturdayEnabledForLesson();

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

  if (!Array.isArray(actions) || actions.length === 0) {
    return {
      appliedLogs,
      scheduleChanged: false,
      scheduleMap: scheduleObj,
      saturdayEnabled,
    };
  }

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

  let homeworkList = loadHomeworkFromStorage();
  const addedHomeworkItems: HomeworkItem[] = [];
  let subjectsChanged = false;
  let gradesChanged = false;
  let homeworkChanged = false;
  let scheduleChanged = false;

  for (const action of actions) {
    if (!action || typeof action !== 'object') continue;

    if (action.type === 'add_flashcards') {
      const defaultSubj = safeStr(action.subjectName).trim();
      const rawCards: unknown[] = Array.isArray(action.cards)
        ? action.cards
        : [];
      type PreparedFlashcard = {
        front: string;
        back: string;
        subjectName: string;
        source: 'manual';
        needsReview: boolean;
      };

      const prepared: PreparedFlashcard[] = rawCards
        .map((c: unknown): PreparedFlashcard | null => {
          if (!c || typeof c !== 'object') return null;
          const rec = c as Record<string, unknown>;
          const front = safeStr(rec.front).trim();
          const back = safeStr(rec.back).trim();
          if (!front || !back) return null;
          const chosenSubj =
            safeStr(rec.subjectName).trim() || defaultSubj || 'Общее';
          const matchedSubj =
            chosenSubj !== 'Общее'
              ? matchSubject(chosenSubj, subjectsObj.subjects).name
              : 'Общее';
          return {
            front,
            back,
            subjectName: matchedSubj,
            source: 'manual',
            needsReview: true,
          };
        })
        .filter((x: PreparedFlashcard | null): x is PreparedFlashcard =>
          x !== null
        );

      if (prepared.length > 0) {
        const added = addFlashcardsBatch(prepared);
        appliedLogs.push(
          `Создано карточек: ${added.length} (${added[0]?.subjectName || 'Общее'}).`
        );
      }
    }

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
        addedHomeworkItems.push(item);
        homeworkChanged = true;
        appliedLogs.push(
          `ДЗ / напоминание по «${matched.name}» записано на ${item.dueDate}: ${item.task}.`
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
        const currentDayArr = [
          ...(scheduleObj[dayName] ??
            Array.from({ length: LESSONS_PER_DAY }, () => '')),
        ];
        const prevLesson = safeStr(currentDayArr[slotIdx]).trim();
        currentDayArr[slotIdx] = matched;
        scheduleObj[dayName] = currentDayArr;
        scheduleChanged = true;

        if (dayName === 'Суббота' && matched) {
          saturdayEnabled = true;
        }

        if (matched && prevLesson && prevLesson !== matched) {
          appliedLogs.push(
            `Расписание: ${dayName}, ${slotIdx + 1}-й урок изменён (${prevLesson} → ${matched}).`
          );
        } else if (matched) {
          appliedLogs.push(
            `Расписание: ${dayName}, ${slotIdx + 1}-й урок → «${matched}».`
          );
        } else if (prevLesson) {
          appliedLogs.push(
            `Расписание: ${dayName}, ${slotIdx + 1}-й урок очищен (было «${prevLesson}»).`
          );
        } else {
          appliedLogs.push(`Расписание: ${dayName}, ${slotIdx + 1}-й урок очищен.`);
        }
      }
    }

    if (action.type === 'set_schedule_day') {
      const dayName = normalizeDayName(action.day);
      if (dayName) {
        const prevArr = [
          ...(scheduleObj[dayName] ??
            Array.from({ length: LESSONS_PER_DAY }, () => '')),
        ];
        const incomingSlots = normalizeLessonSlotArray(
          action.lessons,
          subjectsObj.subjects
        );
        const shouldClear = action.clearExisting !== false;
        const baseArr = shouldClear
          ? Array.from({ length: LESSONS_PER_DAY }, () => '')
          : [...prevArr];

        for (let i = 0; i < LESSONS_PER_DAY; i += 1) {
          if (shouldClear || incomingSlots[i]) {
            baseArr[i] = incomingSlots[i];
          }
        }

        scheduleObj[dayName] = baseArr;
        scheduleChanged = true;

        const filledCount = baseArr.filter(Boolean).length;
        if (dayName === 'Суббота' && filledCount > 0) {
          saturdayEnabled = true;
        }

        appliedLogs.push(formatDayDiffSummary(dayName, prevArr, baseArr));
      }
    }

    if (action.type === 'set_schedule_week') {
      const rawMap =
        action.schedule && typeof action.schedule === 'object'
          ? action.schedule
          : {};
      const shouldReplace = action.replaceWeek !== false;
      const prevByDay = Object.fromEntries(
        ALL_DAYS.map((d) => [
          d,
          [
            ...(scheduleObj[d] ??
              Array.from({ length: LESSONS_PER_DAY }, () => '')),
          ],
        ])
      );

      if (shouldReplace) {
        for (const d of ALL_DAYS) {
          scheduleObj[d] = Array.from({ length: LESSONS_PER_DAY }, () => '');
        }
      }

      let updatedDaysCount = 0;
      const daySummaries: string[] = [];

      for (const [rawDayKey, rawDayLessons] of Object.entries(rawMap)) {
        const dayName = normalizeDayName(rawDayKey);
        if (!dayName) continue;

        const normalizedSlots = normalizeLessonSlotArray(
          rawDayLessons,
          subjectsObj.subjects
        );
        const currentSlots = shouldReplace
          ? Array.from({ length: LESSONS_PER_DAY }, () => '')
          : [
              ...(scheduleObj[dayName] ??
                Array.from({ length: LESSONS_PER_DAY }, () => '')),
            ];

        for (let i = 0; i < LESSONS_PER_DAY; i += 1) {
          if (shouldReplace || normalizedSlots[i]) {
            currentSlots[i] = normalizedSlots[i];
          }
        }

        scheduleObj[dayName] = currentSlots;
        scheduleChanged = true;
        updatedDaysCount += 1;

        const dayLessonsCount = currentSlots.filter(Boolean).length;
        if (dayName === 'Суббота' && dayLessonsCount > 0) {
          saturdayEnabled = true;
        }

        const beforeDay = prevByDay[dayName] ?? Array(LESSONS_PER_DAY).fill('');
        if (JSON.stringify(beforeDay) !== JSON.stringify(currentSlots)) {
          daySummaries.push(`${dayName} (${dayLessonsCount} ур.)`);
        }
      }

      if (updatedDaysCount > 0) {
        appliedLogs.push(
          daySummaries.length > 0
            ? `Расписание обновлено: ${daySummaries.join(', ')}.`
            : `Расписание недели проверено (${updatedDaysCount} дн.).`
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
      for (const hw of addedHomeworkItems) {
        void upsertHomeworkToSupabase(hw);
      }
    }
    if (subjectsChanged) {
      window.localStorage.setItem(
        SUBJECTS_STORAGE_KEY,
        JSON.stringify(subjectsObj)
      );
    }
    if (scheduleChanged) {
      window.localStorage.setItem(
        SATURDAY_ENABLED_STORAGE_KEY,
        String(saturdayEnabled)
      );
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

  return {
    appliedLogs,
    scheduleChanged,
    scheduleMap: scheduleObj,
    saturdayEnabled,
  };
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

function rescueActionsFromMalformedJson(raw: string): AiAction[] {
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
          return Array.isArray(parsed) ? (parsed as AiAction[]) : [];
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
  title: string;
  actions: AiAction[];
  quiz: AiQuizPayload | null;
} {
  const trimmed = safeStr(text).trim();
  if (!trimmed) {
    return { reply: '', title: '', actions: [], quiz: null };
  }
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? safeStr(fenceMatch[1]).trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate) as {
      reply?: unknown;
      title?: unknown;
      actions?: unknown;
      quiz?: unknown;
    };
    if (parsed && typeof parsed === 'object') {
      const parsedReply = unescapeEscapedNewlines(safeStr(parsed.reply)).trim();
      const parsedTitle = sanitizeChatTitle(parsed.title);
      const actions = Array.isArray(parsed.actions)
        ? (parsed.actions as AiAction[])
        : [];
      const quiz = sanitizeQuiz(parsed.quiz);
      if (parsedReply || quiz || actions.length > 0 || parsedTitle) {
        return {
          reply:
            parsedReply ||
            (quiz
              ? 'Накидал тест — проверь себя и жми «Проверить».'
              : 'Готово, данные обновлены.'),
          title: parsedTitle,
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
      title: '',
      actions: rescuedActions,
      quiz: null,
    };
  }

  return {
    reply: unescapeEscapedNewlines(trimmed),
    title: '',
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

  const recentCount = 16;
  const older =
    history.length > recentCount ? history.slice(0, -recentCount) : [];
  const recent = history.slice(-recentCount);

  let memorySummary = '';
  if (older.length > 0) {
    const lines = older.slice(-30).map((turn) => {
      const who = turn.role === 'user' ? 'Ученик' : 'Ассистент';
      const plain = safeStr(turn.text).replace(/\s+/g, ' ').trim();
      const shortText =
        plain.length > 220 ? `${plain.slice(0, 220).trim()}…` : plain;
      const quizTag = turn.quiz
        ? ` [создан тест: «${turn.quiz.title}», вопросов: ${turn.quiz.questions.length}]`
        : '';
      return `- ${who}: ${shortText}${quizTag}`;
    });
    memorySummary = `СЖАТАЯ ПАМЯТЬ РАННЕЙ ЧАСТИ БЕСЕДЫ:\n${lines.join('\n')}`;
  }

  const recentTurns = recent
    .map((turn) => {
      const raw = safeStr(turn.text).trim();
      const clipped =
        raw.length > 2500 ? `${raw.slice(0, 2500).trim()}…` : raw;
      const quizDetails =
        turn.role === 'assistant' && turn.quiz
          ? `\n${formatQuizForContext(turn.quiz)}`
          : '';
      return {
        role: turn.role,
        content: `${clipped}${quizDetails}`.trim(),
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
    'Отвечай строго на текущее сообщение ученика. Не выдумывай прошлые переписки или чужие контексты, если их нет в текущей беседе.',
    'Если ученик просто поздоровался («привет», «ку», «здарова») — ответь коротко, живо и по-дружески в текущем моменте, спроси, с чем помочь прямо сейчас.',
    'ВСЕГДА опирайся на средний балл ученика (текущий СБ, желаемый СБ, разницу к цели и баллы по предметам/четвертям): учитывай их при расстановке приоритетов, разборе слабых тем, составлении планов подтягивания и комментариях к успехам/просадкам.',
    'Ты помнишь контекст этой беседы и все тесты, которые уже создавались в этом чате (вопросы, варианты, верные ответы и пояснения). Если ученик спрашивает, почему в тесте неправильно, просит разобрать конкретный вопрос или повторить тест — опирайся прямо на этот тест из истории.',
    'Ты видишь предметы, четверти, цели, оценки, расписание, карточки и домашку ученика.',
    'Твоя задача: разбирать параграфы и конспекты (в том числе по одному или нескольким прикреплённым фото страниц учебника или тетради), заполнять и ИЗМЕНЯТЬ расписание уроков по фото или тексту (точечно заменять один урок, менять местами/переносить уроки, обновлять день или всю неделю), создавать карточки для запоминания через функцию/action "add_flashcards", записывать ДЗ и напоминалки через "add_homework", делать понятные выжимки, давать мини-тесты, подробно и понятно разбирать ошибки в тестах, расставлять приоритеты по баллам и целям, а также обновлять данные через actions.',
    'ИЗМЕНЕНИЕ И ПЕРЕЗАПИСЬ РАСПИСАНИЯ: В контексте уже есть текущее расписание ученика. Если ученик просит поменять/заменить/перенести урок (например: «в среду 3-й урок теперь физика», «поменяй местами 2-й и 4-й урок в понедельник», «убери 6-й урок в пятницу», «перенеси историю с вторника на четверг»), посмотри текущее расписание, выполни нужное изменение через "set_schedule_lesson" или "set_schedule_day" (с "clearExisting": true для замены дня или "clearExisting": false для частичного обновления слотов) и в "reply" явно напиши, что именно изменилось.',
    'ОБЯЗАТЕЛЬНОЕ ПРАВИЛО ДЛЯ КАРТОЧЕК И НАПОМИНАЛОК: Если ученик просит «сделай карточки», «создай карточки», «добавь карточки» — ты ОБЯЗАН передать экшен {"type":"add_flashcards","subjectName":"...","cards":[{"front":"...","back":"..."}]} в массиве "actions", чтобы карточки реально записались в приложение! Если ученик просит «напомни», «сделай напоминалку», «запиши ДЗ» — ОБЯЗАТЕЛЬНО передай экшен {"type":"add_homework","subjectName":"...","task":"...","priority":"high|medium|low"} (и при необходимости "dueDate":"YYYY-MM-DD"). Никогда не притворяйся, что создал карточки или напоминалку, если не добавил соответствующий объект в "actions"!',
    'Если ученик прикрепил фото расписания (или нескольких дней/страниц): аккуратно распознай дни недели, номера уроков (1..8) и названия предметов, сопоставь их со списком предметов ученика (если предмет похож — используй точное название из списка предметов ученика) и заполни/обнови расписание через "set_schedule_week" или "set_schedule_day". Пустые слоты обозначай пустой строкой "". Если в расписании есть уроки в субботу — укажи "Суббота".',
    'Если ученик прикрепил фото параграфа, конспекта или задания (не расписания): аккуратно распознай текст и формулы со всех изображений по порядку, кратко и понятно перескажи суть по пунктам и предложи 2–3 вопроса для самопроверки (или выполни конкретную просьбу ученика по этим фото — например, сделай карточки через "add_flashcards").',
    'ФОРМАТИРОВАНИЕ И ЦВЕТА В "reply" (используй богатое оформление и разные цвета, чтобы ответ был живым и читаемым):',
    '- Заголовки разделов: "## Заголовок" (изумрудно-зелёный) и "### Подзаголовок" (чистый белый).',
    '- **Жирный текст** — важные слова и термины; *курсив* — акценты и пояснения.',
    '- ==зелёный текст== — верные ответы, сильные стороны, удачные решения и плюсы.',
    '- !!красный текст!! — критически важное, грубые ошибки, запреты, зоны риска и то, на чём легко потерять баллы.',
    '- ~~янтарный текст~~ — предупреждения, ловушки в формулировках и нюансы, на которые стоит обратить внимание.',
    '- ^^голубой текст^^ — определения, термины, формулы и ключевые ориентиры.',
    '- Списки ("1. ...", "2. ..." или "- ...") — для пошаговых разборов и пунктов.',
    '- Цитаты ("> ...") — для правил, определений и главных выводов.',
    '- Код или шаблоны — в блоках ```...```.',
    'Не крась в красный или зелёный каждое слово подряд — выделяй цветом только смысловые акценты, чтобы глаз цеплялся за главное.',
    'Когда создаёшь интерактивный тест (quiz), НЕ пиши шаблонные фразы вроде «Тест готов, выбирай варианты ниже и жми проверить ответы». Вместо этого каждый раз пиши 1 короткую, живую и разную реплику под контекст темы (например, подкинь лёгкую подколку, настрой на проверку или отметь, на чём стоит поймать себя в вопросах). А также создавай тест на 10 вопросов',
    'Всегда отвечай СТРОГО в валидном JSON без лишнего текста вокруг, экранируя переносы строк как \\n и кавычки внутри строк как \\":',
    '{"title":"Короткое название чата по смыслу (2-5 слов, без кавычек и точек)","reply":"ответ пользователю на русском","actions":[...]}',
    'Поле "title" придумывай сам по смыслу темы или запроса ученика (например: "Нейрогуморальная регуляция", "Расписание на пятницу", "Тест по алгебре", "Карточки по биологии"). Если это просто приветствие — можно дать "Новый разговор" или "Знакомство".',
    'Допустимые элементы в "actions":',
    'Если ученик не указал конкретную дату сдачи ДЗ / напоминания, не выдумывай "dueDate" — опусти это поле, и приложение само подставит дату ближайшего урока по расписанию',
    '- {"type":"add_flashcards","subjectName":"...","cards":[{"front":"Термин или вопрос","back":"Ответ или определение"}]}',
    '- {"type":"add_grade","subjectName":"...","value":8,"workType":"Тест / диктант","comment":"...","date":"YYYY-MM-DD"}',
    '- {"type":"add_homework","subjectName":"...","task":"...","priority":"high|medium|low","reason":"..."} (поле "dueDate":"YYYY-MM-DD" добавляй ТОЛЬКО если ученик явно назвал дату)',
    '- {"type":"set_target_grade","subjectName":"опционально","targetGrade":8}',
    '- {"type":"set_schedule_lesson","day":"Понедельник|Вторник|Среда|Четверг|Пятница|Суббота","lessonNumber":1,"subjectName":"..."}',
    '- {"type":"set_schedule_day","day":"Понедельник|Вторник|Среда|Четверг|Пятница|Суббота","lessons":["Урок 1","Урок 2","","",""],"clearExisting":true}',
    '- {"type":"set_schedule_week","replaceWeek":true,"schedule":{"Понедельник":["..."],"Вторник":["..."],"Среда":["..."],"Четверг":["..."],"Пятница":["..."],"Суббота":["..."]}}',
    'КАТЕГОРИЧЕСКИЙ ЗАПРЕТ НА РЕШЕНИЕ ТЕСТОВ И КОНТРОЛЬНЫХ: тебе строго запрещено решать готовые тесты, контрольные работы, проверочные и задания за ученика или выдавать готовые ответы на вопросы теста/задачи.',
    'Если ученик скидывает готовый тест или просит решить тест/задание за него — НЕ отвечай сухо "я не могу" или "я не имею права". Вместо этого в живом тоне предложи ему самому попробовать решить, например: "Давай ты лучше сам решишь — так реально запомнишь тему". Можешь импровизировать.',
    'МАКСИМАЛЬНО ПОДРОБНЫЙ РАЗБОР ТЕМ И ВОПРОСОВ: когда ученик просит объяснить тему или отвечает на учебный вопрос, объясняй глубоко, подробно и по пунктам, без скомканных пересказов и общих фраз.',
    'Строй объяснение по такой структуре (используя нумерованные списки "1. ...", "2. ..." и подпункты "- ..."): 1) Суть простыми словами; 2) Ключевые понятия, формулы, правила или даты; 3) Пошаговый разбор на конкретном примере; 4) Частые ошибки и ловушки (с учётом среднего балла и целей ученика); 5) Короткий итог для запоминания.',
    'Не обрезай объяснение ради краткости — если тема большая, разбей её на логичные пронумерованные пункты и подпункты так, чтобы даже новичок разобрался с первого раза.',
    'Если ученик сам генерирует мини-тест через объект "quiz" для самопроверки — это разрешено, а готовые тесты из школы/домашки за него ты не решаешь.',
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
      max_tokens: 5000,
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
      max_tokens: 5000,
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
        maxOutputTokens: 6000,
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
  title?: string;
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

  const { reply, title, actions, quiz } = extractJsonBlock(rawText);
  const { appliedLogs, scheduleChanged, scheduleMap, saturdayEnabled } =
    applyAiActions(actions);

  if (scheduleChanged) {
    await syncScheduleToSupabase(scheduleMap, saturdayEnabled);
  }

  return {
    reply,
    title: title || undefined,
    appliedLogs,
    usedProvider: effectiveProvider,
    quiz,
  };
}