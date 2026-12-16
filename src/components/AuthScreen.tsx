
import { useState, type FormEvent } from 'react';
import type { AuthUser } from '../types';
import { signInWithCloud, signUpWithCloud } from '../auth';
import { isSupabaseConfigured } from '../lib/supabase';

export interface AuthScreenProps {
  onAuthenticated: (user: AuthUser) => void;
}

function EyeIcon({ visible }: { visible: boolean }) {
  if (visible) {
    return (
      <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M3 3l18 18" strokeLinecap="round" />
        <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" strokeLinecap="round" />
        <path d="M9.9 5.1A10.9 10.9 0 0 1 12 4.8c5 0 9.27 3.11 11 7.5a11.8 11.8 0 0 1-3.1 4.4" strokeLinecap="round" />
        <path d="M6.6 6.6A11.8 11.8 0 0 0 1 12.3c1.73 4.39 6 7.5 11 7.5 2.1 0 4.06-.56 5.75-1.54" strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M1 12s4-7.5 11-7.5S23 12 23 12s-4 7.5-11 7.5S1 12 1 12Z" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export default function AuthScreen({ onAuthenticated }: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [identifier, setIdentifier] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setConfirmPassword('');
    setShowPassword(false);
    setErrorMessage(null);
    setInfoMessage(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (loading) return;

    setErrorMessage(null);
    setInfoMessage(null);

    const activeLoginValue = mode === 'login' ? identifier.trim() : email.trim();

    if (!activeLoginValue || !password.trim()) {
      setErrorMessage(
        mode === 'login'
          ? 'Введите email или юзернейм и пароль.'
          : 'Введите email и пароль.'
      );
      return;
    }

    if (password.length < 6) {
      setErrorMessage('Пароль должен содержать минимум 6 символов.');
      return;
    }

    if (mode === 'register') {
      if (!confirmPassword.trim()) {
        setErrorMessage('Повторите пароль.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMessage('Пароли не совпадают.');
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'register') {
        const res = await signUpWithCloud({ email: activeLoginValue, password });
        if (!res.ok) {
          setErrorMessage(res.error || 'Не удалось зарегистрироваться.');
          return;
        }
        if (res.info && !res.user) {
          setInfoMessage(res.info);
          return;
        }
        if (res.user) {
          onAuthenticated(res.user);
        }
      } else {
        const res = await signInWithCloud({ identifier: activeLoginValue, password });
        if (!res.ok || !res.user) {
          setErrorMessage(res.error || 'Неверный email/юзернейм или пароль.');
          return;
        }
        onAuthenticated(res.user);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050811] text-white flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-md rounded-2xl border border-slate-700/90 bg-slate-900 p-6 sm:p-8 space-y-6 shadow-2xl shadow-black/60">
        <div className="space-y-3">
          <div>
            <div className="flex items-baseline gap-1.5 select-none">
              <h1 className="font-mono text-xl font-bold tracking-tight text-white">
                Priority
              </h1>
              <span className="h-2 w-2 rounded-full bg-emerald-400 inline-block shrink-0" />
            </div>
            <p className="text-xs font-medium text-slate-400 mt-0.5">
              {mode === 'login' ? 'Вход в аккаунт' : 'Создание аккаунта'}
            </p>
          </div>

          {!isSupabaseConfigured && (
            <div className="rounded-xl border border-amber-400/45 bg-amber-950/50 px-3.5 py-2.5 text-xs font-medium text-amber-200">
              Не найдены ключи подключения к базе данных.
            </div>
          )}
        </div>

        <div className="flex gap-1.5 rounded-xl bg-[#050811] p-1 border border-slate-800">
          <button
            type="button"
            onClick={() => switchMode('login')}
            className={`flex-1 rounded-lg py-2 text-xs font-bold transition cursor-pointer ${
              mode === 'login'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Вход
          </button>
          <button
            type="button"
            onClick={() => switchMode('register')}
            className={`flex-1 rounded-lg py-2 text-xs font-bold transition cursor-pointer ${
              mode === 'register'
                ? 'bg-emerald-500 text-slate-950'
                : 'text-slate-400 hover:text-white'
            }`}
          >
            Регистрация
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'login' ? (
            <div>
              <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                Email или юзернейм
              </label>
              <input
                type="text"
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="name@example.com или username"
                className="w-full rounded-xl border border-slate-700 bg-[#050811] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                Email
              </label>
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-xl border border-slate-700 bg-[#050811] px-3.5 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-200 mb-1.5">
              Пароль
            </label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Минимум 6 символов"
                className="w-full rounded-xl border border-slate-700 bg-[#050811] pl-3.5 pr-11 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white cursor-pointer"
              >
                <EyeIcon visible={showPassword} />
              </button>
            </div>
          </div>

          {mode === 'register' && (
            <div>
              <label className="block text-xs font-semibold text-slate-200 mb-1.5">
                Повторите пароль
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Введите пароль ещё раз"
                  className="w-full rounded-xl border border-slate-700 bg-[#050811] pl-3.5 pr-11 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-400"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white cursor-pointer"
                >
                  <EyeIcon visible={showPassword} />
                </button>
              </div>
            </div>
          )}

          {errorMessage && (
            <div className="rounded-xl border border-rose-500/45 bg-rose-950/60 px-3.5 py-2.5 text-xs font-medium text-rose-200">
              {errorMessage}
            </div>
          )}

          {infoMessage && (
            <div className="rounded-xl border border-emerald-400/45 bg-emerald-950/50 px-3.5 py-2.5 text-xs font-medium text-emerald-200">
              {infoMessage}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-xl bg-emerald-500 px-4 py-3 text-sm font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
          >
            {loading
              ? 'Загрузка...'
              : mode === 'login'
              ? 'Войти'
              : 'Зарегистрироваться'}
          </button>
        </form>
      </div>
    </div>
  );
}