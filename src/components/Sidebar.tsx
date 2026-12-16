import { useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  LayoutDashboard,
  Sparkles,
  BookOpen,
  CalendarDays,
  GraduationCap,
  CheckSquare,
  Bot,
  X,
  LogOut,
  UserCog,
  Camera,
  Trash2,
  Check,
} from 'lucide-react';
import type { AuthUser, NavItem, PageId } from '../types';
import { normalizeUsername, updateUserProfileCloud } from '../auth';

type SidebarPageId = PageId | 'today';

interface SidebarProps {
  activePage: SidebarPageId;
  isOpen: boolean;
  currentUser: AuthUser;
  onNavigate: (page: SidebarPageId) => void;
  onClose: () => void;
  onLogout: () => void;
  onExportProfile?: () => void;
  onUserUpdated?: (user: AuthUser) => void;
}

const NAV_ITEMS: Array<Omit<NavItem, 'id'> & { id: SidebarPageId }> = [
  { id: 'dashboard', label: 'Главная', icon: LayoutDashboard, description: 'Обзор и статистика' },
  { id: 'today', label: 'Сегодня', icon: Sparkles, description: 'Умный план на день' },
  { id: 'subjects', label: 'Предметы', icon: BookOpen, description: 'Управление предметами' },
  { id: 'schedule', label: 'Расписание', icon: CalendarDays, description: 'Расписание уроков' },
  { id: 'grades', label: 'Оценки', icon: GraduationCap, description: 'Учёт оценок' },
  { id: 'homework', label: 'Домашние задания', icon: CheckSquare, description: 'Сортировка по приоритету' },
  { id: 'ai', label: 'ИИ-чат', icon: Bot, description: 'Центр управления и учёба' }
];

function compressAvatarFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Некорректное изображение'));
      img.onload = () => {
        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas недоступен'));
          return;
        }

        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;

        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function getUserInitials(name: string, login: string): string {
  const source = (name || login || 'P').trim();
  const parts = source.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return source.slice(0, 2).toUpperCase();
}

export default function Sidebar({
  activePage,
  isOpen,
  currentUser,
  onNavigate,
  onClose,
  onLogout,
  onUserUpdated,
}: SidebarProps) {
  const [profileOpen, setProfileOpen] = useState(false);
  const [nameInput, setNameInput] = useState(currentUser.name);
  const [usernameInput, setUsernameInput] = useState(
    currentUser.username || normalizeUsername(currentUser.name || currentUser.login)
  );
  const [avatarPreview, setAvatarPreview] = useState(currentUser.avatarUrl || '');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openProfileModal = () => {
    setNameInput(currentUser.name);
    setUsernameInput(
      currentUser.username || normalizeUsername(currentUser.name || currentUser.login)
    );
    setAvatarPreview(currentUser.avatarUrl || '');
    setErrorMsg(null);
    setSavedBanner(false);
    setProfileOpen(true);
  };

  const handleAvatarChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setErrorMsg(null);
    if (!file.type.startsWith('image/')) {
      setErrorMsg('Выберите файл изображения (JPG, PNG или WEBP).');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setErrorMsg('Файл слишком большой. Выберите изображение до 8 МБ.');
      return;
    }

    try {
      const compressed = await compressAvatarFile(file);
      setAvatarPreview(compressed);
    } catch {
      setErrorMsg('Не удалось обработать изображение.');
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSavedBanner(false);
    setSaving(true);

    try {
      const res = await updateUserProfileCloud(currentUser, {
        name: nameInput,
        username: usernameInput,
        avatarUrl: avatarPreview,
      });

      if (!res.ok || !res.user) {
        setErrorMsg(res.error || 'Не удалось сохранить профиль.');
        return;
      }

      onUserUpdated?.(res.user);
      setSavedBanner(true);
      setTimeout(() => {
        setProfileOpen(false);
        setSavedBanner(false);
      }, 650);
    } finally {
      setSaving(false);
    }
  };

  const displayUsername =
    currentUser.username || normalizeUsername(currentUser.name || currentUser.login);
  const initials = getUserInitials(currentUser.name, currentUser.login);

  return (
    <>
      <button
        aria-label="Закрыть меню"
        onClick={onClose}
        className={`fixed inset-0 z-40 bg-[#050811]/80 backdrop-blur-sm transition-opacity duration-200 ${
          isOpen ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      />
      <aside
        aria-label="Основная навигация"
        className={`fixed inset-y-0 left-0 z-50 flex w-[min(19rem,88vw)] flex-col border-r border-slate-800 bg-slate-900 shadow-2xl shadow-black/70 transition-transform duration-300 ease-out ${
          isOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-5 border-b border-slate-800 bg-[#050811]">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5 select-none">
              <span className="font-mono text-xl font-bold tracking-tight text-white">
                Priority
              </span>
              <span className="h-2 w-2 rounded-full bg-emerald-400 inline-block shrink-0" />
            </div>
            <p className="text-slate-500 text-xs truncate mt-0.5">Умный помощник</p>
          </div>
          <button
            aria-label="Закрыть меню"
            onClick={onClose}
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="hide-scrollbar flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  onNavigate(item.id);
                  onClose();
                }}
                className={`w-full flex items-center gap-3 px-3 py-3 rounded-xl text-left transition-all duration-200 group ${
                  isActive
                    ? 'border border-emerald-400/50 bg-emerald-500/20 text-white font-semibold'
                    : 'border border-transparent text-slate-300 hover:bg-slate-800/80 hover:text-white'
                }`}
              >
                <Icon
                  className={`w-5 h-5 shrink-0 transition-transform duration-200 group-hover:scale-110 ${
                    isActive ? 'text-emerald-300' : 'text-slate-400 group-hover:text-emerald-300'
                  }`}
                />
                <div className="flex flex-col min-w-0 whitespace-nowrap">
                  <span className="text-sm font-semibold leading-tight">{item.label}</span>
                  <span className="text-xs text-slate-500 truncate">{item.description}</span>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="px-4 py-4 border-t border-slate-800 bg-[#050811]/70 space-y-3">
          <div className="flex items-center gap-3 rounded-xl bg-slate-900 border border-slate-800 px-3 py-2.5">
            {currentUser.avatarUrl ? (
              <img
                src={currentUser.avatarUrl}
                alt={currentUser.name}
                className="h-9 w-9 shrink-0 rounded-full object-cover border border-slate-600"
              />
            ) : (
              <div className="h-9 w-9 shrink-0 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 flex items-center justify-center text-xs font-bold select-none">
                {initials}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-white truncate">{currentUser.name}</div>
              <div className="text-[11px] font-medium text-emerald-300/90 truncate">@{displayUsername}</div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={openProfileModal}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs font-semibold text-slate-100 transition hover:border-emerald-400/50 hover:text-white cursor-pointer"
            >
              <UserCog className="h-3.5 w-3.5 text-emerald-400" />
              <span>Профиль</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onLogout();
              }}
              className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/45 px-3 py-2 text-xs font-semibold text-rose-200 transition hover:border-rose-400 hover:bg-rose-950/70 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Выйти</span>
            </button>
          </div>
        </div>
      </aside>

      {profileOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#050811]/85 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl space-y-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-white">Профиль</h2>
              </div>
              <button
                type="button"
                aria-label="Закрыть окно профиля"
                onClick={() => setProfileOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveProfile} className="space-y-4">
              <div className="flex items-center gap-4">
                {avatarPreview ? (
                  <img
                    src={avatarPreview}
                    alt="Аватар"
                    className="h-16 w-16 shrink-0 rounded-full object-cover border border-slate-600"
                  />
                ) : (
                  <div className="h-16 w-16 shrink-0 rounded-full bg-emerald-500/20 border border-emerald-400/45 text-emerald-200 flex items-center justify-center text-lg font-bold select-none">
                    {getUserInitials(nameInput, currentUser.login)}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleAvatarChange}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050811] px-3 py-2 text-xs font-semibold text-white hover:border-emerald-400/60 cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Загрузить фото</span>
                  </button>
                  {avatarPreview && (
                    <button
                      type="button"
                      onClick={() => setAvatarPreview('')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#050811] px-2.5 py-2 text-xs text-slate-400 hover:text-rose-200 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Убрать</span>
                    </button>
                  )}
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Имя
                </label>
                <input
                  type="text"
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  placeholder="Как к вам обращаться"
                  className="w-full rounded-xl border border-slate-700 bg-[#050811] px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-400"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                  Юзернейм (для входа)
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-slate-400">
                    @
                  </span>
                  <input
                    type="text"
                    value={usernameInput}
                    onChange={(e) => setUsernameInput(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                    placeholder="username"
                    className="w-full rounded-xl border border-slate-700 bg-[#050811] pl-8 pr-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-400"
                  />
                </div>
                <p className="mt-1 text-[11px] text-slate-500">
                  Латинские буквы, цифры и `_` (3–20 символов). Можно войти по нему вместо email.
                </p>
              </div>

              <div className="rounded-xl bg-[#050811] border border-slate-800 px-3.5 py-2.5">
                <div className="text-[11px] text-slate-500">Email</div>
                <div className="text-xs font-medium text-slate-200 truncate">{currentUser.login}</div>
              </div>

              {errorMsg && (
                <div className="rounded-xl border border-rose-500/45 bg-rose-950/60 px-3.5 py-2.5 text-xs font-medium text-rose-200">
                  {errorMsg}
                </div>
              )}

              {savedBanner && (
                <div className="inline-flex w-full items-center gap-2 rounded-xl border border-emerald-400/45 bg-emerald-950/50 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                  <Check className="h-4 w-4 shrink-0 text-emerald-400" />
                  <span>Профиль сохранён и синхронизирован.</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setProfileOpen(false)}
                  className="rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800 cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Сохранение...' : 'Сохранить'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}