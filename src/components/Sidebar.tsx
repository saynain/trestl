import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  Activity,
  Bell,
  Bookmark,
  ChevronsUpDown,
  CircleCheck,
  FolderOpen,
  Home,
  Inbox,
  Keyboard,
  LayoutDashboard,
  Link2,
  ListChecks,
  LockKeyhole,
  LogOut,
  Map as MapIcon,
  PanelLeftClose,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shapes,
  SquarePen,
  UserRound,
  Users,
} from 'lucide-react';
import type { Project } from '../../shared/types';
import { useApp } from '../lib/context';
import { navigate, type Route, isDone } from '../lib/model';
import { favoriteEntries } from '../lib/navigation';
import { openProject, readProjectHistory } from '../lib/project-picker';
import { projectSection, workTab, type ProjectSection } from '../lib/project-sections';
import { formatShortcut, shortcuts } from '../lib/shortcuts';
import { windowAction, windowFrame } from '../lib/desktop-window';
import AgentStrip from './AgentStrip';
import { FavoritesDialog } from './Favorites';
import { Avatar, Brand, ProjectIcon } from './ui';
import { post } from '../lib/api';
import {
  SIDEBAR_WIDTH,
  clampSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
} from '../lib/preferences';

const projectSections: {
  id: ProjectSection;
  label: string;
  icon: typeof LayoutDashboard;
  tab: string;
}[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, tab: 'overview' },
  { id: 'work', label: 'Work', icon: ListChecks, tab: 'list' },
  { id: 'roadmap', label: 'Roadmap', icon: MapIcon, tab: 'roadmap' },
  { id: 'canvases', label: 'Canvases', icon: Shapes, tab: 'canvases' },
  { id: 'resources', label: 'Resources', icon: Link2, tab: 'resources' },
];

type AppData = ReturnType<typeof useApp>['data'];

/** The project the sidebar shows: the one on screen, else the most recently opened. */
function sidebarProject(data: AppData, route: Route): Project | undefined {
  const accessible = (id?: string | null) =>
    id ? data.projects.find((p) => p.id === id && p.status !== 'archived') : undefined;
  if (route.page === 'project') {
    const onScreen = data.projects.find((p) => p.id === route.id);
    if (onScreen) return onScreen;
  }
  if (route.page === 'view') {
    const view = data.views.find((v) => v.id === route.id);
    const project = accessible(view?.filters.projectId);
    if (project) return project;
  }
  for (const id of readProjectHistory(data.user.id).recent) {
    const project = accessible(id);
    if (project) return project;
  }
  return undefined;
}

const shortcutHint = (label: string, keys?: string) =>
  keys ? `${label} (${formatShortcut(keys)})` : label;

export default function Sidebar({
  route,
  command,
  onDismiss,
  onShortcuts,
}: {
  route: Route;
  command: () => void;
  onDismiss: () => void;
  onShortcuts: () => void;
}) {
  const { data, uiPreferences, toast, createItem, projectPickerAnchor, openProjectPicker } =
    useApp();
  const [managingFavorites, setManagingFavorites] = useState(false);
  const favoritesTrigger = useRef<HTMLButtonElement>(null);
  const favorites = favoriteEntries(data, uiPreferences.favorites);
  const [accountMenu, setAccountMenu] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const accountRoot = useRef<HTMLDivElement>(null);
  const accountTrigger = useRef<HTMLButtonElement>(null);
  const accountSettings = useRef<HTMLButtonElement>(null);
  const pickerTrigger = useRef<HTMLButtonElement>(null);
  const project = sidebarProject(data, route);
  const aside = useRef<HTMLElement>(null);
  const [width, setWidth] = useState(() => readSidebarWidth(data.user));
  const [resizing, setResizing] = useState(false);
  function commitWidth(next: number) {
    setWidth(next);
    saveSidebarWidth(data.user, next);
  }
  const pickerOpen = !!pickerTrigger.current && projectPickerAnchor === pickerTrigger.current;
  useEffect(() => {
    if (!accountMenu) return;
    accountSettings.current?.focus();
    const closeOutside = (event: PointerEvent) => {
      if (!accountRoot.current?.contains(event.target as Node)) setAccountMenu(false);
    };
    const closeEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setAccountMenu(false);
        accountTrigger.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeEscape, true);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeEscape, true);
    };
  }, [accountMenu]);
  async function signOut() {
    setSigningOut(true);
    try {
      const result = await post<{ redirectUrl?: string }>('/auth/logout', {});
      if (result.redirectUrl) window.location.assign(result.redirectUrl);
      else window.location.reload();
    } catch (error) {
      toast(
        error instanceof Error ? error.message : 'Could not sign out. Please try again.',
        'error',
      );
      setSigningOut(false);
    }
  }
  const go = (page: string, id?: string, tab = 'list') => {
    navigate(page, id, tab);
    onDismiss();
  };
  const inboxCount = data.items.filter(
    (i) => !i.projectId && i.creatorId === data.user.id && !isDone(i),
  ).length;
  const unread = (data.notifications ?? []).filter((n) => !n.readAt).length;
  const here = !!project && route.page === 'project' && route.id === project.id;
  const currentSection = here ? projectSection(route.tab) : undefined;
  const subprojects = project
    ? data.projects.filter((p) => p.parentId === project.id && p.status !== 'archived')
    : [];
  const projectViews = project
    ? data.views.filter((view) => view.filters.projectId === project.id)
    : [];
  const navItem = (
    page: string,
    label: string,
    Icon: typeof Home,
    options: { count?: number; unread?: boolean; title?: string; tab?: string } = {},
  ) => {
    const active = route.page === page;
    return (
      <button
        className={`nav-item ${active ? 'active' : ''}`}
        aria-current={active ? 'page' : undefined}
        onClick={() => go(page, undefined, options.tab)}
        title={options.title}
        data-nav={page}
      >
        <Icon size={16} />
        <span>{label}</span>
        {!!options.count && (
          <span className={`nav-count ${options.unread ? 'unread' : ''}`}>{options.count}</span>
        )}
      </button>
    );
  };
  return (
    <>
      <aside
        ref={aside}
        className="sidebar"
        style={{ '--sidebar-width': `${width}px` } as CSSProperties}
      >
        {import.meta.env.VITE_TRESTL_DESKTOP === 'true' && (
          <div className="desktop-sidebar-drag-area" data-tauri-drag-region aria-hidden="true" />
        )}
        <div className="sidebar-header">
          <a
            className="sidebar-home"
            href="#/home"
            aria-label={`${data.workspace?.name ?? 'Trestl'} home`}
            onClick={onDismiss}
          >
            <Brand small />
          </a>
          <button
            className="icon-button sm"
            aria-label="Search"
            title={shortcutHint('Search', shortcuts.command.keys[0])}
            onClick={command}
          >
            <Search size={15} />
          </button>
          <button
            className="icon-button bordered sidebar-compose"
            aria-label="New item"
            title={shortcutHint('New item', shortcuts.create.keys[0])}
            onClick={() => {
              createItem(route.page === 'project' ? route.id : undefined);
              onDismiss();
            }}
          >
            <SquarePen size={14} />
          </button>
          <button
            className="icon-button sm mobile-only"
            aria-label="Close navigation"
            onClick={onDismiss}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>
        {data.workspace?.name && (
          <div className="sidebar-installation" title={data.workspace.name}>
            {data.workspace.name}
          </div>
        )}
        <nav className="main-nav" aria-label="Workspace navigation">
          {navItem('home', 'Home', Home, { title: shortcutHint('Home', shortcuts.home.keys[0]) })}
          {navItem('inbox', 'Inbox', Inbox, {
            count: inboxCount,
            title: shortcutHint('Inbox', shortcuts.inbox.keys[0]),
          })}
          {navItem('my-work', 'My work', CircleCheck, {
            title: shortcutHint('My work', shortcuts.myWork.keys[0]),
          })}
          {navItem('notifications', 'Notifications', Bell, { count: unread, unread: true })}
          {navItem('projects', 'Projects', FolderOpen, {
            title: shortcutHint('All projects', shortcuts.projects.keys[0]),
          })}
          {navItem('people', 'People', Users)}
        </nav>
        <div className="sidebar-scroll">
          <section className="sidebar-section sidebar-project" aria-label="Project">
            <div className="nav-section-title">
              <span>Project</span>
            </div>
            <button
              ref={pickerTrigger}
              className="sidebar-project-picker"
              aria-haspopup="dialog"
              aria-expanded={pickerOpen}
              aria-controls={pickerOpen ? 'project-picker' : undefined}
              aria-label={project ? `Project: ${project.name}. Switch project` : 'Choose a project'}
              title={shortcutHint('Switch project', shortcuts.findProject.keys[0])}
              onClick={() => openProjectPicker(pickerTrigger.current)}
            >
              <span
                className="sidebar-project-icon"
                style={project ? { background: `${project.color}24` } : undefined}
              >
                {project ? <ProjectIcon project={project} size={13} /> : <FolderOpen size={13} />}
              </span>
              <span className="sidebar-project-name">{project?.name ?? 'Choose a project'}</span>
              {project?.visibility === 'private' && (
                <LockKeyhole className="sidebar-project-lock" size={12} aria-hidden="true" />
              )}
              <ChevronsUpDown className="sidebar-project-chevron" size={14} aria-hidden="true" />
            </button>
            {project && (
              <>
                <nav className="project-sections" aria-label={`${project.name} sections`}>
                  {projectSections.map((section) => {
                    const active = currentSection === section.id;
                    return (
                      <button
                        key={section.id}
                        className={`nav-item ${active ? 'active' : ''}`}
                        aria-current={active ? 'page' : undefined}
                        onClick={() =>
                          go(
                            'project',
                            project.id,
                            section.id === 'work' ? workTab(data.user.id, project.id) : section.tab,
                          )
                        }
                      >
                        <section.icon size={16} />
                        <span>{section.label}</span>
                      </button>
                    );
                  })}
                </nav>
                {subprojects.length > 0 && (
                  <nav className="project-sections" aria-label={`Subprojects of ${project.name}`}>
                    {subprojects.map((child) => (
                      <button
                        key={child.id}
                        className="nav-item"
                        title={child.name}
                        onClick={() => {
                          openProject(data, child.id);
                          onDismiss();
                        }}
                      >
                        <ProjectIcon project={child} size={15} />
                        <span>{child.name}</span>
                      </button>
                    ))}
                  </nav>
                )}
                {projectViews.length > 0 && (
                  <nav className="project-sections" aria-label={`${project.name} saved views`}>
                    {projectViews.map((view) => {
                      const active = route.page === 'view' && route.id === view.id;
                      return (
                        <button
                          key={view.id}
                          className={`nav-item ${active ? 'active' : ''}`}
                          aria-current={active ? 'page' : undefined}
                          title={view.name}
                          onClick={() => go('view', view.id, view.layout)}
                        >
                          <Bookmark size={15} />
                          <span>{view.name}</span>
                        </button>
                      );
                    })}
                  </nav>
                )}
              </>
            )}
          </section>
          <section
            className={`sidebar-section sidebar-favorites ${favorites.length ? '' : 'is-empty'}`}
            aria-label="Favorites"
          >
            <div className="nav-section-title">
              <span>Favorites</span>
              <button
                ref={favoritesTrigger}
                className="icon-button sm"
                onClick={() => setManagingFavorites(true)}
                aria-label="Manage favorites"
                title="Manage favorites"
              >
                <Plus size={14} />
              </button>
            </div>
            {favorites.length > 0 && (
              <nav aria-label="Favorites">
                {favorites.map((favorite) => {
                  const active = route.page === favorite.kind && route.id === favorite.id;
                  return (
                    <button
                      key={`${favorite.kind}:${favorite.id}`}
                      className={`nav-item ${active ? 'active' : ''}`}
                      title={favorite.name}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => {
                        if (favorite.view) go('view', favorite.id, favorite.view.layout);
                        else {
                          openProject(data, favorite.id);
                          onDismiss();
                        }
                      }}
                    >
                      {favorite.project ? (
                        <ProjectIcon project={favorite.project} size={15} />
                      ) : (
                        <Bookmark size={15} />
                      )}
                      <span>{favorite.name}</span>
                    </button>
                  );
                })}
              </nav>
            )}
          </section>
        </div>
        <AgentStrip key={data.user.id} dismiss={onDismiss} />
        <div className="sidebar-footer">
          <div
            className="sidebar-account"
            ref={accountRoot}
            onBlur={(event) => {
              // WebKit blurs buttons to the page before a mouse click; the outside
              // pointer handler covers that case. Keep the menu alive for its click.
              if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget))
                setAccountMenu(false);
            }}
          >
            {accountMenu && (
              <div className="sidebar-account-popover" id="sidebar-account-options">
                <div className="sidebar-account-info">
                  <strong>{data.user.name}</strong>
                  <span>{data.user.email}</span>
                </div>
                <button
                  ref={accountSettings}
                  className="menu-item"
                  onClick={() => {
                    setAccountMenu(false);
                    go('account-settings', undefined, 'profile');
                  }}
                >
                  <UserRound size={15} />
                  Account settings
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setAccountMenu(false);
                    go('people', data.user.id);
                  }}
                >
                  <Activity size={15} />
                  My activity
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setAccountMenu(false);
                    go('agent-activity');
                  }}
                >
                  <Activity size={15} /> Agent activity
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setAccountMenu(false);
                    go('connect');
                  }}
                >
                  <Plug size={15} />
                  Connect apps
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    setAccountMenu(false);
                    onDismiss();
                    onShortcuts();
                  }}
                >
                  <Keyboard size={15} />
                  Keyboard shortcuts
                  <kbd>?</kbd>
                </button>
                {['page', 'compositor'].includes(windowFrame() ?? '') && (
                  <>
                    <div className="menu-separator" role="separator" />
                    <button
                      className="menu-item"
                      onClick={() => {
                        setAccountMenu(false);
                        void windowAction('updates');
                      }}
                    >
                      <RefreshCw size={15} />
                      Check for updates…
                    </button>
                    <button
                      className="menu-item"
                      onClick={() => {
                        setAccountMenu(false);
                        void windowAction('data');
                      }}
                    >
                      <FolderOpen size={15} />
                      Open data folder
                    </button>
                  </>
                )}
                <div className="menu-separator" role="separator" />
                <button className="menu-item" disabled={signingOut} onClick={() => void signOut()}>
                  <LogOut size={15} />
                  {signingOut ? 'Signing out…' : 'Sign out'}
                </button>
              </div>
            )}
            <button
              ref={accountTrigger}
              className={`sidebar-user ${route.page === 'account-settings' ? 'active' : ''}`}
              aria-label={`Account menu for ${data.user.name}`}
              aria-expanded={accountMenu}
              aria-controls="sidebar-account-options"
              onClick={() => {
                setAccountMenu((open) => !open);
              }}
            >
              <Avatar user={data.user} size={22} />
              <span className="sidebar-user-name">{data.user.name}</span>
            </button>
          </div>
          <button
            className={`icon-button sidebar-admin ${route.page === 'connect' ? 'active' : ''}`}
            aria-label="Connect apps"
            aria-current={route.page === 'connect' ? 'page' : undefined}
            title="Connect apps"
            onClick={() => go('connect')}
          >
            <Plug size={16} />
          </button>
          <button
            className={`icon-button sidebar-admin ${route.page === 'settings' ? 'active' : ''}`}
            aria-label="Administration"
            aria-current={route.page === 'settings' ? 'page' : undefined}
            title={shortcutHint('Administration', shortcuts.settings.keys[0])}
            onClick={() => go('settings', undefined, 'general')}
          >
            <Settings size={16} />
          </button>
        </div>
        <div
          className={`sidebar-resize-handle ${resizing ? 'is-resizing' : ''}`}
          aria-hidden="true"
          title="Drag to resize. Double-click to reset."
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            const handle = event.currentTarget;
            handle.setPointerCapture(event.pointerId);
            const startX = event.clientX;
            const startWidth = width;
            let next = width;
            setResizing(true);
            document.body.classList.add('sidebar-resizing');
            const move = (e: PointerEvent) => {
              next = clampSidebarWidth(startWidth + e.clientX - startX);
              // Write straight to the element: no React render per pointer move.
              aside.current?.style.setProperty('--sidebar-width', `${next}px`);
            };
            const end = () => {
              handle.removeEventListener('pointermove', move);
              handle.removeEventListener('pointerup', end);
              handle.removeEventListener('pointercancel', end);
              document.body.classList.remove('sidebar-resizing');
              setResizing(false);
              commitWidth(next);
            };
            handle.addEventListener('pointermove', move);
            handle.addEventListener('pointerup', end);
            handle.addEventListener('pointercancel', end);
          }}
          onDoubleClick={() => {
            aside.current?.style.setProperty('--sidebar-width', `${SIDEBAR_WIDTH.default}px`);
            commitWidth(SIDEBAR_WIDTH.default);
          }}
        />
      </aside>
      {managingFavorites && (
        <FavoritesDialog
          onClose={() => {
            setManagingFavorites(false);
            window.requestAnimationFrame(() => favoritesTrigger.current?.focus());
          }}
        />
      )}
    </>
  );
}
