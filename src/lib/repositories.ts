import { useCallback, useEffect, useState } from 'react';
import type { ProjectRepository } from '../../shared/git';
import { api } from './api';

export function useRepositories(projectId?: string | null) {
  const [state, setState] = useState<{
    projectId: string;
    rows: ProjectRepository[];
    error?: string;
  }>();
  const [revision, refresh] = useState(0);
  const reload = useCallback(() => refresh((n) => n + 1), []);
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    api<ProjectRepository[]>('/projects/' + projectId + '/repositories', {
      signal: controller.signal,
    })
      .then((rows) => {
        if (!controller.signal.aborted) setState({ projectId, rows });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ projectId, rows: [], error: error.message });
      });
    return () => controller.abort();
  }, [projectId, revision]);
  const current = state?.projectId === projectId ? state : undefined;
  return {
    rows: current?.rows ?? [],
    error: current?.error,
    loading: !!projectId && !current,
    reload,
  };
}
