import { useEffect, useState, type DragEvent } from 'react';
import {
  Bot,
  BookOpen,
  CalendarDays,
  CheckSquare,
  GraduationCap,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  UserCog,
  X,
} from 'lucide-react';
import Dashboard, { type DashboardPageId } from './components/Dashboard';
import AuthScreen from './components/AuthScreen';
import type { AuthUser } from './types';
import Schedule from './components/Schedule';
import Grades from './components/Grades';
import Subjects from './components/Subjects';
import Homework from './components/Homework';
import ProfileModal from './components/ProfileModal';
import AiAssistant from './components/AiAssistant';
import Flashcards from './components/Flashcards';
import TodayPlan from './components/TodayPlan';
import {
  DATA_SYNC_EVENT,
  getCachedActiveUser,
  normalizeUsername,
  pullLatestStateFromCloud,
  restoreSessionFromCloud,
  signOutCloud,
  syncUserStateToCloud,
} from './auth';

type AppPageId = DashboardPageId | 'today';

const TOP_NAV_ITEMS: Array<{
  id: AppPageId;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Главная', icon: LayoutDashboard },
  { id: 'today', label: 'Сегодня', icon: CheckSquare },
  { id: 'subjects', label: 'Предметы', icon: BookOpen },
  { id: 'schedule', label: 'Расписание', icon: CalendarDays },
  { id: 'grades', label: 'Оценки', icon: GraduationCap },
  { id: 'homework', label: 'ДЗ', icon: CheckSquare },
  { id: 'flashcards', label: 'Карточки', icon: Layers },
  { id: 'ai', label: 'ИИ-чат', icon: Bot },
];

const NAV_ORDER_STORAGE_PREFIX = 'priority_top_nav_order_v1_';

function loadOrderedNavItems(userId?: string | null) {
  try {
    const raw = window.localStorage.getItem(
      `${NAV_ORDER_STORAGE_PREFIX}${userId || 'guest'}`
    );
    if (!raw) return TOP_NAV_ITEMS;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return TOP_NAV_ITEMS;

    const mapById = new Map(TOP_NAV_ITEMS.map((item) => [item.id, item]));
    const ordered: typeof TOP_NAV_ITEMS = [];

    for (const id of parsed) {
      if (typeof id === 'string') {
        const found = mapById.get(id as AppPageId);
        if (found && !ordered.some((x) => x.id === found.id)) {
          ordered.push(found);
        }
      }
    }

    for (const item of TOP_NAV_ITEMS) {
      if (!ordered.some((x) => x.id === item.id)) {
        ordered.push(item);
      }
    }

    return ordered;
  } catch {
    return TOP_NAV_ITEMS;
  }
}

function saveOrderedNavItems(
  userId: string | null | undefined,
  items: readonly (typeof TOP_NAV_ITEMS)[number][]
) {
  try {
    window.localStorage.setItem(
      `${NAV_ORDER_STORAGE_PREFIX}${userId || 'guest'}`,
      JSON.stringify(items.map((i) => i.id))
    );
  } catch {
    // ignore
  }
}

export default function App() {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() =>
    getCachedActiveUser()
  );
  // Стартуем с Главной, а не с «Сегодня»
  const [activePage, setActivePage] = useState<AppPageId>('dashboard');
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [customNavOrder, setCustomNavOrder] = useState<{
    userKey: string;
    order: AppPageId[];
  } | null>(null);
  const [draggedId, setDraggedId] = useState<AppPageId | null>(null);
  const [dragOverId, setDragOverId] = useState<AppPageId | null>(null);

  const activeUserKey = currentUser?.id || 'guest';

  const navItems = (() => {
    const baseOrder =
      customNavOrder && customNavOrder.userKey === activeUserKey
        ? customNavOrder.order
        : loadOrderedNavItems(currentUser?.id).map((item) => item.id);

    const mapById = new Map(TOP_NAV_ITEMS.map((item) => [item.id, item]));
    const ordered: typeof TOP_NAV_ITEMS = [];

    for (const id of baseOrder) {
      const found = mapById.get(id);
      if (found && !ordered.some((x) => x.id === found.id)) {
        ordered.push(found);
      }
    }

    for (const item of TOP_NAV_ITEMS) {
      if (!ordered.some((x) => x.id === item.id)) {
        ordered.push(item);
      }
    }

    return ordered;
  })();

  useEffect(() => {
    let active = true;
    restoreSessionFromCloud().then((user) => {
      if (active && user) {
        setCurrentUser(user);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!currentUser) return;

    let debounceTimer: number | undefined;
    let isPullingFromCloud = false;

    const triggerSync = () => {
      if (isPullingFromCloud) return;
      const latestUser = getCachedActiveUser() ?? currentUser;
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void syncUserStateToCloud(latestUser);
      }, 300);
    };

    const flushNow = () => {
      window.clearTimeout(debounceTimer);
      if (isPullingFromCloud) return;
      const latestUser = getCachedActiveUser() ?? currentUser;
      void syncUserStateToCloud(latestUser);
    };

    const handleVisibilityChange = () => {
      const latestUser = getCachedActiveUser() ?? currentUser;
      if (!latestUser) return;
      if (document.visibilityState === 'hidden') {
        flushNow();
      } else if (document.visibilityState === 'visible') {
        isPullingFromCloud = true;
        void pullLatestStateFromCloud(latestUser.id).finally(() => {
          window.setTimeout(() => {
            isPullingFromCloud = false;
          }, 150);
        });
      }
    };

    window.addEventListener(DATA_SYNC_EVENT, triggerSync);
    window.addEventListener('storage', triggerSync);
    window.addEventListener('beforeunload', flushNow);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearTimeout(debounceTimer);
      window.removeEventListener(DATA_SYNC_EVENT, triggerSync);
      window.removeEventListener('storage', triggerSync);
      window.removeEventListener('beforeunload', flushNow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [currentUser]);

  const handleNavigate = (page: AppPageId) => {
    const latestUser = getCachedActiveUser() ?? currentUser;
    if (latestUser) {
      void syncUserStateToCloud(latestUser);
    }
    setActivePage(page);
    setIsMenuOpen(false);
  };

  const handleDragStart = (e: DragEvent<HTMLLIElement>, id: AppPageId) => {
    setDraggedId(id);
    e.dataTransfer.effectAllowed = 'move';
    try {
      e.dataTransfer.setData('text/plain', id);
    } catch {
      // ignore
    }
  };

  const handleDragOver = (e: DragEvent<HTMLLIElement>, targetId: AppPageId) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverId !== targetId) {
      setDragOverId(targetId);
    }
  };

  const handleDropOnItem = (e: DragEvent<HTMLLIElement>, targetId: AppPageId) => {
    e.preventDefault();
    let sourceId = draggedId;
    if (!sourceId) {
      try {
        const rawData = e.dataTransfer.getData('text/plain') as AppPageId;
        if (TOP_NAV_ITEMS.some((x) => x.id === rawData)) {
          sourceId = rawData;
        }
      } catch {
        // ignore
      }
    }

    setDragOverId(null);
    setDraggedId(null);

    if (!sourceId || sourceId === targetId) return;

    const fromIdx = navItems.findIndex((item) => item.id === sourceId);
    const toIdx = navItems.findIndex((item) => item.id === targetId);
    if (fromIdx === -1 || toIdx === -1) return;

    const updated = [...navItems];
    const [moved] = updated.splice(fromIdx, 1);
    updated.splice(toIdx, 0, moved);
    saveOrderedNavItems(currentUser?.id, updated);
    setCustomNavOrder({
      userKey: activeUserKey,
      order: updated.map((item) => item.id),
    });
  };

  const handleDragEnd = () => {
    setDraggedId(null);
    setDragOverId(null);
  };

  const handleLogout = async () => {
    const latestUser = getCachedActiveUser() ?? currentUser;
    if (latestUser) {
      await syncUserStateToCloud(latestUser);
    }
    await signOutCloud();
    setCurrentUser(null);
    setActivePage('dashboard');
    setIsMenuOpen(false);
  };

  if (!currentUser) {
    return (
      <AuthScreen
        onAuthenticated={(user: AuthUser) => {
          setCurrentUser(user);
          setActivePage('dashboard');
        }}
      />
    );
  }

  const displayUsername =
    currentUser.username ||
    normalizeUsername(currentUser.name || currentUser.login);

  const renderPage = () => {
    switch (activePage) {
      case 'dashboard':
        return (
          <Dashboard
            key={currentUser.id}
            onNavigate={handleNavigate as never}
          />
        );
      case 'today':
        return <TodayPlan key={currentUser.id} userId={currentUser.id} />;
      case 'subjects':
        return <Subjects key={currentUser.id} />;
      case 'schedule':
        return <Schedule key={currentUser.id} />;
      case 'grades':
        return <Grades key={currentUser.id} />;
      case 'homework':
        return (
          <Homework key={currentUser.id} onNavigate={handleNavigate as never} />
        );
      case 'flashcards':
        return <Flashcards key={currentUser.id} />;
      case 'ai':
        return <AiAssistant key={currentUser.id} />;
      default:
        return (
          <Dashboard
            key={currentUser.id}
            onNavigate={handleNavigate as never}
          />
        );
    }
  };

  return (
    <div className="min-h-screen w-full overflow-x-clip bg-slate-950 text-white">
      <nav className="sticky top-0 z-40 flex w-full items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-3.5 py-2.5 shadow-md shadow-black/30 md:px-5 md:py-3 lg:px-6">
        <button
          type="button"
          onClick={() => handleNavigate('dashboard')}
          className="flex shrink-0 cursor-pointer items-center gap-2 rounded-lg px-1 py-0.5 select-none transition hover:opacity-90"
        >
          <span className="font-mono text-xl font-bold tracking-tight text-white">
            Priority
          </span>
          <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
        </button>

        <button
          type="button"
          id="burger-menu"
          aria-label={isMenuOpen ? 'Закрыть меню' : 'Открыть меню'}
          aria-expanded={isMenuOpen}
          onClick={() => setIsMenuOpen((prev) => !prev)}
          className="inline-flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-slate-700/90 bg-slate-800/90 text-slate-100 transition hover:border-emerald-500/50 hover:bg-slate-800 hover:text-white min-[901px]:hidden"
        >
          {isMenuOpen ? (
            <X className="h-5 w-5" />
          ) : (
            <Menu className="h-5 w-5" />
          )}
        </button>

        <ul
          id="nav-links"
          className={`hidden shrink-0 items-center gap-0.5 xl:gap-1 min-[901px]:flex ${
            isMenuOpen
              ? '!flex absolute left-0 top-full max-h-[calc(100vh-3.75rem)] w-full flex-col overflow-y-auto border-b border-slate-800 bg-slate-900 shadow-2xl shadow-black/60'
              : ''
          }`}
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            const isDraggingThis = draggedId === item.id;
            const isDragTarget =
              dragOverId === item.id && draggedId !== item.id;

            return (
              <li
                key={item.id}
                draggable
                onDragStart={(e) => handleDragStart(e, item.id)}
                onDragOver={(e) => handleDragOver(e, item.id)}
                onDrop={(e) => handleDropOnItem(e, item.id)}
                onDragEnd={handleDragEnd}
                title="Перетащи, чтобы поменять местами"
                className={`w-full shrink-0 rounded-lg transition min-[901px]:w-auto ${
                  isDraggingThis ? 'scale-[0.98] opacity-50' : ''
                } ${
                  isDragTarget
                    ? 'bg-emerald-500/10 ring-2 ring-emerald-400/70'
                    : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`flex w-full cursor-grab items-center justify-start gap-2.5 whitespace-nowrap border-b border-slate-800/80 px-4 py-3 text-sm font-medium transition active:cursor-grabbing min-[901px]:rounded-lg min-[901px]:border-b-0 min-[901px]:px-2.5 min-[901px]:py-2 min-[901px]:text-xs ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'text-slate-200 hover:bg-slate-800/80 hover:text-white'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      isActive ? 'text-emerald-400' : 'text-slate-400'
                    }`}
                  />
                  <span>{item.label}</span>
                </button>
              </li>
            );
          })}

          <li className="flex w-full shrink-0 items-center justify-between gap-2 bg-slate-950/90 px-4 py-3 min-[901px]:ml-1.5 min-[901px]:w-auto min-[901px]:justify-center min-[901px]:gap-1.5 min-[901px]:bg-transparent min-[901px]:p-0">
            <button
              type="button"
              onClick={() => {
                setIsMenuOpen(false);
                setIsProfileOpen(true);
              }}
              className="inline-flex flex-1 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-slate-700 bg-slate-800/90 px-3 py-2 text-xs font-medium text-slate-100 transition hover:border-emerald-500/40 hover:text-white min-[901px]:flex-initial min-[901px]:rounded-lg min-[901px]:border-slate-800 min-[901px]:bg-slate-950/80 min-[901px]:px-2.5"
            >
              <UserCog className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span className="max-w-[120px] truncate">@{displayUsername}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border border-rose-500/35 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-200 transition hover:border-rose-500/60 hover:text-white min-[901px]:rounded-lg min-[901px]:border-rose-500/30 min-[901px]:bg-rose-950/20 min-[901px]:px-2.5 min-[901px]:text-rose-300"
            >
              <LogOut className="h-3.5 w-3.5 shrink-0" />
              <span>Выйти</span>
            </button>
          </li>
        </ul>
      </nav>

      <main className="w-full px-2.5 pt-3 pb-4 sm:px-6 sm:pt-4 sm:pb-6 md:px-8 md:py-5">
        {renderPage()}
      </main>

      {isProfileOpen && (
        <ProfileModal
          key={`${currentUser.id}-${currentUser.login}`}
          isOpen={isProfileOpen}
          currentUser={currentUser}
          onClose={() => setIsProfileOpen(false)}
          onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
        />
      )}
    </div>
  );
}