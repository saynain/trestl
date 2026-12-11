import { readProjectHistory } from './project-picker';

/** The sidebar section a project route belongs to. */
export type ProjectSection = 'overview' | 'work' | 'roadmap' | 'canvases' | 'resources';
export const projectSectionLabels: Record<ProjectSection, string> = {
  overview: 'Overview',
  work: 'Work',
  roadmap: 'Roadmap',
  canvases: 'Canvases',
  resources: 'Resources',
};
export function projectSection(tab: string): ProjectSection | undefined {
  if (tab === 'overview' || tab.startsWith('overview/')) return 'overview';
  if (tab === 'list' || tab === 'board' || tab === 'gantt') return 'work';
  if (tab.startsWith('roadmap')) return 'roadmap';
  if (tab === 'canvases' || tab.startsWith('canvases/')) return 'canvases';
  if (tab === 'resources') return 'resources';
  return undefined;
}
export type WorkLayout = 'list' | 'board' | 'gantt';
const workLayoutLimit = 100;
const workLayoutKey = (userId: string) => `trestl.work-layout.v1.${userId}`;
const isWorkLayout = (tab: unknown): tab is WorkLayout =>
  tab === 'list' || tab === 'board' || tab === 'gantt';

/** The work layout (list, board or gantt) last shown in each project, per profile in this browser. */
export function readWorkLayouts(userId: string): Record<string, WorkLayout> {
  try {
    const saved = JSON.parse(localStorage.getItem(workLayoutKey(userId)) || 'null');
    const layouts: Record<string, WorkLayout> = {};
    if (saved && typeof saved === 'object' && !Array.isArray(saved))
      for (const [id, tab] of Object.entries(saved)) if (id && isWorkLayout(tab)) layouts[id] = tab;
    return layouts;
  } catch {
    return {};
  }
}

/** Remembers the layout when a project's list, board or gantt tab is shown; ignores other tabs. */
export function recordWorkLayout(userId: string, projectId: string, tab: string) {
  if (!projectId || !isWorkLayout(tab)) return;
  const layouts = readWorkLayouts(userId);
  if (layouts[projectId] === tab) return;
  // Reinsert so the most recently used projects survive trimming.
  const entries = Object.entries(layouts).filter(([id]) => id !== projectId);
  entries.push([projectId, tab]);
  try {
    localStorage.setItem(
      workLayoutKey(userId),
      JSON.stringify(Object.fromEntries(entries.slice(-workLayoutLimit))),
    );
  } catch {
    /* A convenience; Work opens the list without storage. */
  }
}

/** Work opens in the layout last used for the project (list when unknown). */
export function workTab(userId: string, projectId: string): WorkLayout {
  const layout = readWorkLayouts(userId)[projectId];
  if (layout) return layout;
  // Before layouts were tracked separately, the last visited tab may still name one.
  const tab = readProjectHistory(userId).views[projectId];
  return isWorkLayout(tab) ? tab : 'list';
}
