export type Status = 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'done' | 'canceled';
export type Priority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type ItemType = 'task' | 'bug' | 'idea' | 'followup';
export type Visibility = 'workspace' | 'private';
export interface Workspace {
  id: string;
  name: string;
  kind: 'personal' | 'shared';
  ownerId: string;
  createdAt: string;
}
export interface WorkspaceMembership {
  id: string;
  workspaceId: string;
  userId: string;
  role: 'admin' | 'member';
}
export interface User {
  disabledAt?: string;
  personalWorkspaceId?: string;
  lastWorkspaceId?: string;
  workspaceId?: string;
  id: string;
  name: string;
  email: string;
  color: string;
  role: 'admin' | 'member';
}
export interface Project {
  /** Immutable verified creator; null/absent means no local creation attribution. */
  creationActorId?: string | null;
  roadmap?: Roadmap;
  workspaceId?: string;
  id: string;
  key: string;
  /** Keys the project had before. They stay reserved, so old identifiers keep working. */
  formerKeys?: string[];
  name: string;
  description: string;
  color: string;
  icon: string;
  parentId: string | null;
  lifecycle: 'ongoing' | 'fixed';
  status: 'active' | 'planned' | 'completed' | 'archived';
  startDate: string | null;
  dueDate: string | null;
  visibility: Visibility;
  ownerId: string;
  /** Project team members in addition to the owner; also grants access when private. Absent on older records. */
  memberIds?: string[];
  createdAt: string;
}
export type ProjectHealth = 'on_track' | 'at_risk' | 'off_track';
export interface ProjectUpdate {
  /** Source identity is provenance, never a verified local user. */
  importedFrom?: { authorName: string };
  /** Retains deterministic ordering when imported IDs change. */
  sortKey?: string;
  id: string;
  projectId: string;
  authorId: string;
  health: ProjectHealth;
  body: string;
  createdAt: string;
}
export type RoadmapHorizon = 'current' | 'next' | 'future' | 'deferred';
export interface RoadmapRelease {
  /** Ranked active feature IDs. The first cut entries are in scope. */
  order: string[];
  cut: number;
}
export interface RoadmapFeature {
  prerequisiteIds?: string[];
  /** Optional delivery references; omitted for editorial-only and older roadmaps. */
  projectIds?: string[];
  milestoneIds?: string[];
  itemIds?: string[];
  id: string;
  title: string;
  summary: string;
  area: string;
  horizon: RoadmapHorizon;
  status: string;
  scope: string;
  rationale: string;
  targetDate: string | null;
}
export interface Roadmap {
  release?: RoadmapRelease;
  revision: number;
  headline: string;
  reviewNote: string;
  reviewedAt: string | null;
  features: RoadmapFeature[];
}
export interface IssueSource {
  provider: import('./git').Provider;
  integrationId: string;
  repository: string;
  number: number;
  url: string;
  state: 'open' | 'closed';
  lastSyncedAt: string | null;
  connected: boolean;
}
/**
 * The app or personal API token a change came through, copied when the change was made so it
 * stays true after the connection ends. Absent for changes made in the web app.
 */
export type Via =
  | {
      kind: 'app';
      /** The app's name, as the Connect page shows it. */
      name: string;
      /** The first 8 characters of the connection's ID, as the connections list shows it. */
      connectionId: string;
    }
  | { kind: 'token'; /** The personal API token's name. */ name: string };
export interface WorkItem {
  /** Immutable verified creator; null/absent means no local creation attribution. */
  creationActorId?: string | null;
  /** The app or token the item was created through; absent when created in the web app. */
  createdVia?: Via;
  importedFrom?: { authorName: string; identifier?: string };
  /** Absent on records created before milestone linking. */
  milestoneId?: string | null;
  revision?: number;
  workspaceId?: string;
  id: string;
  identifier: string;
  /** Identifiers the item had before. Responses add it where it is shown or searched; it is not stored. */
  formerIdentifiers?: string[];
  title: string;
  description: string;
  projectId: string | null;
  parentId: string | null;
  type: ItemType;
  status: Status;
  priority: Priority;
  assigneeId: string | null;
  /** Optional for records created before timeline scheduling. */
  startDate?: string | null;
  dueDate: string | null;
  followUpDate: string | null;
  recurrence: 'daily' | 'weekly' | 'monthly' | null;
  labels: string[];
  visibility: Visibility;
  creatorId: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  position: number;
  externalUrl?: string | null;
  source?: IssueSource;
}
export interface Activity {
  importedFrom?: { authorName: string; identifier?: string };
  id: string;
  itemId: string;
  userId: string;
  kind: 'comment' | 'event';
  source?: { provider: import('./git').Provider; author: string };
  /** The app or token the change came through; absent when made in the web app. */
  via?: Via;
  body: string;
  createdAt: string;
}
export interface ActivityHeatmap {
  /** Calendar year and day boundaries are UTC. Future days have zero activity. */
  year: number;
  days: { date: string; count: number }[];
  total: number;
}
export interface Relation {
  id: string;
  itemId: string;
  targetId: string;
  kind: 'blocks' | 'related';
}
export interface ProjectRelation {
  id: string;
  itemId: string;
  projectId: string;
}
export interface MentionNotification {
  id: string;
  workspaceId: string;
  recipientId: string;
  actorId: string;
  itemId: string;
  /** Null for a description mention; otherwise the comment's activity ID. */
  activityId: string | null;
  /** The app or token the mention came through; absent when made in the web app. */
  via?: Via;
  kind: 'mention';
  createdAt: string;
  readAt: string | null;
}
export interface ResourceLink {
  id: string;
  projectId: string | null;
  itemId: string | null;
  title: string;
  url: string;
  kind: 'confluence' | 'repository' | 'link';
}
export interface SavedView {
  workspaceId?: string;
  id: string;
  name: string;
  icon: string;
  filters: Record<string, string>;
  layout: 'list' | 'board';
  userId: string;
}
export interface Milestone {
  /** Computed from linked work items visible to the caller. */
  itemIds?: string[];
  progress?: { total: number; done: number };
  revision?: number;
  id: string;
  projectId: string;
  title: string;
  dueDate: string | null;
  completed: boolean;
}
export interface Bootstrap {
  authMode?: 'local' | 'google' | 'oidc' | 'proxy';
  installation?: boolean;
  workspace?: Workspace;
  workspaces?: (Workspace & { role: User['role'] })[];
  /** Only relationships whose two endpoints are visible to the signed-in user. */
  relations?: Relation[];
  projectRelations?: ProjectRelation[];
  notifications?: MentionNotification[];
  user: User;
  users: User[];
  projects: Project[];
  projectUpdates?: ProjectUpdate[];
  items: WorkItem[];
  views: SavedView[];
  links: ResourceLink[];
  milestones: Milestone[];
  canvases?: CanvasSummary[];
  /** Only links whose canvas and target are both visible to this user. */
  canvasLinks?: CanvasLink[];
}
export interface ItemDetail {
  item: WorkItem;
  activity: Activity[];
  relations: Relation[];
  projectRelations?: ProjectRelation[];
  links: ResourceLink[];
}

/** Editable scene data, independent of the editor package on the server. */
export interface CanvasScene {
  elements: {
    id: string;
    type: string;
    x: number;
    y: number;
    width: number;
    height: number;
    [key: string]: unknown;
  }[];
  appState: { viewBackgroundColor?: string; gridSize?: number | null };
  files: Record<
    string,
    {
      id: string;
      mimeType: string;
      dataURL: string;
      created: number;
      lastRetrieved?: number;
      version?: number;
    }
  >;
}
export interface CanvasLink {
  id: string;
  workspaceId: string;
  canvasId: string;
  elementId: string;
  kind: 'item' | 'milestone';
  targetId: string;
}

export type CanvasLinkAction = { elementId: string } & (
  | { kind: 'item' | 'milestone'; targetId: string }
  | { kind: 'createItem'; title: string; milestoneId?: string | null; parentElementId?: string }
  | { kind: 'createMilestone'; title: string; dueDate?: string | null }
  | { kind: 'unlink'; linkId: string }
);

export interface ProjectCanvas {
  defaultView?: 'drawing' | 'map';
  linksRevision?: number;
  id: string;
  projectId: string;
  workspaceId: string;
  title: string;
  collectionId?: string | null;
  scene: CanvasScene;
  revision: number;
  createdBy: string;
  updatedBy: string;
  createdAt: string;
  updatedAt: string;
}
export type CanvasSummary = Omit<ProjectCanvas, 'scene'>;
export interface CanvasCollection {
  id: string;
  projectId: string;
  workspaceId: string;
  name: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}
