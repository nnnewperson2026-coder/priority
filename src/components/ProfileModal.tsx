
import {
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import { Camera, Check, Trash2, X } from 'lucide-react';
import type { AuthUser } from '../types';
import { normalizeUsername, updateUserProfileCloud } from '../auth';

interface ProfileModalProps {
  isOpen: boolean;
  currentUser: AuthUser;
  onClose: () => void;
  onUserUpdated?: (user: AuthUser) => void;
}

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

export default function ProfileModal({
  isOpen,
  currentUser,
  onClose,
  onUserUpdated,
}: ProfileModalProps) {
  const [nameInput, setNameInput] = useState(currentUser.name);
  const [usernameInput, setUsernameInput] = useState(
    currentUser.username ||
      normalizeUsername(currentUser.name || currentUser.login)
  );
  const [avatarPreview, setAvatarPreview] = useState(
    currentUser.avatarUrl || ''
  );
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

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
        onClose();
        setSavedBanner(false);
      }, 650);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-[#050811]/85 p-3 backdrop-blur-sm sm:p-4">
      <div className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-2xl border border-slate-700 bg-slate-900 p-4 shadow-2xl shadow-black/75 sm:space-y-5 sm:p-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white">Профиль</h2>
          </div>
          <button
            type="button"
            aria-label="Закрыть окно профиля"
            onClick={onClose}
            className="cursor-pointer rounded-lg p-2 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
            {avatarPreview ? (
              <img
                src={avatarPreview}
                alt="Аватар"
                className="h-16 w-16 shrink-0 rounded-full border border-slate-600 object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 select-none items-center justify-center rounded-full border border-emerald-400/45 bg-emerald-500/20 text-lg font-bold text-emerald-200">
                {getUserInitials(nameInput, currentUser.login)}
              </div>
            )}

            <div className="flex w-full flex-wrap gap-2 sm:w-auto">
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
                className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-lg border border-slate-700 bg-[#050811] px-3 py-2 text-xs font-semibold text-white hover:border-emerald-400/60"
              >
                <Camera className="h-3.5 w-3.5 text-emerald-400" />
                <span>Загрузить фото</span>
              </button>
              {avatarPreview && (
                <button
                  type="button"
                  onClick={() => setAvatarPreview('')}
                  className="inline-flex min-h-[38px] cursor-pointer items-center gap-1 rounded-lg border border-slate-800 bg-[#050811] px-2.5 py-2 text-xs text-slate-400 hover:text-rose-200"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Убрать</span>
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-200">
              Имя
            </label>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Как к вам обращаться"
              className="h-11 w-full rounded-xl border border-slate-700 bg-[#050811] px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-200">
              Юзернейм (для входа)
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-slate-400">
                @
              </span>
              <input
                type="text"
                value={usernameInput}
                onChange={(e) =>
                  setUsernameInput(
                    e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '')
                  )
                }
                placeholder="username"
                className="h-11 w-full rounded-xl border border-slate-700 bg-[#050811] py-2.5 pl-8 pr-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
              />
            </div>
            <p className="mt-1 text-[11px] leading-4 text-slate-500">
              Латинские буквы, цифры и `_` (3–20 символов). Можно войти по нему
              вместо email.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800 bg-[#050811] px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500">Email</div>
            <div className="truncate text-xs font-medium text-slate-200">
              {currentUser.login}
            </div>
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

          <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:items-center sm:justify-end">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] cursor-pointer rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-semibold text-slate-200 hover:bg-slate-800"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[40px] cursor-pointer rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              {saving ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}