import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { applyAppearance, watchAppearance } from './lib/themes';
import CliLoginApproval, { CliLoginDialog } from './components/CliLoginApproval';
import OAuthConsent from './components/OAuthConsent';
const WeeklyReview = lazy(() =>
  import('./components/ProjectUpdates').then((module) => ({ default: module.WeeklyReview })),
);
import { RecentActivity } from './components/AgentStrip';
const AgentActivity = lazy(() => import('./components/AgentActivity'));
import Notifications, { NotificationBell } from './components/Notifications';
const Canvases = lazy(() => import('./components/Canvases'));
const GanttView = lazy(() => import('./components/GanttView'));
import ShortcutHelp from './components/ShortcutHelp';
import Home from './components/Home';
import { useShortcuts } from './lib/keyboard';
import { formatShortcut, shortcuts, type ItemAction } from './lib/shortcuts';
const RoadmapView = lazy(() => import('./components/Roadmap'));
import ErrorBoundary from './components/ErrorBoundary';
import { FavoriteButton } from './components/Favorites';
import { ProjectPicker, ProjectSwitcher } from './components/ProjectNavigation';
import { projectSection, projectSectionLabels, recordWorkLayout } from './lib/project-sections';
import { projectAncestors } from './lib/navigation';
import {
  openProject,
  projectDestination,
  readProjectHistory,
  recordProjectVisit,
  saveProjectHistory,
} from './lib/project-picker';
import { applyBootstrapItems } from './lib/bootstrap';
import { dragRegion, rememberedDark } from './lib/desktop-window';
import {
  Activity,
  Archive,
  Bell,
  Bookmark,
  ChartGantt,
  ChevronRight,
  CircleCheck,
  Download,
  FolderOpen,
  Home as HomeIcon,
  Hourglass,
  Inbox,
  Layers,
  Lightbulb,
  List,
  LoaderCircle,
  LockKeyhole,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Plug,
  Plus,
  Settings as SettingsIcon,
  SquareKanban,
  Trash2,
  UserRound,
  Users,
} from 'lucide-react';
import type { Bootstrap, Project, Status, WorkItem } from '../shared/types';
import { api, ApiError, fetchBootstrap, patch, post, remove } from './lib/api';
import {
  readUiPreferences,
  saveUiPreferences,
  defaultUiPreferences,
  type UiPreferences,
} from './lib/preferences';
import { AppContext, type ToastAction } from './lib/context';
import {
  filteredItems,
  hashWithoutItem,
  itemPageHash,
  navigate,
  readRoute,
  type Route,
} from './lib/model';
import { EmptyState, Logo, Modal, Segmented } from './components/ui';
import { Menu } from './components/Menu';
import { AppToaster, showToast } from './components/Toaster';
import Auth from './components/Auth';
import Sidebar from './components/Sidebar';
import CommandPalette from './components/CommandPalette';
import WorkList from './components/WorkList';
const AllProjects = lazy(() =>
  import('./components/ProjectViews').then((module) => ({ default: module.AllProjects })),
);
const Overview = lazy(() =>
  import('./components/ProjectViews').then((module) => ({ default: module.Overview })),
);
const Resources = lazy(() =>
  import('./components/ProjectViews').then((module) => ({ default: module.Resources })),
);
const ItemDetail = lazy(() => import('./components/ItemDetail'));
const ItemForm = lazy(() => import('./components/ItemForm'));
const ProjectForm = lazy(() => import('./components/ProjectForm'));
import ProjectAccess from './components/ProjectAccess';
import { ExportProject, ImportProject } from './components/ProjectTransfer';
const Settings = lazy(() => import('./components/Settings'));
const People = lazy(() => import('./components/People'));
const Connect = lazy(() => import('./components/Connect'));
export default function App() {
  const [auth, setAuth] = useState<{
    needsSetup: boolean;
    authenticated: boolean;
    authMode?: 'local' | 'google' | 'oidc' | 'proxy';
    installationName?: string;
  } | null>(null);
  const [data, setData] = useState<Bootstrap | null>(null);
  const [error, setError] = useState('');
  const [route, setRoute] = useState<Route>(readRoute);
  const [command, setCommand] = useState(false);
  const [commandMode, setCommandMode] = useState<'all' | 'items'>('all');
  const [commandItemId, setCommandItemId] = useState<string>();
  const [help, setHelp] = useState(false);
  // Trestl Desktop: a CLI asked to sign in; the native shell forwards it here without the
  // code, which the person types. One dialog however many requests arrive.
  const [cliLogin, setCliLogin] = useState(false);
  useEffect(() => {
    const show = () => setCliLogin(true);
    window.addEventListener('trestl:cli-login', show);
    return () => window.removeEventListener('trestl:cli-login', show);
  }, []);
  const [itemAction, setItemAction] = useState<ItemAction>();
  const [mobileNav, setMobileNav] = useState(false);
  const [profilePreferences, setProfilePreferences] = useState<{
    userId: string;
    value: UiPreferences;
  } | null>(null);
  const uiPreferences = profilePreferences?.value ?? defaultUiPreferences;
  const updateUiPreferences = (changes: Partial<UiPreferences>) => {
    if (!data) return;
    const value = { ...uiPreferences, ...changes };
    saveUiPreferences(data.user, value);
    setProfilePreferences({ userId: data.user.id, value });
  };
  const toggleSidebar = () => {
    if (window.matchMedia('(max-width: 760px)').matches) {
      setMobileNav((open) => !open);
    } else {
      updateUiPreferences({ zenMode: !uiPreferences.zenMode });
      setMobileNav(false);
      // Keep keyboard focus reachable when hiding a focused navigation control.
      if (document.activeElement?.closest('.sidebar')) {
        document.querySelector<HTMLButtonElement>('.sidebar-toggle')?.focus();
      }
    }
  };
  const [newItem, setNewItem] = useState<{
    projectId?: string | null;
    status?: Status;
    parentId?: string;
  } | null>(null);
  const [newProject, setNewProject] = useState<{ parentId?: string; project?: Project } | null>(
    null,
  );
  const [projectPicker, setProjectPicker] = useState<{
    anchor: HTMLElement | null;
    returnFocus: HTMLElement | null;
  } | null>(null);
  // Where focus lands once a project chosen in the picker has rendered.
  const focusAfterNavigation = useRef<HTMLElement | null>(null);
  const [exportProject, setExportProject] = useState<Project | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  // The panel scrolls internally under the fixed header.
  const pageScroll = useRef<HTMLDivElement>(null);
  const loadSequence = useRef(0);
  const bootstrapEtag = useRef<string>(undefined);
  const applyItems = useCallback((items: WorkItem[]) => {
    loadSequence.current++;
    setData((current) => current && applyBootstrapItems(current, items));
  }, []);
  const removeItems = useCallback((ids: string[]) => {
    loadSequence.current++;
    setData((current) => current && applyBootstrapItems(current, [], ids));
  }, []);
  useEffect(() => {
    if (data?.user) return watchAppearance(data.user);
    // Signed out (sign-in, setup, loading): follow the system scheme with the default palette.
    // The desktop app keeps the scheme it closed with, so its window never changes while it loads.
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const dark = rememberedDark();
    const mode = dark === undefined ? 'system' : dark ? 'dark' : 'light';
    const apply = () => applyAppearance({ mode, light: 'trestl', dark: 'trestl', custom: [] });
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [data?.user.id]);
  const toast = useCallback(
    (text: string, kind: 'success' | 'error' = 'success') => showToast(text, kind),
    [],
  );
  const toastAction = useCallback(
    (text: string, action: ToastAction, kind: 'success' | 'error' = 'success') =>
      showToast(text, kind, action),
    [],
  );
  const refresh = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      const response = await fetchBootstrap(bootstrapEtag.current);
      if (sequence !== loadSequence.current) return;
      bootstrapEtag.current = response.etag;
      const next = response.data;
      if (!next) return;
      if (sequence === loadSequence.current) {
        setProfilePreferences((current) =>
          current?.userId === next.user.id
            ? current
            : { userId: next.user.id, value: readUiPreferences(next.user) },
        );
        setData(next);
        setError('');
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        bootstrapEtag.current = undefined;
        setData(null);
        setAuth((current) => ({
          needsSetup: false,
          authenticated: false,
          authMode: current?.authMode,
          installationName: current?.installationName,
        }));
      } else throw e;
    }
  }, []);
  const checkAuth = useCallback(async () => {
    try {
      setError('');
      const state = await api<{
        needsSetup: boolean;
        authenticated: boolean;
        authMode?: 'local' | 'google' | 'oidc' | 'proxy';
        installationName?: string;
      }>('/auth/status');
      setAuth(state);
      if (state.authenticated) await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        // A proxy session can expire between page navigation and bootstrap.
        // Reload through the page router so it can start the sign-in flow.
        window.location.reload();
        return;
      }
      setError((e as Error).message);
    }
  }, [refresh]);
  useEffect(() => {
    void checkAuth();
    let acceptedHash = window.location.hash;
    const fn = () => {
      if (
        window.location.hash !== acceptedHash &&
        !window.dispatchEvent(new Event('trestl:before-navigate', { cancelable: true }))
      ) {
        window.history.replaceState(
          null,
          '',
          window.location.pathname + window.location.search + acceptedHash,
        );
        focusAfterNavigation.current?.focus({ preventScroll: true });
        focusAfterNavigation.current = null;
        return;
      }
      acceptedHash = window.location.hash;
      setRoute(readRoute());
      setProjectPicker(null);
    };
    window.addEventListener('hashchange', fn);
    return () => window.removeEventListener('hashchange', fn);
  }, [checkAuth]);
  useEffect(() => {
    if (!data) return;
    if (route.page === 'home') {
      const url = new URL(location.href);
      const requested = url.searchParams.get('item');
      if (requested) {
        url.searchParams.delete('item');
        history.replaceState(null, '', url);
        navigate('item', requested);
      }
    }
  }, [data, route.page]);
  useEffect(() => {
    if (!auth?.authenticated) return;
    const check = () => {
      if (document.visibilityState === 'visible') void refresh().catch(() => {});
    };
    const interval = window.setInterval(check, 30000);
    window.addEventListener('focus', check);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', check);
    };
  }, [auth?.authenticated, refresh]);
  useEffect(() => {
    pageScroll.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [route.page, route.id, route.tab]);
  const visitedProject =
    route.page === 'project' && !!data?.projects.some((project) => project.id === route.id);
  useEffect(() => {
    if (!data || !visitedProject || !route.id) return;
    const history = readProjectHistory(data.user.id);
    saveProjectHistory(data.user.id, recordProjectVisit(history, route.id, route.tab));
    recordWorkLayout(data.user.id, route.id, route.tab);
  }, [data?.user.id, visitedProject, route.id, route.tab]);
  useEffect(() => {
    const target = focusAfterNavigation.current;
    if (!target) return;
    focusAfterNavigation.current = null;
    let frame = 0;
    // A switched project page remounts its header, so fall back to the new switcher.
    const focus = (attempts: number) => {
      const next = target.isConnected
        ? target
        : document.querySelector<HTMLElement>('.project-switcher');
      if (next) next.focus({ preventScroll: true });
      else if (attempts) frame = requestAnimationFrame(() => focus(attempts - 1));
    };
    focus(30);
    return () => cancelAnimationFrame(frame);
  }, [route.page, route.id, route.tab]);
  const createItem = useCallback(
    (projectId?: string | null, status?: Status, parentId?: string) => {
      setNewItem({ projectId, status, parentId });
    },
    [],
  );
  const createProject = useCallback((parentId?: string) => setNewProject({ parentId }), []);
  const editProject = useCallback((project: Project) => setNewProject({ project }), []);
  // Where a full-page work item returns to: the list or view it was opened from.
  const itemReturn = useRef<string | null>(null);
  useEffect(() => {
    if (uiPreferences.itemLayout !== 'page' || !route.itemId || route.page === 'item') return;
    itemReturn.current = hashWithoutItem(location.hash);
    location.replace(itemPageHash(route.itemId, route.activityId));
  }, [uiPreferences.itemLayout, route.page, route.itemId, route.activityId]);
  const openItem = useCallback(
    (id: string, action?: ItemAction) => {
      setItemAction(action);
      if (uiPreferences.itemLayout === 'page') {
        itemReturn.current = hashWithoutItem(location.hash) ?? itemReturn.current;
        location.hash = itemPageHash(id);
        return;
      }
      const current = readRoute();
      const saved = data?.views.find((v) => v.id === current.id);
      const effectiveTab =
        current.page === 'view' &&
        saved &&
        !new URLSearchParams(location.hash.split('?')[1] || '').has('tab')
          ? saved.layout
          : current.tab;
      navigate(
        current.page === 'item' ? 'my-work' : current.page,
        current.page === 'item' ? undefined : current.id,
        effectiveTab,
        id,
      );
    },
    [data?.views, uiPreferences.itemLayout],
  );
  const showProjectPicker = (anchor: HTMLElement | null, returnFocus: HTMLElement | null) =>
    setProjectPicker((current) =>
      current && anchor && current.anchor === anchor ? null : { anchor, returnFocus },
    );
  const showCommands = (mode: 'all' | 'items' = 'all') => {
    setCommandMode(mode);
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(
      '[data-item-id]',
    );
    const hovered = document.querySelector<HTMLElement>('[data-item-id]:hover');
    setCommandItemId(route.itemId || focused?.dataset.itemId || hovered?.dataset.itemId);
    setCommand(true);
  };
  useShortcuts(
    'global',
    {
      command: () => {
        if (command) setCommand(false);
        else showCommands();
      },
      search: () => showCommands(),

      sidebar: toggleSidebar,
      dismiss: () => {
        setMobileNav(false);
      },
      help: () => setHelp((value) => !value),
      create: () => createItem(route.page === 'project' ? route.id : undefined),
      home: () => {
        setMobileNav(false);
        navigate('home');
      },
      inbox: () => {
        setMobileNav(false);
        navigate('inbox');
      },
      myWork: () => {
        setMobileNav(false);
        navigate('my-work');
      },
      projects: () => {
        setMobileNav(false);
        navigate('projects');
      },
      settings: () => {
        setMobileNav(false);
        navigate('settings');
      },
      findItem: () => showCommands('items'),
      findProject: () => {
        const onScreen = (selector: string) => {
          const element = document.querySelector<HTMLElement>(selector);
          const rect = element?.getBoundingClientRect();
          return rect && rect.width > 0 && rect.right > 0 && rect.left < window.innerWidth
            ? element
            : null;
        };
        showProjectPicker(
          onScreen('.sidebar-project-picker') ??
            onScreen('.project-switcher') ??
            onScreen('.sidebar [data-nav="projects"]'),
          document.activeElement instanceof HTMLElement ? document.activeElement : null,
        );
      },
    },
    { enabled: !!data && route.tab !== 'roadmap-present' },
  );
  if (error && !data)
    return (
      <div className="loading-screen">
        <Logo />
        <h2>Couldn’t connect to your workspace</h2>
        <p>{error}</p>
        <button className="button primary" onClick={() => checkAuth()}>
          Try again
        </button>
      </div>
    );
  if (!auth || (auth.authenticated && !data))
    return (
      <div className="loading-screen">
        <Logo />
        <LoaderCircle className="spin" size={22} />
        <p>Opening your workspace…</p>
      </div>
    );
  if (!auth.authenticated)
    return (
      <Auth
        setup={auth.needsSetup}
        proxy={auth.authMode === 'proxy'}
        mode={auth.authMode}
        installationName={auth.installationName}
        onSuccess={() => void checkAuth()}
      />
    );
  if (!data) return null;
  if (route.page === 'cli-login') return <CliLoginApproval email={data.user.email} />;
  if (route.page === 'oauth-authorize')
    return (
      <OAuthConsent
        onSignOut={() =>
          void post<{ redirectUrl?: string }>('/auth/logout', {})
            .then((result) =>
              result.redirectUrl
                ? window.location.assign(result.redirectUrl)
                : window.location.reload(),
            )
            .catch((e: Error) => toast(e.message, 'error'))
        }
      />
    );
  const project =
    route.page === 'project' ? data.projects.find((p) => p.id === route.id) : undefined;
  const view = route.page === 'view' ? data.views.find((v) => v.id === route.id) : undefined;
  const itemPage = uiPreferences.itemLayout === 'page' && route.page === 'item' && !!route.itemId;
  const pageItem = itemPage ? data.items.find((i) => i.id === route.itemId) : undefined;
  const itemProject = pageItem?.projectId
    ? data.projects.find((p) => p.id === pageItem.projectId)
    : undefined;
  const items = filteredItems(data, route);
  const title =
    project?.name ||
    view?.name ||
    (itemPage && (pageItem?.identifier ?? 'Work item')) ||
    (route.page === 'agent-activity'
      ? 'Agent activity'
      : route.page === 'people'
        ? 'People'
        : route.page === 'notifications'
          ? 'Notifications'
          : route.page === 'home'
            ? 'Home'
            : route.page === 'projects'
              ? 'Projects'
              : route.page === 'my-work'
                ? 'My work'
                : route.page === 'settings'
                  ? 'Administration'
                  : route.page === 'account-settings'
                    ? 'Account settings'
                    : route.page === 'connect'
                      ? 'Connect'
                      : route.page === 'inbox'
                        ? 'Inbox'
                        : 'Work items');
  const ancestors = project
    ? projectAncestors(data.projects, project)
    : itemProject
      ? [...projectAncestors(data.projects, itemProject), itemProject]
      : [];
  const section = project ? projectSection(route.tab) : undefined;
  const PageIcon = itemPage
    ? null
    : route.page === 'agent-activity'
      ? Activity
      : route.page === 'home'
        ? HomeIcon
        : route.page === 'inbox'
          ? Inbox
          : route.page === 'my-work'
            ? CircleCheck
            : route.page === 'notifications'
              ? Bell
              : route.page === 'projects'
                ? FolderOpen
                : route.page === 'people'
                  ? Users
                  : route.page === 'settings'
                    ? SettingsIcon
                    : route.page === 'account-settings'
                      ? UserRound
                      : route.page === 'connect'
                        ? Plug
                        : view?.filters.type === 'idea'
                          ? Lightbulb
                          : view?.filters.followUp
                            ? Hourglass
                            : view
                              ? Bookmark
                              : Layers;
  const closeItem = () => {
    if (itemPage) {
      const back = itemReturn.current;
      itemReturn.current = null;
      if (back) location.hash = back;
      else navigate('my-work');
      return;
    }
    navigate(
      route.page === 'item' ? 'my-work' : route.page,
      route.page === 'item' ? undefined : route.id,
      isBoard ? 'board' : route.tab,
    );
  };
  const presentingRoadmap = !!project && route.tab === 'roadmap-present';
  const isBoard =
    route.tab === 'board' ||
    (view?.layout === 'board' &&
      !new URLSearchParams(location.hash.split('?')[1] || '').has('tab'));
  const listLayouts = [
    { value: 'list', label: 'List', icon: <List size={14} aria-hidden="true" /> },
    { value: 'board', label: 'Board', icon: <SquareKanban size={14} aria-hidden="true" /> },
  ] as const;
  const layoutSwitch =
    project && section === 'work' ? (
      <Segmented
        label="Work layout"
        navigation
        options={[
          ...listLayouts,
          { value: 'gantt', label: 'Gantt', icon: <ChartGantt size={14} aria-hidden="true" /> },
        ]}
        value={route.tab}
        onChange={(tab) => navigate('project', project.id, tab)}
      />
    ) : route.page === 'projects' ? (
      <Segmented
        label="Project views"
        navigation
        options={[
          { value: 'all', label: 'All projects' },
          { value: 'weekly', label: 'Weekly review' },
        ]}
        value={route.tab === 'weekly' ? 'weekly' : 'all'}
        onChange={(tab) =>
          tab === 'weekly' ? navigate('projects', undefined, 'weekly') : navigate('projects')
        }
      />
    ) : !itemPage && (route.page === 'inbox' || route.page === 'my-work' || view) ? (
      <Segmented
        label="Layout"
        navigation
        options={listLayouts}
        value={isBoard ? 'board' : 'list'}
        onChange={(tab) => navigate(route.page, route.id, tab)}
      />
    ) : null;
  const closeProjectPicker = (restoreFocus: boolean) => {
    setProjectPicker(null);
    if (restoreFocus) projectPicker?.returnFocus?.focus({ preventScroll: true });
  };
  const chooseProject = (projectId: string) => {
    const returnFocus = projectPicker?.returnFocus ?? null;
    setProjectPicker(null);
    setMobileNav(false);
    const before = window.location.hash;
    focusAfterNavigation.current = returnFocus;
    navigate(
      'project',
      projectId,
      projectDestination(data, readProjectHistory(data.user.id), projectId),
    );
    if (window.location.hash === before) {
      focusAfterNavigation.current = null;
      returnFocus?.focus({ preventScroll: true });
    }
  };
  async function deleteProject() {
    if (!project) return;
    setDeleteBusy(true);
    try {
      await remove(`/projects/${project.id}`);
      await refresh();
      setConfirmDelete(false);
      navigate('projects');
      toast('Project deleted');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setDeleteBusy(false);
    }
  }
  return (
    <WorkspaceProvider
      value={{
        data,
        refresh,
        toast,
        toastAction,
        applyItems,
        removeItems,
        openItem,
        createItem,
        createProject,
        editProject,
        uiPreferences,
        updateUiPreferences,
        projectPickerAnchor: projectPicker?.anchor,
        openProjectPicker: (anchor = null) => showProjectPicker(anchor, anchor),
      }}
    >
      <div
        className={`app-shell ${mobileNav ? 'nav-open' : ''} ${uiPreferences.zenMode ? 'zen-mode' : ''} ${presentingRoadmap ? 'roadmap-presenting' : ''}`}
      >
        <Sidebar
          route={route}
          command={() => showCommands()}
          onShortcuts={() => setHelp(true)}
          onDismiss={() => setMobileNav(false)}
        />
        {mobileNav && (
          <button
            className="nav-scrim"
            aria-label="Close navigation"
            onClick={() => setMobileNav(false)}
          />
        )}
        <main className="main-area">
          <header
            className={`topbar ${route.page === 'projects' ? 'has-text-switch' : ''}`}
            data-tauri-drag-region={dragRegion()}
          >
            <button
              className="icon-button sidebar-toggle"
              aria-label={uiPreferences.zenMode ? 'Show sidebar' : 'Hide sidebar'}
              aria-expanded={!uiPreferences.zenMode}
              title={`${uiPreferences.zenMode ? 'Show sidebar' : 'Hide sidebar'} (${formatShortcut(shortcuts.sidebar.keys[0])})`}
              onClick={toggleSidebar}
            >
              <PanelLeft size={16} />
            </button>
            <button
              className="icon-button mobile-only"
              aria-label="Open navigation"
              onClick={() => setMobileNav(true)}
            >
              <PanelLeft size={16} />
            </button>
            <nav className="breadcrumbs" aria-label="Breadcrumb">
              {ancestors.map((parent) => (
                <span className="breadcrumb-ancestor" key={parent.id}>
                  <button onClick={() => openProject(data, parent.id)}>{parent.name}</button>
                  <ChevronRight size={12} aria-hidden="true" />
                </span>
              ))}
              {project ? (
                <>
                  <ProjectSwitcher project={project} />
                  {project.visibility === 'private' && (
                    <LockKeyhole
                      className="breadcrumb-lock"
                      size={12}
                      aria-label="Private project"
                    />
                  )}
                  {section && (
                    <>
                      <ChevronRight size={12} aria-hidden="true" />
                      <span className="breadcrumb-section">{projectSectionLabels[section]}</span>
                    </>
                  )}
                </>
              ) : (
                <span className="breadcrumb-page" aria-current="page">
                  {PageIcon && <PageIcon size={16} aria-hidden="true" />}
                  <span>{title}</span>
                </span>
              )}
            </nav>
            {((project && project.status !== 'archived') || view) && (
              <FavoriteButton
                entry={{ kind: project ? 'project' : 'view', id: (project || view)!.id }}
                name={title}
              />
            )}
            {project && (
              <Menu
                label="Project options"
                className="project-menu"
                items={[
                  {
                    label: 'Edit project',
                    icon: <Pencil size={15} />,
                    onSelect: () => editProject(project),
                  },
                  {
                    label: 'Add subproject',
                    icon: <Plus size={15} />,
                    onSelect: () => createProject(project.id),
                  },
                  {
                    label: 'Export project',
                    icon: <Download size={15} />,
                    onSelect: () => setExportProject(project),
                  },
                  {
                    label: project.status === 'archived' ? 'Restore project' : 'Archive project',
                    icon: <Archive size={15} />,
                    onSelect: async () => {
                      try {
                        await patch(`/projects/${project.id}`, {
                          status: project.status === 'archived' ? 'active' : 'archived',
                        });
                        await refresh();
                        toast(
                          project.status === 'archived' ? 'Project restored' : 'Project archived',
                        );
                      } catch (e) {
                        toast((e as Error).message, 'error');
                      }
                    },
                  },
                  { kind: 'separator' },
                  {
                    label: 'Delete project',
                    icon: <Trash2 size={15} />,
                    danger: true,
                    onSelect: () => setConfirmDelete(true),
                  },
                ]}
                trigger={(props) => (
                  <button
                    {...props}
                    className="icon-button"
                    aria-label="Project options"
                    title="Project options"
                  >
                    <MoreHorizontal size={16} />
                  </button>
                )}
              />
            )}
            {view && (
              <button
                className="icon-button delete-view"
                aria-label="Remove saved view"
                title="Remove saved view"
                onClick={async () => {
                  try {
                    await remove(`/views/${view.id}`);
                    await refresh();
                    navigate('my-work');
                    toast('View removed');
                  } catch (e) {
                    toast((e as Error).message, 'error');
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            )}
            {layoutSwitch && <div className="topbar-switch">{layoutSwitch}</div>}
            <div className="topbar-actions">
              {project && <ProjectAccess key={project.id} project={project} />}
              {route.page === 'projects' && (
                <>
                  <ImportProject />
                  <button
                    className="button primary"
                    title="New project"
                    onClick={() => createProject()}
                  >
                    <Plus size={15} />
                    New project
                  </button>
                </>
              )}
              <NotificationBell />
              {route.page !== 'projects' && (
                <button
                  className="icon-button topbar-compose"
                  aria-label="New item"
                  title={`New item (${formatShortcut(shortcuts.create.keys[0])})`}
                  onClick={() => createItem(project?.id)}
                >
                  <Plus size={16} />
                </button>
              )}
            </div>
          </header>
          <div className="page-scroll" ref={pageScroll}>
            <ErrorBoundary
              key={`${route.page}:${route.id}`}
              resetKey={route.tab}
              onRecover={() => void refresh().catch((e: Error) => toast(e.message, 'error'))}
            >
              <Suspense fallback={<div className="empty-state">Opening view…</div>}>
                {route.page === 'settings' || route.page === 'account-settings' ? (
                  <Settings
                    key={`${data.user.id}:${route.page}`}
                    section={route.tab}
                    scope={route.page === 'account-settings' ? 'account' : 'workspace'}
                  />
                ) : route.page === 'people' ? (
                  <People userId={route.id} />
                ) : route.page === 'connect' ? (
                  <Connect key={data.user.id} tab={route.tab} />
                ) : route.page === 'agent-activity' ? (
                  <AgentActivity key={data.user.id} itemId={route.id} tab={route.tab} />
                ) : route.page === 'notifications' ? (
                  <Notifications key={`${data.user.id}:${data.workspace?.id}`} tab={route.tab} />
                ) : route.page === 'home' ? (
                  <Home tab={route.tab} />
                ) : itemPage ? (
                  <ItemDetail
                    key={route.itemId}
                    id={route.itemId!}
                    activityId={route.activityId}
                    presentation="page"
                    onClose={closeItem}
                    initialAction={itemAction}
                    onActionHandled={() => setItemAction(undefined)}
                  />
                ) : (
                  <div className="page-body">
                    {route.page === 'projects' ? (
                      route.tab === 'weekly' ? (
                        <WeeklyReview />
                      ) : (
                        <AllProjects />
                      )
                    ) : project && route.tab === 'gantt' ? (
                      <GanttView key={project.id} project={project} items={items} />
                    ) : project &&
                      (route.tab === 'overview' || route.tab.startsWith('overview/')) ? (
                      <Overview
                        key={`${project.id}:${route.tab}`}
                        project={project}
                        items={items}
                        milestoneId={route.tab.split('/')[1]}
                      />
                    ) : project && (route.tab === 'roadmap' || presentingRoadmap) ? (
                      <RoadmapView
                        key={project.id}
                        project={project}
                        presenting={presentingRoadmap}
                      />
                    ) : project &&
                      (route.tab === 'canvases' || route.tab.startsWith('canvases/')) ? (
                      <Canvases
                        key={`${data.user.id}:${project.id}`}
                        project={project}
                        canvasId={route.tab.split('/')[1]}
                        mapRoute={route.tab.split('/').slice(2).join('/')}
                      />
                    ) : project && route.tab === 'resources' ? (
                      <Resources project={project} />
                    ) : route.page === 'project' && !project ? (
                      <EmptyState
                        title="Project not found"
                        description="It may have been removed, or you may not have access."
                        action={
                          <button className="button" onClick={() => navigate('projects')}>
                            All projects
                          </button>
                        }
                      />
                    ) : (
                      <WorkList
                        key={`${data.user.id}-${data.user.workspaceId}-${route.page}-${route.id}-${isBoard}`}
                        items={items}
                        projectId={project?.id}
                        board={isBoard}
                        initialFilters={view?.filters}
                        baseFilters={
                          route.page === 'my-work'
                            ? { scope: 'my-work' }
                            : route.page === 'inbox'
                              ? { scope: 'inbox' }
                              : {}
                        }
                      />
                    )}
                  </div>
                )}
              </Suspense>
            </ErrorBoundary>
          </div>
        </main>
      </div>
      <Suspense
        fallback={
          <div className="loading-status" role="status">
            Opening editor…
          </div>
        }
      >
        {route.itemId && uiPreferences.itemLayout !== 'page' && (
          <ErrorBoundary key={route.itemId} onRecover={closeItem}>
            <ItemDetail
              key={route.itemId}
              id={route.itemId}
              activityId={route.activityId}
              onClose={closeItem}
              initialAction={itemAction}
              onActionHandled={() => setItemAction(undefined)}
            />
          </ErrorBoundary>
        )}
        {exportProject && (
          <ExportProject project={exportProject} onClose={() => setExportProject(null)} />
        )}
        {newItem && <ItemForm {...newItem} onClose={() => setNewItem(null)} />}
        {newProject && <ProjectForm {...newProject} onClose={() => setNewProject(null)} />}
        {command && (
          <CommandPalette
            mode={commandMode}
            itemId={commandItemId}
            onHelp={() => setHelp(true)}
            onClose={() => setCommand(false)}
          />
        )}
        {help && <ShortcutHelp onClose={() => setHelp(false)} />}
        {cliLogin && <CliLoginDialog email={data.user.email} onClose={() => setCliLogin(false)} />}
        {projectPicker && (
          <ProjectPicker
            anchor={projectPicker.anchor}
            currentId={project?.id}
            onSelect={chooseProject}
            onBrowse={() => {
              setProjectPicker(null);
              setMobileNav(false);
              navigate('projects');
            }}
            onCreate={() => {
              closeProjectPicker(true);
              createProject();
            }}
            onDismiss={closeProjectPicker}
          />
        )}
        {confirmDelete && project && (
          <Modal title="Delete project?" onClose={() => setConfirmDelete(false)}>
            <div className="simple-form">
              <p>
                This permanently removes <strong>{project.name}</strong>. Move or delete its work
                items and subprojects first.
              </p>
              <div className="form-actions">
                <button className="button" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
                <button className="button danger" disabled={deleteBusy} onClick={deleteProject}>
                  Delete project
                </button>
              </div>
            </div>
          </Modal>
        )}
      </Suspense>
      <AppToaster hidden={presentingRoadmap} />
    </WorkspaceProvider>
  );
}

function WorkspaceProvider({ value, children }: React.ComponentProps<typeof AppContext.Provider>) {
  return (
    <AppContext.Provider value={value}>
      <RecentActivity key={value?.data.user.id}>{children}</RecentActivity>
    </AppContext.Provider>
  );
}
