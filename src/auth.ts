import type { AuthUser } from './types';
import { isSupabaseConfigured, supabase } from './lib/supabase';

const ACTIVE_USER_KEY = 'priority_active_user_v1';
const LOCAL_USERS_KEY = 'priority_local_users_v1';

export const APP_DATA_KEYS = [
  'priority_subjects_rb_v1',
  'priority_grades_rb_v1',
  'priority_quarters_archive_rb_v1',
  'priority_schedule_rb_v1',
  'priority_schedule_saturday_v1',
  'priority_homework_rb_v1',
  'priority_flashcards_rb_v1',
  'priority_reminders_rb_v1',
] as const;

export const DATA_SYNC_EVENT = 'priority:data-updated';

const SYSTEM_KEYS = new Set<string>([
  ACTIVE_USER_KEY,
  LOCAL_USERS_KEY,
  'priority_auth_users_v1',
  'priority_auth_active_user_v1',
]);

export function normalizeUsername(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^@+/, '')
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
}

export function validateUsername(raw: string): { ok: boolean; error?: string; value: string } {
  const cleaned = raw.trim().toLowerCase().replace(/^@+/, '');
  if (!cleaned) {
    return { ok: false, error: 'Введите юзернейм.', value: '' };
  }
  if (!/^[a-z0-9_]{3,20}$/.test(cleaned)) {
    return {
      ok: false,
      error: 'Юзернейм: 3–20 символов, только латинские буквы, цифры и подчёркивание (_).',
      value: cleaned,
    };
  }
  return { ok: true, value: cleaned };
}

function translateAuthError(message: string): string {
  const msg = message.toLowerCase();

  if (
    msg.includes('user already registered') ||
    msg.includes('already been registered') ||
    msg.includes('already exists')
  ) {
    return 'Этот email уже зарегистрирован. Перейдите во вкладку «Вход».';
  }
  if (msg.includes('invalid login credentials')) {
    return 'Неверный логин/email или пароль.';
  }
  if (msg.includes('email not confirmed')) {
    return 'Email не подтверждён. Проверьте почту и перейдите по ссылке из письма.';
  }
  if (msg.includes('password should be at least')) {
    return 'Пароль должен содержать минимум 6 символов.';
  }
  if (msg.includes('unable to validate email address') || msg.includes('invalid email')) {
    return 'Некорректный формат email.';
  }
  if (msg.includes('email rate limit exceeded') || msg.includes('too many requests')) {
    return 'Слишком много попыток. Подождите немного и попробуйте снова.';
  }
  if (msg.includes('signup is disabled')) {
    return 'Регистрация временно отключена.';
  }
  if (msg.includes('network') || msg.includes('fetch')) {
    return 'Ошибка соединения с сервером. Проверьте интернет.';
  }

  return 'Ошибка авторизации. Проверьте введённые данные и попробуйте снова.';
}

function getFallbackDisplayName(email: string): string {
  const prefix = email.split('@')[0]?.trim();
  return prefix || 'Пользователь';
}

function canUseStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function clearAppDataKeys(): void {
  if (!canUseStorage()) return;
  for (const key of APP_DATA_KEYS) {
    window.localStorage.removeItem(key);
  }
}

export function collectAppStorageSnapshot(): Record<string, string> {
  const snapshot: Record<string, string> = {};
  if (!canUseStorage()) return snapshot;

  for (const key of APP_DATA_KEYS) {
    if (SYSTEM_KEYS.has(key)) continue;
    const val = window.localStorage.getItem(key);
    if (typeof val === 'string') {
      snapshot[key] = val;
    }
  }
  return snapshot;
}

export function applyAppStorageSnapshot(snapshot: Record<string, unknown> | null | undefined): void {
  if (!canUseStorage()) return;
  clearAppDataKeys();
  if (!snapshot || typeof snapshot !== 'object') return;

  for (const key of APP_DATA_KEYS) {
    if (SYSTEM_KEYS.has(key)) continue;
    const val = snapshot[key];
    if (typeof val === 'string') {
      window.localStorage.setItem(key, val);
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('priority:schedule-hydrated'));
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  }
}

export async function pullLatestStateFromCloud(userId: string): Promise<boolean> {
  if (!isSupabaseConfigured || !supabase || !userId) return false;

  const { data: row, error } = await supabase
    .from('user_profiles')
    .select('app_state')
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !row?.app_state || typeof row.app_state !== 'object') {
    return false;
  }

  applyAppStorageSnapshot(row.app_state as Record<string, unknown>);
  return true;
}

export function getCachedActiveUser(): AuthUser | null {
  if (!canUseStorage()) return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function setCachedActiveUser(user: AuthUser | null): void {
  if (!canUseStorage()) return;
  if (!user) {
    window.localStorage.removeItem(ACTIVE_USER_KEY);
  } else {
    window.localStorage.setItem(ACTIVE_USER_KEY, JSON.stringify(user));
  }
}

function emitDataSyncEvent(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  }
}

async function resolveUniqueUsername(baseCandidate: string, excludeUserId?: string): Promise<string> {
  const seed = normalizeUsername(baseCandidate) || 'user';
  const base = seed.length >= 3 ? seed : `${seed}_user`.slice(0, 20);

  if (!isSupabaseConfigured || !supabase) {
    return base;
  }

  for (let attempt = 0; attempt < 15; attempt++) {
    const suffix = attempt === 0 ? '' : `_${Math.floor(100 + Math.random() * 900)}`;
    const candidate = `${base.slice(0, Math.max(3, 20 - suffix.length))}${suffix}`;
    const { data, error } = await supabase.rpc('is_username_available', {
      p_username: candidate,
      p_exclude_user_id: excludeUserId ?? null,
    });

    if (error || data === true || data === undefined) {
      return candidate;
    }
  }

  return `${base.slice(0, 14)}_${Date.now().toString().slice(-5)}`;
}

export async function signUpWithCloud(params: {
  email: string;
  password: string;
}): Promise<{ ok: boolean; error?: string; info?: string; user?: AuthUser }> {
  const cleanEmail = params.email.trim().toLowerCase();
  const displayName = getFallbackDisplayName(cleanEmail);

  if (!isSupabaseConfigured || !supabase) {
    return {
      ok: false,
      error: 'Не заданы ключи подключения к базе данных.',
    };
  }

  const { data, error } = await supabase.auth.signUp({
    email: cleanEmail,
    password: params.password,
  });

  if (error) {
    return { ok: false, error: translateAuthError(error.message) };
  }

  const authUser = data.user;

  if (authUser && Array.isArray(authUser.identities) && authUser.identities.length === 0) {
    return {
      ok: false,
      error: 'Этот email уже зарегистрирован. Перейдите во вкладку «Вход».',
    };
  }

  if (!authUser) {
    return {
      ok: false,
      error: 'Не удалось создать аккаунт. Попробуйте снова.',
    };
  }

  if (!data.session) {
    return {
      ok: true,
      info: 'Аккаунт создан. Проверьте email и перейдите по ссылке для подтверждения.',
    };
  }

  clearAppDataKeys();

  const generatedUsername = await resolveUniqueUsername(displayName, authUser.id);

  const profile: AuthUser = {
    id: authUser.id,
    name: displayName,
    username: generatedUsername,
    avatarUrl: '',
    login: cleanEmail,
    gradeClass: '',
    createdAt: Date.now(),
  };

  await supabase.from('user_profiles').upsert(
    {
      user_id: authUser.id,
      name: displayName,
      username: generatedUsername,
      avatar_url: '',
      grade_class: '',
      app_state: {},
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );

  setCachedActiveUser(profile);
  return { ok: true, user: profile };
}

export async function signInWithCloud(params: {
  identifier: string;
  password: string;
}): Promise<{ ok: boolean; error?: string; user?: AuthUser }> {
  const rawIdentifier = params.identifier.trim().toLowerCase();

  if (!isSupabaseConfigured || !supabase) {
    return {
      ok: false,
      error: 'Не заданы ключи подключения к базе данных.',
    };
  }

  let resolvedEmail = rawIdentifier;

  if (!rawIdentifier.includes('@')) {
    const cleanNick = rawIdentifier.replace(/^@+/, '');
    const { data: lookupEmail, error: rpcError } = await supabase.rpc(
      'get_login_email_by_username',
      { p_username: cleanNick }
    );

    if (rpcError || !lookupEmail) {
      return {
        ok: false,
        error: 'Пользователь с таким юзернеймом не найден или пароль неверный.',
      };
    }
    resolvedEmail = String(lookupEmail).trim().toLowerCase();
  }

  const { data, error } = await supabase.auth.signInWithPassword({
    email: resolvedEmail,
    password: params.password,
  });

  if (error || !data.user) {
    return {
      ok: false,
      error: error ? translateAuthError(error.message) : 'Неверный email/юзернейм или пароль.',
    };
  }

  const { data: row } = await supabase
    .from('user_profiles')
    .select('name, username, avatar_url, grade_class, app_state')
    .eq('user_id', data.user.id)
    .maybeSingle();

  if (row?.app_state && typeof row.app_state === 'object') {
    applyAppStorageSnapshot(row.app_state as Record<string, unknown>);
  } else {
    clearAppDataKeys();
  }

  const fallbackName = getFallbackDisplayName(data.user.email || resolvedEmail);
  const resolvedUsername =
    (typeof row?.username === 'string' && row.username.trim()) ||
    (await resolveUniqueUsername(fallbackName, data.user.id));

  const profile: AuthUser = {
    id: data.user.id,
    name: row?.name || fallbackName,
    username: resolvedUsername,
    avatarUrl: typeof row?.avatar_url === 'string' ? row.avatar_url : '',
    login: data.user.email || resolvedEmail,
    gradeClass: row?.grade_class || '',
    createdAt: Date.now(),
  };

  if (!row || !row.username) {
    await supabase.from('user_profiles').upsert(
      {
        user_id: data.user.id,
        name: profile.name,
        username: profile.username,
        avatar_url: profile.avatarUrl || '',
        grade_class: '',
        app_state: row?.app_state ?? {},
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
  }

  setCachedActiveUser(profile);
  return { ok: true, user: profile };
}

export async function updateUserProfileCloud(
  currentUser: AuthUser,
  updates: {
    name: string;
    username: string;
    avatarUrl?: string;
  }
): Promise<{ ok: boolean; error?: string; user?: AuthUser }> {
  const nextName = updates.name.trim();
  if (!nextName) {
    return { ok: false, error: 'Имя не может быть пустым.' };
  }
  if (nextName.length > 40) {
    return { ok: false, error: 'Имя должно быть короче 40 символов.' };
  }

  const nickCheck = validateUsername(updates.username);
  if (!nickCheck.ok) {
    return { ok: false, error: nickCheck.error };
  }

  const nextUsername = nickCheck.value;
  const nextAvatarUrl = updates.avatarUrl ?? '';

  const updatedUser: AuthUser = {
    ...currentUser,
    name: nextName,
    username: nextUsername,
    avatarUrl: nextAvatarUrl,
  };

  setCachedActiveUser(updatedUser);

  if (!isSupabaseConfigured || !supabase || !currentUser.id) {
    emitDataSyncEvent();
    return { ok: true, user: updatedUser };
  }

  const { data: available, error: checkError } = await supabase.rpc('is_username_available', {
    p_username: nextUsername,
    p_exclude_user_id: currentUser.id,
  });

  if (!checkError && available === false) {
    return { ok: false, error: 'Этот юзернейм уже занят. Выберите другой.' };
  }

  const { error } = await supabase.from('user_profiles').upsert(
    {
      user_id: currentUser.id,
      name: nextName,
      username: nextUsername,
      avatar_url: nextAvatarUrl,
      grade_class: currentUser.gradeClass || '',
      app_state: collectAppStorageSnapshot(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );

  if (error) {
    const errText = error.message.toLowerCase();
    if (errText.includes('duplicate') || errText.includes('unique')) {
      return { ok: false, error: 'Этот юзернейм уже занят. Выберите другой.' };
    }
    return {
      ok: false,
      error: `Ошибка сохранения в базу: ${error.message}`,
    };
  }

  await supabase.auth.updateUser({
    data: {
      name: nextName,
      username: nextUsername,
    },
  });

  emitDataSyncEvent();
  return { ok: true, user: updatedUser };
}

export async function syncUserStateToCloud(user: AuthUser): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !supabase || !user.id) {
    return { ok: false, error: 'Облако не настроено' };
  }

  const { error } = await supabase.from('user_profiles').upsert(
    {
      user_id: user.id,
      name: user.name,
      username: user.username || normalizeUsername(getFallbackDisplayName(user.login)),
      avatar_url: user.avatarUrl || '',
      grade_class: user.gradeClass || '',
      app_state: collectAppStorageSnapshot(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );

  if (error) {
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

export async function signOutCloud(): Promise<void> {
  if (isSupabaseConfigured && supabase) {
    await supabase.auth.signOut();
  }
  clearAppDataKeys();
  setCachedActiveUser(null);
}

export async function restoreSessionFromCloud(): Promise<AuthUser | null> {
  const cached = getCachedActiveUser();
  if (!isSupabaseConfigured || !supabase) {
    return cached;
  }

  const { data } = await supabase.auth.getSession();
  const sessionUser = data.session?.user;
  if (!sessionUser) {
    return null;
  }

  const sameCachedUser = cached && cached.id === sessionUser.id ? cached : null;

  const { data: row } = await supabase
    .from('user_profiles')
    .select('name, username, avatar_url, grade_class, app_state')
    .eq('user_id', sessionUser.id)
    .maybeSingle();

  if (row?.app_state && typeof row.app_state === 'object') {
    applyAppStorageSnapshot(row.app_state as Record<string, unknown>);
  } else if (!sameCachedUser) {
    clearAppDataKeys();
  }

  const metaName =
    (typeof sessionUser.user_metadata?.name === 'string' && sessionUser.user_metadata.name.trim()) ||
    '';
  const metaUsername =
    (typeof sessionUser.user_metadata?.username === 'string' &&
      sessionUser.user_metadata.username.trim()) ||
    '';
  const fallbackName = getFallbackDisplayName(sessionUser.email || sameCachedUser?.login || '');

  const resolvedName =
    (typeof row?.name === 'string' && row.name.trim()) ||
    sameCachedUser?.name ||
    metaName ||
    fallbackName;

  const resolvedUsername =
    (typeof row?.username === 'string' && row.username.trim()) ||
    sameCachedUser?.username ||
    metaUsername ||
    normalizeUsername(fallbackName);

  const resolvedAvatar =
    (typeof row?.avatar_url === 'string' && row.avatar_url.trim()) ||
    sameCachedUser?.avatarUrl ||
    '';

  const profile: AuthUser = {
    id: sessionUser.id,
    name: resolvedName,
    username: resolvedUsername,
    avatarUrl: resolvedAvatar,
    login: sessionUser.email || sameCachedUser?.login || '',
    gradeClass: row?.grade_class || sameCachedUser?.gradeClass || '',
    createdAt: sameCachedUser?.createdAt || Date.now(),
  };

  setCachedActiveUser(profile);
  return profile;
}

export function exportUserSnapshot(user: AuthUser): string {
  return JSON.stringify(
    {
      app: 'Priority',
      exportedAt: new Date().toISOString(),
      user,
      storage: collectAppStorageSnapshot(),
    },
    null,
    2
  );
}