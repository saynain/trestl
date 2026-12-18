export const providerNames = { github: 'GitHub', gitea: 'Gitea', gitlab: 'GitLab' };
export type Provider = keyof typeof providerNames;

export interface RepositoryPolicy {
  twoWay: boolean;
  syncState: boolean;
  syncLabels: boolean;
  syncAssignees: boolean;
  defaultDestination: boolean;
  includeClosed: boolean;
  label: string;
  development: boolean;
}

export const initialPolicy: RepositoryPolicy = {
  twoWay: true,
  syncState: false,
  syncLabels: false,
  syncAssignees: false,
  defaultDestination: false,
  includeClosed: false,
  label: '',
  development: false,
};

export interface ProjectRepository {
  id: string;
  provider: Provider;
  repository: string;
  host: string;
  policy?: RepositoryPolicy;
  canWrite: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
  pending: number;
}

export interface RepositoryOption {
  name: string;
  private: boolean;
  archived: boolean;
}

export interface SyncNotice {
  id: string;
  repository: string;
  kind: 'create' | 'update' | 'comment';
  error?: string;
  conflict?: Record<string, unknown>;
  canResolve: boolean;
  body?: string;
}
