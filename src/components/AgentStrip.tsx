import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Activity, ChevronDown, Eye, PencilLine, CircleAlert } from 'lucide-react';
import type { AgentConnection, AgentEvent, AgentPage } from '../../shared/agent-activity';
import { agentActivityStream, api, ApiError } from '../lib/api';
import { useApp } from '../lib/context';
import { clientForName } from '../lib/connect';
import { actionLabel, activityGroups, eventAge, reconcileActivity } from '../lib/agent-activity';
import { fullDateTime, navigate } from '../lib/model';
import { AppMark } from './AppMark';
import './agent-activity.css';

export function ConnectionIcon({ source }: { source: AgentConnection }) {
  return (
    <AppMark
      client={
        source.kind === 'token'
          ? 'cli'
          : source.kind === 'registered'
            ? 'other'
            : (clientForName(source.name) ?? 'other')
      }
    />
  );
}
export function ActionIcon({ event }: { event: AgentEvent }) {
  const Icon =
    event.outcome === 'changed'
      ? PencilLine
      : event.outcome === 'read'
        ? Eye
        : event.outcome === 'replayed' || event.outcome === 'unchanged'
          ? Activity
          : CircleAlert;
  return <Icon size={14} className={'agent-action is-' + event.outcome} aria-hidden="true" />;
}
function useClock(enabled: boolean) {
  const [now, set] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => set(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [enabled]);
  return now;
}

const recentMs = 5 * 60_000;
function useLiveActivity() {
  const { refresh, data } = useApp();
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const workspace = useRef(data);
  useEffect(() => {
    workspace.current = data;
    setEvents((previous) => reconcileActivity(previous, data));
  }, [data]);
  useEffect(() => {
    let source: EventSource | undefined;
    let closed = false;
    let retry = 0,
      fallback = 0,
      schedule = 0,
      watchdog = 0;
    let busy = false,
      pending = false,
      write = false;
    let latest: string | undefined;
    let fingerprint: string | undefined;
    let nextLoad = 0;
    let controller: AbortController | undefined;
    const active = () => !closed && document.visibilityState === 'visible';
    const load = async () => {
      schedule = 0;
      if (!active()) return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      controller = new AbortController();
      const update = write;
      write = false;
      try {
        const result = await api<AgentPage>('/agent-activity?view=all&limit=12&recent=1', {
          signal: controller.signal,
        });
        if (!active()) return;
        if (result.userId !== data.user.id) {
          setEvents([]);
          stop();
          window.dispatchEvent(new Event('trestl:agent-session-ended'));
          void refresh().catch(() => {});
          return;
        }
        const rows = [
          ...new Map(
            [...result.data, ...(result.recentChanges ?? [])].map((e) => [e.id, e]),
          ).values(),
        ]
          .filter((e) => Date.now() - Date.parse(e.at) < recentMs)
          .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
        const initial = fingerprint === undefined;
        const next = result.data.map((e) => e.id + '-' + e.count).join(',');
        const missing = rows.some(
          (e) =>
            (e.item && !workspace.current.items.some((i) => i.id === e.item?.id)) ||
            (e.project && !workspace.current.projects.some((p) => p.id === e.project?.id)),
        );
        const sync = update || missing || (!initial && result.latestChange !== latest);
        const announce = sync || (!initial && next !== fingerprint);
        nextLoad = Date.now() + 1500;
        setEvents(rows);
        if (sync) {
          window.dispatchEvent(new Event('trestl:agent-change'));
          await refresh();
        }
        if (!active()) return;
        if (announce)
          window.dispatchEvent(new CustomEvent('trestl:agent-history', { detail: { sync } }));
        fingerprint = next;
        latest = result.latestChange;
      } catch (error) {
        if (!active()) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          setEvents([]);
          stop();
          window.dispatchEvent(new Event('trestl:agent-session-ended'));
          if (error.status === 401) void refresh().catch(() => {});
        } else {
          write ||= update;
          if (!fallback) offline(false);
        }
      } finally {
        busy = false;
        if (pending) {
          pending = false;
          queue();
        }
      }
    };
    const queue = () => {
      // A burst may also refresh the open item, board and activity page.
      if (!schedule && active())
        schedule = window.setTimeout(() => void load(), Math.max(250, nextLoad - Date.now()));
    };
    function stop() {
      pending = false;
      if (source) {
        source.onerror = source.onmessage = null;
        source.close();
      }
      source = undefined;
      clearTimeout(watchdog);
      clearTimeout(retry);
      clearInterval(fallback);
      clearTimeout(schedule);
      schedule = fallback = 0;
    }
    function offline(loadNow = true) {
      stop();
      if (!active()) return;
      if (loadNow) void load();
      fallback = window.setInterval(queue, 10000);
      retry = window.setTimeout(connect, 60000);
    }
    function connect() {
      stop();
      if (!active()) return;
      if (!agentActivityStream) return void load();
      if (typeof EventSource === 'undefined') return offline();
      source = new EventSource(agentActivityStream);
      watchdog = window.setTimeout(offline, 10000);
      source.onerror = () => offline();
      source.onmessage = (event) => {
        clearTimeout(watchdog);
        watchdog = window.setTimeout(offline, 45000);
        if (event.data === 'heartbeat') return;
        if (event.data === 'renew') return connect();
        if (event.data === 'ready') return void load();
        if (event.data === 'changed') write = true;
        queue();
      };
    }
    connect();
    document.addEventListener('visibilitychange', connect);
    return () => {
      closed = true;
      controller?.abort();
      stop();
      document.removeEventListener('visibilitychange', connect);
    };
  }, [refresh, data.user.id, data.workspace?.id]);
  return events;
}

const Recent = createContext<AgentEvent[]>([]);
const RecentChanges = createContext(new Map<string, AgentEvent[]>());

export function RecentActivity({ children }: { children: ReactNode }) {
  const { data, uiPreferences } = useApp();
  const events = useLiveActivity();
  const [hasRecent, setRecent] = useState(false);
  const tick = useClock(hasRecent);
  const visible = useMemo(
    () => events.filter((e) => Date.now() - Date.parse(e.at) < recentMs),
    [events, tick],
  );
  useEffect(() => setRecent(visible.length > 0), [visible.length]);
  const changes = useMemo(() => {
    const byItem = new Map<string, AgentEvent[]>();
    if (!uiPreferences.hideAgentHints)
      for (const group of activityGroups(visible)) {
        const e = group[0];
        if (e.outcome === 'changed' && e.item && !byItem.has(e.item.id))
          byItem.set(e.item.id, group);
      }
    return byItem;
  }, [visible, uiPreferences.hideAgentHints]);
  return (
    <Recent.Provider value={visible}>
      <RecentChanges.Provider value={changes}>{children}</RecentChanges.Provider>
    </Recent.Provider>
  );
}

export function AgentHint({ id }: { id: string }) {
  const group = useContext(RecentChanges).get(id);
  if (!group) return null;
  const event = group[0];
  const label =
    'via ' +
    event.connection.name +
    ' · ' +
    group.length +
    (group.length === 1 ? ' change' : ' changes') +
    ' · ' +
    eventAge(event, Date.now());
  return (
    <a
      href={'#/agent-activity/' + encodeURIComponent(id)}
      className="agent-hint"
      aria-label={'Show recent changes ' + label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      via {event.connection.name}
      <span>
        {' '}
        · {group.length}
        {group.length === 1 ? ' change' : ' changes'} · {eventAge(event, Date.now())}
      </span>
    </a>
  );
}

export default function AgentStrip({ dismiss }: { dismiss: () => void }) {
  const { data, openItem } = useApp();
  const events = useContext(Recent);
  const now = Date.now();
  const key = 'trestl.agents.expanded.' + data.user.id;
  const [expanded, setExpanded] = useState(() => {
    try {
      return localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  });
  const groups = activityGroups(events);
  const latest = groups[0]?.[0];
  if (!latest) return null;
  const view = () => {
    navigate('agent-activity', undefined, latest.outcome === 'changed' ? 'list' : 'all');
    dismiss();
  };
  return (
    <section className="agent-strip" aria-label="Recent agent activity">
      <div className="agent-strip-top">
        <button
          onClick={view}
          title={latest.connection.name + ' · ' + actionLabel(latest) + ' · Open agent activity'}
          aria-label="Open agent activity"
        >
          {expanded ? <Activity size={15} /> : <ConnectionIcon source={latest.connection} />}
          <span>{expanded ? 'Agent activity' : latest.connection.name}</span>
          {!expanded && (
            <span className="agent-strip-action">
              {groups[0].length > 1 && latest.outcome === 'changed'
                ? groups[0].length + ' changes'
                : actionLabel(latest)}
            </span>
          )}
          <time title={fullDateTime(latest.at)}>{eventAge(latest, now)}</time>
        </button>
        <button
          className="icon-button sm"
          aria-label={expanded ? 'Collapse agent activity' : 'Expand agent activity'}
          aria-expanded={expanded}
          onClick={() => {
            try {
              localStorage.setItem(key, expanded ? '0' : '1');
            } catch {}
            setExpanded(!expanded);
          }}
        >
          <ChevronDown size={14} />
        </button>
      </div>
      {expanded && (
        <div className="agent-bursts">
          {groups.slice(0, 5).map((group) => {
            const e = group[0];
            const count = group.reduce((sum, row) => sum + row.count, 0);
            return (
              <button
                key={e.id}
                title={[e.connection.name, e.item?.title, fullDateTime(e.at)]
                  .filter(Boolean)
                  .join(' · ')}
                onClick={() => {
                  if (e.item) {
                    openItem(e.item.id);
                    dismiss();
                  } else {
                    navigate('agent-activity', undefined, 'all');
                    dismiss();
                  }
                }}
              >
                <ConnectionIcon source={e.connection} />
                <span className="agent-strip-text">
                  <span>{e.connection.name}</span>
                  <span>
                    <ActionIcon event={e} />
                    {count > 1 && e.outcome === 'changed'
                      ? count + ' changes to'
                      : actionLabel(e)}{' '}
                    {e.item?.identifier}
                    {count > 1 && e.outcome !== 'changed' && ' ×' + count}
                  </span>
                </span>
                <time>{eventAge(e, now)}</time>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
