/** One authenticated MCP connection, never a credential or a presumed model/session. */
export interface AgentConnection {
  id: string;
  name: string;
  scope: 'read' | 'write' | 'admin';
  kind: 'registered' | 'metadata' | 'token';
}
export type AgentOutcome =
  'changed' | 'read' | 'unchanged' | 'replayed' | 'denied' | 'conflict' | 'failed';

export interface AgentChange {
  field: string;
  /** Only enums and dates may include values. */
  before?: string | null;
  after?: string | null;
}

export interface AgentEvent {
  id: string;
  at: string;
  connection: AgentConnection;
  tool: string;
  outcome: AgentOutcome;
  count: number;
  changes?: AgentChange[];
  item?: { id: string; identifier: string; title: string };
  project?: { id: string; name: string };
  activityId?: string;
  commentId?: string;
  pullRequest?: { id: string; title: string; url: string };
}

export interface AgentPage {
  userId: string;
  latestChange?: string;
  recentChanges?: AgentEvent[];
  data: AgentEvent[];
  nextCursor?: string;
  connections?: AgentConnection[];
  readsEnabled: boolean;
}
