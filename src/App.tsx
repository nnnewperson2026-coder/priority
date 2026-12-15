import { useEffect, useState } from 'react';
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
import Dashboard from './components/Dashboard';
import AuthScreen from './components/AuthScreen';
import type { AuthUser, PageId } from './types';
import Schedule from './components/Schedule';
import Grades from './components/Grades';
import Subjects from './components/Subjects';
import Homework from './components/Homework';
import ProfileModal from './components/ProfileModal';
import AiAssistant from './components/AiAssistant';
import Flashcards from './components/Flashcards';
import {
  getCachedActiveUser,
  normalizeUsername,
  restoreSessionFromCloud,
  signOutCloud,
  syncUserStateToCloud,
} from './auth';

const TOP_NAV_ITEMS: Array<{ id: PageId; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Главная', icon: LayoutDashboard },
  { id: 'subjects', label: 'Предметы', icon: BookOpen },
  { id: 'schedule', label: 'Расписание', icon: CalendarDays },
  { id: 'grades', label: 'Оценки', icon: GraduationCap },
  { id: 'homework', label: 'ДЗ', icon: CheckSquare },
  { id: 'flashcards', label: 'Карточки', icon: Layers },
  { id: 'ai', label: 'ИИ-чат', icon: Bot },
];

export default function App() {
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => getCachedActiveUser());
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);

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

    const triggerSync = () => {
      const latestUser = getCachedActiveUser() ?? currentUser;
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        void syncUserStateToCloud(latestUser);
      }, 500);
    };

    const handleBeforeUnload = () => {
      window.clearTimeout(debounceTimer);
      const latestUser = getCachedActiveUser() ?? currentUser;
      void syncUserStateToCloud(latestUser);
    };

    window.addEventListener('priority:data-updated', triggerSync);
    window.addEventListener('storage', triggerSync);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      window.clearTimeout(debounceTimer);
      window.removeEventListener('priority:data-updated', triggerSync);
      window.removeEventListener('storage', triggerSync);
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [currentUser]);

  const handleNavigate = (page: PageId) => {
    const latestUser = getCachedActiveUser() ?? currentUser;
    if (latestUser) {
      void syncUserStateToCloud(latestUser);
    }
    setActivePage(page);
    setIsMenuOpen(false);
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
        onAuthenticated={(user) => {
          setCurrentUser(user);
          setActivePage('dashboard');
        }}
      />
    );
  }

  const displayUsername =
    currentUser.username || normalizeUsername(currentUser.name || currentUser.login);

  const renderPage = () => {
    switch (activePage) {
      case 'dashboard':
        return <Dashboard key={currentUser.id} />;
      case 'subjects':
        return <Subjects key={currentUser.id} />;
      case 'schedule':
        return <Schedule key={currentUser.id} />;
      case 'grades':
        return <Grades key={currentUser.id} />;
      case 'homework':
        return <Homework key={currentUser.id} onNavigate={handleNavigate} />;
      case 'flashcards':
        return <Flashcards key={currentUser.id} />;
      case 'ai':
        return <AiAssistant key={currentUser.id} />;
      default:
        return <Dashboard key={currentUser.id} />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <nav className="relative z-40 flex items-center justify-between gap-4 border-b border-slate-800 bg-slate-900/95 px-4 py-3.5 backdrop-blur md:px-8">
        <button
          type="button"
          onClick={() => handleNavigate('dashboard')}
          className="flex shrink-0 items-baseline gap-1.5 select-none cursor-pointer"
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
          className="inline-flex items-center justify-center rounded-lg border border-slate-800 bg-slate-950/70 p-2 text-slate-200 transition hover:border-slate-700 hover:text-white min-[901px]:hidden cursor-pointer"
        >
          {isMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>

        <ul
          id="nav-links"
          className={`hidden items-center gap-1 lg:gap-2 min-[901px]:flex ${
            isMenuOpen
              ? '!flex absolute left-0 top-full w-full flex-col gap-0 border-b border-slate-800 bg-slate-900 shadow-2xl shadow-black/40'
              : ''
          }`}
        >
          {TOP_NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activePage === item.id;
            return (
              <li key={item.id} className="w-full min-[901px]:w-auto">
                <button
                  type="button"
                  onClick={() => handleNavigate(item.id)}
                  className={`flex w-full items-center justify-center gap-2 border-b border-slate-800/70 px-4 py-3.5 text-sm font-medium transition min-[901px]:justify-start min-[901px]:rounded-lg min-[901px]:border-b-0 min-[901px]:px-3 min-[901px]:py-2 cursor-pointer ${
                    isActive
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${isActive ? 'text-emerald-400' : ''}`} />
                  <span>{item.label}</span>
                </button>
              </li>
            );
          })}

          <li className="flex w-full items-center justify-center gap-2 border-t border-slate-800 bg-slate-950/50 px-4 py-3 min-[901px]:ml-2 min-[901px]:w-auto min-[901px]:border-t-0 min-[901px]:bg-transparent min-[901px]:p-0">
            <button
              type="button"
              onClick={() => {
                setIsMenuOpen(false);
                setIsProfileOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-950/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-700 hover:text-white cursor-pointer"
            >
              <UserCog className="h-3.5 w-3.5 text-emerald-400" />
              <span className="max-w-[120px] truncate">@{displayUsername}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-950/20 px-3 py-2 text-xs font-medium text-rose-300 transition hover:border-rose-500/50 hover:text-rose-200 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Выйти</span>
            </button>
          </li>
        </ul>
      </nav>

      <main className="min-w-0 overflow-x-hidden p-4 sm:p-6 md:p-8">
        {renderPage()}
      </main>

      <ProfileModal
        isOpen={isProfileOpen}
        currentUser={currentUser}
        onClose={() => setIsProfileOpen(false)}
        onUserUpdated={(updatedUser) => setCurrentUser(updatedUser)}
      />
    </div>
  );
}