import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Bell, Calendar, CheckCircle2, Circle, Plus, Trash2 } from 'lucide-react';

export type ReminderPriority = 'high' | 'medium' | 'low';

export interface ReminderItem {
  id: string;
  title: string;
  note?: string;
  subjectName?: string;
  remindAt: string;
  priority: ReminderPriority;
  done: boolean;
  createdAt: number;
}

export const REMINDERS_STORAGE_KEY = 'priority_reminders_rb_v1';
const DATA_SYNC_EVENT = 'priority:data-updated';

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadReminders(): ReminderItem[] {
  try {
    const raw = window.localStorage.getItem(REMINDERS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ReminderItem =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as ReminderItem).id === 'string' &&
        typeof (item as ReminderItem).title === 'string'
    );
  } catch {
    return [];
  }
}

function saveReminders(items: readonly ReminderItem[]): void {
  try {
    window.localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(items));
    window.dispatchEvent(new Event(DATA_SYNC_EVENT));
  } catch {
    // ignore
  }
}

const PRIORITY_BADGE: Record<ReminderPriority, { label: string; className: string }> = {
  high: {
    label: 'Важно',
    className: 'border-rose-500/35 bg-rose-950/30 text-rose-300',
  },
  medium: {
    label: 'Обычно',
    className: 'border-amber-500/35 bg-amber-950/25 text-amber-200',
  },
  low: {
    label: 'Не срочно',
    className: 'border-slate-700 bg-slate-800/70 text-slate-300',
  },
};

export default function Reminders() {
  const [items, setItems] = useState<ReminderItem[]>(() => loadReminders());
  const [filter, setFilter] = useState<'all' | 'active' | 'done'>('active');

  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [subjectName, setSubjectName] = useState('');
  const [remindAt, setRemindAt] = useState(() => getTodayIso());
  const [priority, setPriority] = useState<ReminderPriority>('medium');

  useEffect(() => {
    const sync = () => setItems(loadReminders());
    window.addEventListener(DATA_SYNC_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(DATA_SYNC_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const updateList = (next: ReminderItem[]) => {
    setItems(next);
    saveReminders(next);
  };

  const handleCreate = (e: FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;

    const created: ReminderItem = {
      id: `rem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: cleanTitle,
      note: note.trim() || undefined,
      subjectName: subjectName.trim() || undefined,
      remindAt: remindAt || getTodayIso(),
      priority,
      done: false,
      createdAt: Date.now(),
    };

    updateList([created, ...items]);
    setTitle('');
    setNote('');
    setSubjectName('');
  };

  const toggleDone = (id: string) => {
    updateList(items.map((item) => (item.id === id ? { ...item, done: !item.done } : item)));
  };

  const removeReminder = (id: string) => {
    updateList(items.filter((item) => item.id !== id));
  };

  const filtered = useMemo(() => {
    return items.filter((item) => {
      if (filter === 'active') return !item.done;
      if (filter === 'done') return item.done;
      return true;
    });
  }, [items, filter]);

  const activeCount = useMemo(() => items.filter((i) => !i.done).length, [items]);

  return (
    <section className="mx-auto w-full max-w-4xl space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-slate-800 bg-slate-900/80 px-3 py-1 text-xs text-slate-300">
            <Bell className="h-3.5 w-3.5 text-emerald-400" />
            <span>Активных напоминаний: {activeCount}</span>
          </div>
          <h1 className="mt-2 text-2xl font-bold text-white sm:text-3xl">Напоминания</h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Контрольные, сдача работ и важные даты — синхронизируются с аккаунтом
          </p>
        </div>
      </header>

      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded-2xl border border-slate-800 bg-slate-900/60 p-4 sm:p-5"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="О чём напомнить? (например, КР по математике)"
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500 sm:col-span-2"
          />
          <input
            type="text"
            value={subjectName}
            onChange={(e) => setSubjectName(e.target.value)}
            placeholder="Предмет (необязательно)"
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
          />
          <input
            type="date"
            value={remindAt}
            onChange={(e) => setRemindAt(e.target.value)}
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Заметка (необязательно)"
            className="h-11 min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-950 px-3.5 text-sm text-white placeholder-slate-500 outline-none focus:border-emerald-500"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as ReminderPriority)}
            className="h-11 rounded-xl border border-slate-800 bg-slate-950 px-3 text-sm text-white outline-none focus:border-emerald-500"
          >
            <option value="high">Приоритет: Важно</option>
            <option value="medium">Приоритет: Обычно</option>
            <option value="low">Приоритет: Не срочно</option>
          </select>
          <button
            type="submit"
            disabled={!title.trim()}
            className="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-40"
          >
            <Plus className="h-4 w-4" />
            <span>Добавить</span>
          </button>
        </div>
      </form>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['active', 'Активные'],
            ['done', 'Выполненные'],
            ['all', 'Все'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilter(key)}
            className={`min-h-[36px] cursor-pointer rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
              filter === key
                ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700 hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-800 bg-slate-900/40 p-8 text-center text-sm text-slate-400">
          Напоминаний в этом фильтре пока нет.
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => {
            const badge = PRIORITY_BADGE[item.priority] ?? PRIORITY_BADGE.medium;
            return (
              <div
                key={item.id}
                className={`flex items-start justify-between gap-3 rounded-2xl border p-4 transition ${
                  item.done
                    ? 'border-slate-800/60 bg-slate-900/35 opacity-70'
                    : 'border-slate-800 bg-slate-900/65'
                }`}
              >
                <button
                  type="button"
                  onClick={() => toggleDone(item.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 text-left"
                >
                  {item.done ? (
                    <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  ) : (
                    <Circle className="mt-0.5 h-5 w-5 shrink-0 text-slate-500 hover:text-emerald-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-sm font-semibold ${
                          item.done ? 'text-slate-400 line-through' : 'text-white'
                        }`}
                      >
                        {item.title}
                      </span>
                      <span
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-medium ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      {item.subjectName && (
                        <span className="rounded-md border border-slate-800 bg-slate-950 px-2 py-0.5 text-[11px] text-emerald-300">
                          {item.subjectName}
                        </span>
                      )}
                    </div>
                    {item.note && <p className="mt-1 text-xs text-slate-400">{item.note}</p>}
                    <div className="mt-1.5 inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-500">
                      <Calendar className="h-3 w-3" />
                      <span>{item.remindAt}</span>
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => removeReminder(item.id)}
                  aria-label="Удалить напоминание"
                  className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition hover:bg-rose-950/40 hover:text-rose-300"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}