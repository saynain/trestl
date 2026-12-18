import { useEffect, useRef, useState } from 'react';
import {
  ArrowUpRight,
  ChevronRight,
  Clock3,
  FolderOpen,
  Plug,
  SlidersHorizontal,
} from 'lucide-react';
import type { AgentConnection, AgentEvent, AgentPage } from '../../shared/agent-activity';
import {
  actionLabel,
  activityGroups,
  reconcileActivity,
  changeLabel,
  outcomes,
  toolLabels,
} from '../lib/agent-activity';
import { api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { fullDateTime, hashWithoutItem, navigate, shortDateTime } from '../lib/model';
import { Select } from './Select';
import { ActionIcon, ConnectionIcon } from './AgentStrip';
import './agent-activity.css';

function historyLink(item: string, activity: string) {
  const base = hashWithoutItem(location.hash) ?? '#/agent-activity';
  return base + (base.includes('?') ? '&' : '?') + new URLSearchParams({ item, activity });
}
function connectionLabel(source: AgentConnection) {
  const origin =
    source.kind === 'token'
      ? 'API token'
      : source.kind === 'registered'
        ? 'Unverified app name'
        : 'OAuth connection';
  return [
    origin,
    source.id.slice(0, 8),
    source.scope === 'read' ? 'Read only' : source.scope === 'admin' ? 'Admin' : 'Can edit',
  ].join(' · ');
}
function EventGroup({ group }: { group: AgentEvent[] }) {
  const { openItem } = useApp();
  const [expanded, set] = useState(false);
  const e = group[0],
    source = e.connection;
  const count = group.reduce((sum, row) => sum + row.count, 0);
  const target = e.item?.title ?? e.project?.name;
  const title = target || (e.outcome === 'read' ? actionLabel(e) : e.tool.replaceAll('_', ' '));
  const summary =
    group.length > 1 && e.outcome === 'changed'
      ? count + ' changes'
      : actionLabel(e) + (count > 1 ? ' ×' + count : '');
  return (
    <li>
      <button className="agent-row" aria-expanded={expanded} onClick={() => set(!expanded)}>
        <ChevronRight size={14} aria-hidden="true" />
        <ActionIcon event={e} />
        <span className="agent-subject">
          <span>
            {e.item && <code>{e.item.identifier}</code>}
            {title}
          </span>
          {target && <small>{summary}</small>}
          {!target && e.outcome !== 'read' && <small>{summary}</small>}
          {!target && e.outcome === 'read' && count > 1 && <small>{count} calls</small>}
        </span>
        <span className="agent-source" title={connectionLabel(source)}>
          <ConnectionIcon source={source} />
          <span>
            {source.name}
            {source.kind === 'registered' && ' · Unverified'}
          </span>
        </span>
        <time dateTime={e.at} title={fullDateTime(e.at)}>
          {shortDateTime(e.at)}
        </time>
      </button>
      {expanded && (
        <div className="agent-detail">
          <div className="agent-origin">
            <span>{source.name}</span> <span>{connectionLabel(source)}</span>
            <a href={source.kind === 'token' ? '#/account-settings?tab=tokens' : '#/connect'}>
              Manage <ArrowUpRight size={12} />
            </a>
          </div>
          {group.map((row) => (
            <div key={row.id} className="agent-step">
              <time dateTime={row.at} title={fullDateTime(row.at)}>
                {new Date(row.at).toLocaleTimeString('en-GB')}
              </time>
              <div>
                <code>{row.tool}</code>{' '}
                <span>
                  {outcomes[row.outcome]}
                  {row.count > 1 ? ' ×' + row.count : ''}
                </span>
                {row.changes?.map((c) => (
                  <div key={c.field}>{changeLabel(c)}</div>
                ))}
                {row.activityId && row.item && (
                  <a href={historyLink(row.item.id, row.activityId)}>
                    View change <ArrowUpRight size={12} />
                  </a>
                )}
                {row.commentId && row.item && (
                  <a href={historyLink(row.item.id, row.commentId)}>
                    View comment <ArrowUpRight size={12} />
                  </a>
                )}
                {row.pullRequest && (
                  <a href={row.pullRequest.url} target="_blank" rel="noopener noreferrer">
                    {row.pullRequest.title} <ArrowUpRight size={12} />
                  </a>
                )}
              </div>
            </div>
          ))}
          <div className="agent-links">
            {e.item && (
              <button className="button sm" onClick={() => openItem(e.item!.id)}>
                Open {e.item.identifier}
              </button>
            )}
            {e.project && (
              <button
                className="button ghost sm"
                onClick={() => navigate('project', e.project!.id)}
              >
                <FolderOpen size={13} />
                {e.project.name}
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

export default function AgentActivity({ tab, itemId }: { tab: string; itemId?: string }) {
  const { data, uiPreferences, updateUiPreferences } = useApp();
  const all = tab === 'all';
  const [project, setProject] = useState('');
  const [connection, setConnection] = useState('');
  const [period, setPeriod] = useState('');
  const [outcome, setOutcome] = useState('');
  const [tool, setTool] = useState('');
  const [more, setMore] = useState(false);
  const [connections, setConnections] = useState<AgentConnection[]>([]);
  const [result, setResult] = useState<AgentPage>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const loadedSources = useRef(false);
  useEffect(() => {
    setResult((current) => current && { ...current, data: reconcileActivity(current.data, data) });
  }, [data]);
  const visitKey = 'trestl.agents.visit.' + data.user.id + '.' + data.workspace?.id;
  const [previous] = useState(() => {
    try {
      return localStorage.getItem(visitKey);
    } catch {
      return null;
    }
  });
  const [opened] = useState(() => new Date().toISOString());
  const params = new URLSearchParams({ view: all ? 'all' : 'changes' });
  if (itemId) params.set('item', itemId);
  if (connection) params.set('connection', connection);
  if (project) params.set('project', project);
  if (tool) params.set('tool', tool);
  if (all && outcome) params.set('outcome', outcome);
  if (period === 'previous' && previous) params.set('since', previous);
  else if (period)
    params.set('since', new Date(Date.parse(opened) - Number(period) * 86400000).toISOString());
  const query = params.toString();
  const [pages, setPages] = useState<{ query: string; cursors: string[] }>({ query, cursors: [] });
  const cursors = pages.query === query ? pages.cursors : [];
  const cursor = cursors.at(-1);
  useEffect(() => {
    if (pages.query !== query) setPages({ query, cursors: [] });
    const controller = new AbortController();
    let loading = false,
      again = false;
    const load = async (initial = false) => {
      if (loading) {
        again = true;
        return;
      }
      loading = true;
      const seq = ++generation.current;
      if (initial) setBusy(true);
      try {
        const page = await api<AgentPage>(
          '/agent-activity?' +
            query +
            (cursor ? '&cursor=' + cursor : !loadedSources.current ? '&connections=1' : ''),
          { signal: controller.signal },
        );
        if (seq !== generation.current) return;
        if (page.userId !== data.user.id) {
          setResult(undefined);
          setConnections([]);
          return;
        }
        if (page.connections) loadedSources.current = true;
        setConnections(
          (old) =>
            page.connections ?? [
              ...new Map(
                [...old, ...page.data.map((e) => e.connection)].map((c) => [c.id, c]),
              ).values(),
            ],
        );
        setResult(page);
        setError('');
        try {
          localStorage.setItem(visitKey, opened);
        } catch {}
      } catch (e) {
        if (seq !== generation.current) return;
        if (initial || (e instanceof ApiError && [401, 403, 404].includes(e.status))) {
          setResult(undefined);
          setError((e as Error).message);
        }
      } finally {
        if (seq === generation.current) {
          setBusy(false);
          loading = false;
          if (again) {
            again = false;
            void load();
          }
        }
      }
    };
    setError('');
    setResult(undefined);
    void load(true);
    const onSignal = (event: Event) => {
      if (!cursor && (all || (event as CustomEvent).detail.sync)) void load();
    };
    const clear = () => {
      generation.current++;
      controller.abort();
      setBusy(false);
      setResult(undefined);
      setConnections([]);
      setError('Sign in to see your activity.');
    };
    window.addEventListener('trestl:agent-session-ended', clear);
    window.addEventListener('trestl:agent-history', onSignal);
    return () => {
      generation.current++;
      controller.abort();
      window.removeEventListener('trestl:agent-session-ended', clear);
      window.removeEventListener('trestl:agent-history', onSignal);
    };
  }, [query, retry, cursor]);
  const groups = activityGroups(
    (result?.data ?? []).filter((e) => !project || e.project?.id === project),
  );
  const selectedItem = itemId && (data.items.find((i) => i.id === itemId) ?? result?.data[0]?.item);
  const filtered = !!(itemId || connection || project || period || tool || (all && outcome));
  return (
    <section className="page-column agent-page" aria-label="Agent activity">
      <div className="column-toolbar agent-toolbar">
        <div className="segmented" role="group" aria-label="Activity view">
          <button aria-pressed={!all} onClick={() => navigate('agent-activity', itemId)}>
            Changes
          </button>
          <button aria-pressed={all} onClick={() => navigate('agent-activity', itemId, 'all')}>
            All activity
          </button>
        </div>
        <div className="agent-filters">
          <Select
            aria-label="Connection"
            value={connection}
            icon={<Plug size={14} />}
            onChange={(e) => setConnection(e.target.value)}
          >
            <option value="">All connections</option>
            {connections.map((c) => (
              <option value={c.id} key={c.id}>
                {c.name} · {c.id.slice(0, 8)}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Time period"
            value={period}
            icon={<Clock3 size={14} />}
            onChange={(e) => setPeriod(e.target.value)}
          >
            <option value="">Last 30 days</option>
            <option value="1">Last 24 hours</option>
            <option value="7">Last 7 days</option>
            {previous && <option value="previous">Since last visit</option>}
          </Select>
          <button className="button ghost sm" aria-pressed={more} onClick={() => setMore(!more)}>
            <SlidersHorizontal size={14} />
            Filters
          </button>
        </div>
      </div>
      {more && (
        <div className="agent-filters agent-extra">
          <Select
            aria-label="Project"
            value={project}
            searchable
            onChange={(e) => setProject(e.target.value)}
          >
            <option value="">All projects</option>
            {data.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="MCP tool"
            value={tool}
            searchable
            onChange={(e) => setTool(e.target.value)}
          >
            <option value="">All tools</option>
            {Object.keys(toolLabels).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </Select>
          {all && (
            <Select
              aria-label="Outcome"
              value={outcome}
              onChange={(e) => setOutcome(e.target.value)}
            >
              <option value="">All outcomes</option>
              {Object.entries(outcomes).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </Select>
          )}
          <label>
            <input
              type="checkbox"
              checked={!uiPreferences.hideAgentHints}
              onChange={(e) => updateUiPreferences({ hideAgentHints: !e.target.checked })}
            />
            Show recent changes on items
          </label>
        </div>
      )}
      <div className="agent-caption">
        <span>
          {selectedItem ? selectedItem.identifier : itemId ? 'Work item' : 'Your MCP connections'} ·{' '}
          {result?.readsEnabled === false ? 'Read history off' : 'Up to 30 days'}
        </span>
        {filtered && (
          <button
            onClick={() => {
              setProject('');
              setConnection('');
              setTool('');
              setOutcome('');
              setPeriod('');
              if (itemId) navigate('agent-activity', undefined, tab);
            }}
          >
            Clear filters
          </button>
        )}
      </div>
      {groups.length > 0 ? (
        <ul className="agent-events">
          {groups.map((g) => (
            <EventGroup key={g[g.length - 1].id} group={g} />
          ))}
        </ul>
      ) : error ? (
        <div role="alert">
          {error}{' '}
          <button className="button sm" disabled={busy} onClick={() => setRetry((r) => r + 1)}>
            Try again
          </button>
        </div>
      ) : (
        <div className="empty-state notifications-empty" role="status">
          <h2>
            {busy
              ? 'Loading activity…'
              : cursor || result?.nextCursor
                ? 'No visible activity on this page'
                : filtered
                  ? 'No matching activity'
                  : all
                    ? 'No recent MCP activity'
                    : 'No recent changes through MCP'}
          </h2>
          {!busy && !filtered && !cursor && !result?.nextCursor && (
            <>
              <p>
                {all
                  ? 'Calls from apps using Trestl through MCP appear here.'
                  : 'Changes made through your MCP connections appear here.'}
              </p>
              <button className="button ghost" onClick={() => navigate('connect')}>
                <Plug size={15} />
                Connect apps
              </button>
            </>
          )}
        </div>
      )}
      {(cursor || result?.nextCursor) && (
        <div className="agent-pages">
          {cursor && (
            <button
              className="button sm"
              disabled={busy}
              onClick={() => setPages({ query, cursors: cursors.slice(0, -1) })}
            >
              Newer activity
            </button>
          )}
          {result?.nextCursor && (
            <button
              className="button sm"
              disabled={busy}
              onClick={() => setPages({ query, cursors: [...cursors, result.nextCursor!] })}
            >
              Older activity
            </button>
          )}
        </div>
      )}
    </section>
  );
}
