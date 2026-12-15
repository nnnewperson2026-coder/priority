import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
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
    currentUser.username || normalizeUsername(currentUser.name || currentUser.login)
  );
  const [avatarPreview, setAvatarPreview] = useState(currentUser.avatarUrl || '');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [savedBanner, setSavedBanner] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setNameInput(currentUser.name);
    setUsernameInput(
      currentUser.username || normalizeUsername(currentUser.name || currentUser.login)
    );
    setAvatarPreview(currentUser.avatarUrl || '');
    setErrorMsg(null);
    setSavedBanner(false);
  }, [isOpen, currentUser]);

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
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div className="w-full max-w-md space-y-5 rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-white">Профиль</h2>
          </div>
          <button
            type="button"
            aria-label="Закрыть окно профиля"
            onClick={onClose}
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
                className="h-16 w-16 shrink-0 rounded-full border border-slate-700 object-cover"
              />
            ) : (
              <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border border-emerald-500/30 bg-emerald-500/15 text-lg font-bold text-emerald-300 select-none">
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
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-medium text-slate-200 hover:border-emerald-500/50 hover:text-white cursor-pointer"
              >
                <Camera className="h-3.5 w-3.5 text-emerald-400" />
                <span>Загрузить фото</span>
              </button>
              {avatarPreview && (
                <button
                  type="button"
                  onClick={() => setAvatarPreview('')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-slate-950/60 px-2.5 py-2 text-xs text-slate-400 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Убрать</span>
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Имя
            </label>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder="Как к вам обращаться"
              className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-medium text-slate-300">
              Юзернейм (для входа)
            </label>
            <div className="relative">
              <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-sm text-slate-500">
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
                className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2.5 pl-8 pr-3.5 text-sm text-white outline-none focus:border-emerald-500"
              />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">
              Латинские буквы, цифры и `_` (3–20 символов). Можно войти по нему вместо email.
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-slate-950/70 px-3.5 py-2.5">
            <div className="text-[11px] text-slate-500">Email</div>
            <div className="truncate text-xs text-slate-300">{currentUser.login}</div>
          </div>

          {errorMsg && (
            <div className="rounded-xl border border-rose-500/35 bg-rose-950/30 px-3.5 py-2.5 text-xs text-rose-300">
              {errorMsg}
            </div>
          )}

          {savedBanner && (
            <div className="inline-flex w-full items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-950/30 px-3.5 py-2.5 text-xs text-emerald-300">
              <Check className="h-4 w-4 shrink-0" />
              <span>Профиль сохранён и синхронизирован.</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-700 px-4 py-2.5 text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
            >
              Отмена
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
            >
              {saving ? 'Сохранение...' : 'Сохранить'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}