import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleCheck,
  Copy,
  FileCode,
  Info,
  Loader2,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { version as cliVersion } from '../../package.json';
import { useApp } from '../lib/context';
import { api, ApiError, remove } from '../lib/api';
import {
  clientForName,
  clientNames,
  connectGuide,
  connectionLifetime,
  connectionSummary,
  connectRequests,
  connectTabs,
  infoUnavailable,
  initialClient,
  otherClients,
  readConnectTab,
  requestActions,
  saveConnectTab,
  tabOf,
  type ConnectClient,
  type Guide,
  type McpInfo,
  type OtherClient,
} from '../lib/connect';
import { fullDateTime, navigate, shortDate } from '../lib/model';
import { AppMark } from './AppMark';
import { Avatar, Logo, Modal } from './ui';
import { Disclosure } from './Disclosure';
import './settings.css';
import './connect.css';

type Connection = {
  id: string;
  clientName: string;
  clientUri?: string | null;
  redirectHost: string;
  /** `registered`: the app chose its own name (dynamic registration); nothing verified it. */
  clientKind?: 'registered' | 'metadata';
  scope: string;
  createdAt: string;
  lastUsedAt?: string | null;
  /** When the connection ends; absent on servers without connection expiry. */
  expiresAt?: string | null;
};
type AdminConnection = Connection & { user: { id: string; name: string; email: string } };

/** Copies text, also on plain-HTTP origins where the async clipboard is unavailable. */
async function copyText(text: string) {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* Fall back to a selection below. */
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  const focused = document.activeElement as HTMLElement | null;
  document.body.append(area);
  area.select();
  let done = false;
  try {
    done = document.execCommand('copy');
  } catch {
    done = false;
  }
  area.remove();
  focused?.focus({ preventScroll: true });
  return done;
}

/** Copy with confirmation in place: the icon becomes a check for 1.5s and "Copied" is announced. */
function useCopy(text: string) {
  const { toast } = useApp();
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  async function copy() {
    if (await copyText(text)) {
      setCopied(true);
      announce('Copied');
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1500);
    } else toast('Could not copy. Select the text and copy it yourself.', 'error');
  }
  return { copied, copy };
}
let announcer: ((message: string) => void) | null = null;
function announce(message: string) {
  announcer?.(message);
}

function CopyButton({
  text,
  label,
  labelled = false,
  children,
  className = '',
  icon: Rest = Copy,
}: {
  text: string;
  label: string;
  labelled?: boolean;
  /** The icon at rest; a check replaces it once copied. */
  icon?: typeof Copy;
  /** The visible label of a labelled button; "Copy" by default. */
  children?: ReactNode;
  className?: string;
}) {
  const { copied, copy } = useCopy(text);
  const Icon = copied ? Check : Rest;
  if (labelled)
    return (
      <button
        type="button"
        className={`button sm connect-copy ${copied ? 'is-copied' : ''} ${className}`}
        onClick={() => void copy()}
        aria-label={label}
      >
        <Icon size={14} aria-hidden="true" />
        {copied ? 'Copied' : (children ?? 'Copy')}
      </button>
    );
  return (
    <button
      type="button"
      className={`icon-button sm connect-copy ${copied ? 'is-copied' : ''} ${className}`}
      onClick={() => void copy()}
      aria-label={label}
      title={copied ? 'Copied' : label}
    >
      <Icon size={14} aria-hidden="true" />
    </button>
  );
}

/** A command with break opportunities after slashes and commas, so long URLs and JSON can wrap. */
function CommandText({ line }: { line: string }) {
  return (
    <>
      {line.split(' ').map((token, index) => (
        <Fragment key={index}>
          {index > 0 && ' '}
          <span className="connect-token">
            {token.split(/(?<=[^:/]\/|,)/).map((part, i) => (
              <Fragment key={i}>
                {i > 0 && <wbr />}
                {part}
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </>
  );
}

/** The panel's copy box: terminal commands with a prompt, or a configuration file. */
function Terminal({
  lines,
  label = 'Terminal',
  config = false,
}: {
  lines: string[];
  label?: string;
  config?: boolean;
}) {
  const text = lines.join('\n');
  const Icon = config ? FileCode : SquareTerminal;
  return (
    <div className="connect-terminal">
      <div className="connect-terminal-header">
        <Icon size={14} aria-hidden="true" />
        <span>{label}</span>
        <CopyButton
          text={text}
          labelled
          label={
            config
              ? 'Copy configuration'
              : lines.length > 1
                ? `Copy ${lines.length} commands`
                : 'Copy command'
          }
        />
      </div>
      <pre className="connect-terminal-body" tabIndex={0} aria-label={label}>
        {config ? (
          <code className="connect-config">{text}</code>
        ) : (
          lines.map((line, index) => (
            <div className="connect-line" key={index}>
              <span className="connect-prompt" aria-hidden="true">
                $
              </span>
              <code>
                <CommandText line={line} />
              </code>
            </div>
          ))
        )}
      </pre>
    </div>
  );
}

/** A compact copyable block: steps of the CLI tab and configuration snippets. */
function CodeBlock({
  code,
  label,
  prompt = false,
}: {
  code: string;
  label: string;
  prompt?: boolean;
}) {
  const lines = code.split('\n');
  return (
    <div className={`connect-code ${prompt ? 'has-prompt' : ''}`}>
      <pre tabIndex={0} aria-label={label}>
        {prompt ? (
          lines.map((line, index) => (
            <div className="connect-line" key={index}>
              <span className="connect-prompt" aria-hidden="true">
                $
              </span>
              <code>
                <CommandText line={line} />
              </code>
            </div>
          ))
        ) : (
          <code>{code}</code>
        )}
      </pre>
      <CopyButton text={code} label={`Copy ${label}`} />
    </div>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  const id = useId();
  return (
    <div className="connect-field">
      <label htmlFor={id}>{label}</label>
      <div className="connect-field-box">
        <input
          id={id}
          className="connect-field-input"
          readOnly
          value={value}
          spellCheck={false}
          onFocus={(event) => event.currentTarget.select()}
        />
        <CopyButton text={value} label={`Copy ${label.toLowerCase()}`} />
      </div>
    </div>
  );
}

/** Text with `code` spans. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split('`')
        .map((part, index) =>
          index % 2 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>,
        )}
    </>
  );
}

/** Web links open a new tab; app links (cursor:, vscode:) hand over to the app. */
function AppLink({
  href,
  className,
  children,
}: {
  href: string;
  className: string;
  children: ReactNode;
}) {
  const web = /^https?:/.test(href);
  return (
    <a
      className={className}
      href={href}
      target={web ? '_blank' : undefined}
      rel={web ? 'noreferrer' : undefined}
    >
      {children}
      <ArrowUpRight size={14} aria-hidden="true" />
    </a>
  );
}

function Tiles({ client }: { client: ConnectClient }) {
  return (
    <div className="connect-tiles" aria-hidden="true">
      <span className="connect-tile is-trestl">
        <Logo small />
      </span>
      <span className="connect-tiles-plus">+</span>
      <span className={`connect-tile is-${client}`}>
        <AppMark client={client} size={22} />
      </span>
    </div>
  );
}

function HowToConnect({ guide, onClose }: { guide: Guide; onClose: () => void }) {
  const name = clientNames[guide.client];
  const title = `Connect ${guide.client === 'any' ? 'an MCP app' : name} to Trestl`;
  return (
    <Modal
      title={title}
      onClose={onClose}
      className="connect-dialog"
      header={
        <>
          <span className="connect-dialog-glyph" aria-hidden="true">
            <AppMark client={guide.client} size={16} />
          </span>
          <h2>{title}</h2>
        </>
      }
    >
      <div className="connect-dialog-body">
        {guide.intro && <p className="connect-dialog-intro">{guide.intro}</p>}
        {guide.preface?.map((text, index) => (
          <p key={index}>
            <Inline text={text} />
          </p>
        ))}
        {guide.steps.length > 0 && (
          <ol className="connect-steps">
            {guide.steps.map((step, index) => (
              <li key={index}>
                <Inline text={step} />
              </li>
            ))}
          </ol>
        )}
        {guide.snippets.map((snippet) => (
          <div className="connect-snippet" key={snippet.label}>
            <span className="connect-snippet-label">{snippet.label}</span>
            <CodeBlock
              code={snippet.code}
              label={snippet.label}
              prompt={snippet.label === 'Terminal'}
            />
          </div>
        ))}
        {guide.footnote && (
          <p className="connect-footnote">
            <Inline text={guide.footnote} />
          </p>
        )}
        {guide.token && (
          <section className="connect-token-section" aria-labelledby="connect-token-title">
            <h3 id="connect-token-title">Use a token instead</h3>
            <p>{guide.token.text}</p>
            <CodeBlock code={guide.token.code} label="token setup" prompt={!!guide.token.command} />
            <a className="settings-link" href="#/account-settings?tab=tokens" onClick={onClose}>
              Open API tokens
            </a>
          </section>
        )}
      </div>
      <div className="modal-footer connect-dialog-footer">
        {guide.docs ? (
          <AppLink href={guide.docs} className="connect-docs-link">
            {name} documentation
          </AppLink>
        ) : (
          <span />
        )}
        {guide.link ? (
          <AppLink href={guide.link.href} className="button primary">
            {guide.link.label}
          </AppLink>
        ) : (
          <button type="button" className="button primary" onClick={onClose}>
            Done
          </button>
        )}
      </div>
    </Modal>
  );
}

function Panel({
  guide,
  connections,
  onShowConnections,
  onSelect,
}: {
  guide: Guide;
  connections: Connection[] | null;
  onShowConnections: () => void;
  onSelect: (client: ConnectClient) => void;
}) {
  const [howTo, setHowTo] = useState(false);
  const hasDialog = guide.steps.length > 0 || !!guide.preface?.length;
  const howToButton = hasDialog && (
    <button type="button" className="button ghost lg connect-how" onClick={() => setHowTo(true)}>
      How to connect
    </button>
  );
  const names = connectionSummary((connections ?? []).map((connection) => connection.clientName));
  return (
    <>
      <Tiles client={guide.client} />
      <h2 className="connect-heading" id="connect-heading">
        {guide.heading}
      </h2>
      {guide.lead && <p className="connect-lead">{guide.lead}</p>}
      {guide.notice && (
        <div className="connect-notice" role="note">
          <Info size={15} aria-hidden="true" />
          <p>{guide.notice}</p>
        </div>
      )}
      {guide.sections ? (
        <ol className="connect-sections">
          {guide.sections.map((section, index) => (
            <li key={section.title}>
              <div className="connect-section-title">
                <span className="connect-section-number" aria-hidden="true">
                  {index + 1}
                </span>
                <h3>{section.title}</h3>
              </div>
              <CodeBlock
                code={section.lines.join('\n')}
                label={`${section.title} commands`}
                prompt
              />
              {section.note && <p className="connect-section-note">{section.note}</p>}
            </li>
          ))}
        </ol>
      ) : (
        <>
          {guide.terminal && <Terminal lines={guide.terminal} />}
          {guide.config && (
            <Terminal lines={guide.config.code.split('\n')} label={guide.config.label} config />
          )}
          {guide.note && (
            <p className="connect-note">
              {guide.note === 'Needs the Trestl CLI.' ? (
                <>
                  Needs the{' '}
                  <button
                    type="button"
                    className="connect-inline-link"
                    onClick={() => onSelect('cli')}
                  >
                    Trestl CLI
                  </button>
                  .
                </>
              ) : (
                guide.note
              )}
            </p>
          )}
          <div className="connect-actions">
            {guide.link && (
              <AppLink href={guide.link.href} className="button primary lg">
                {guide.link.label}
              </AppLink>
            )}
            {guide.instead && (
              <button
                type="button"
                className="button lg"
                onClick={() => onSelect(guide.instead!.client)}
              >
                {guide.instead.label}
              </button>
            )}
            {howToButton}
          </div>
          {guide.altLinks && (
            <p className="connect-alt-links">
              {guide.altLinks.map((link) => (
                <AppLink key={link.href} href={link.href} className="connect-alt-link">
                  {link.label}
                </AppLink>
              ))}
            </p>
          )}
        </>
      )}
      {guide.field && <Field label={guide.field.label} value={guide.field.value} />}
      {names && guide.client !== 'cli' && (
        <p className="connect-status">
          <CircleCheck size={14} aria-hidden="true" />
          <span>
            Connected: {names}.{' '}
            <button type="button" className="connect-inline-link" onClick={onShowConnections}>
              Manage connections
            </button>
          </span>
        </p>
      )}
      {howTo && <HowToConnect guide={guide} onClose={() => setHowTo(false)} />}
    </>
  );
}

function Tabs<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
  idPrefix,
  icon,
  separatorBefore,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  className: string;
  idPrefix: string;
  icon?: (id: T) => ReactNode;
  separatorBefore?: T;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Keep the selected tab in view where the tabs scroll sideways (phones).
  useEffect(() => {
    const tab = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    const box = list.current;
    if (!tab || !box || box.scrollWidth <= box.clientWidth) return;
    const left = tab.offsetLeft - box.offsetLeft;
    if (left < box.scrollLeft || left + tab.offsetWidth > box.scrollLeft + box.clientWidth)
      box.scrollTo({ left: left - 16 });
  }, [value]);
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = options.findIndex((option) => option.id === value);
    const next =
      event.key === 'ArrowRight'
        ? (index + 1) % options.length
        : event.key === 'ArrowLeft'
          ? (index - 1 + options.length) % options.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    onChange(options[next].id);
    list.current?.querySelector<HTMLElement>(`#${idPrefix}-${options[next].id}`)?.focus();
  }
  return (
    <div ref={list} className={className} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {options.map((option) => (
        <Fragment key={option.id}>
          {separatorBefore === option.id && (
            <span className="connect-tabs-separator" aria-hidden="true" />
          )}
          <button
            type="button"
            role="tab"
            id={`${idPrefix}-${option.id}`}
            aria-selected={option.id === value}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={option.id === value ? 0 : -1}
            onClick={() => onChange(option.id)}
          >
            {icon?.(option.id)}
            {option.label}
          </button>
        </Fragment>
      ))}
    </div>
  );
}

/** Ready-made requests under the panel; each row's action follows the selected app. */
function Requests({ client, info }: { client: ConnectClient; info: McpInfo }) {
  const { data } = useApp();
  const project = data.projects.find((item) => item.status === 'active')?.name;
  const requests = connectRequests(client, project);
  if (!requests.length) return null;
  const name = client === 'any' ? 'your app' : clientNames[client];
  const sample = requestActions(client, info, '');
  const lead = sample.tryIn
    ? `Opens ${name} with the request filled in.`
    : sample.command
      ? `Copy a request, or a command that starts ${name} with it.`
      : `Copy a request into ${name}.`;
  return (
    <section className="connect-requests" aria-labelledby="connect-requests-title">
      <div className="connect-section-head">
        <h2 id="connect-requests-title">What you can ask</h2>
        <p>{lead}</p>
      </div>
      <ul className="connect-request-list">
        {requests.map((request) => {
          const actions = requestActions(client, info, request.prompt);
          return (
            <li className="connect-request" key={request.id}>
              <p className="connect-request-text">{request.prompt}</p>
              <div className="connect-request-actions">
                {actions.tryIn && (
                  <AppLink href={actions.tryIn.href} className="button sm ghost">
                    {actions.tryIn.label}
                  </AppLink>
                )}
                {actions.command && (
                  <CopyButton
                    text={actions.command}
                    labelled
                    label={`Copy a command that starts ${name} with: ${request.prompt}`}
                    className="ghost"
                    icon={SquareTerminal}
                  >
                    Copy command
                  </CopyButton>
                )}
                <CopyButton
                  text={request.prompt}
                  labelled
                  label={`Copy request: ${request.prompt}`}
                  className="ghost"
                >
                  Copy request
                </CopyButton>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Ends({ connection }: { connection: Connection }) {
  if (!connection.expiresAt) return <span className="settings-list-meta connect-row-date" />;
  return (
    <span
      className="settings-list-meta connect-row-date"
      title={`Ends ${fullDateTime(connection.expiresAt)}. Connected ${fullDateTime(connection.createdAt)}.`}
    >
      {shortDate(connection.expiresAt)}
    </span>
  );
}

function LastUsed({ connection }: { connection: Connection }) {
  return (
    <span
      className={`settings-list-meta connect-row-date ${connection.lastUsedAt ? '' : 'is-never'}`}
      title={connection.lastUsedAt ? fullDateTime(connection.lastUsedAt) : undefined}
    >
      {connection.lastUsedAt ? shortDate(connection.lastUsedAt) : 'Not yet'}
    </span>
  );
}

function AppIcon({ name }: { name: string }) {
  const client = clientForName(name);
  return (
    <span className="settings-list-icon" aria-hidden="true">
      {client ? <AppMark client={client} size={14} /> : name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

/** A connection row's disconnect button and its inline confirmation. */
function useDisconnect(path: (id: string) => string, onDone: (connection: Connection) => void) {
  const { toast } = useApp();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function disconnect(connection: Connection) {
    setBusy(connection.id);
    setError('');
    try {
      await remove(path(connection.id));
      setConfirm('');
      onDone(connection);
      toast(`${connection.clientName} disconnected`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not disconnect. Try again.');
    } finally {
      setBusy('');
    }
  }
  function action(connection: Connection, who?: string) {
    return (
      <div className="settings-list-actions">
        <button
          type="button"
          className="icon-button sm settings-quiet-action"
          title="Disconnect"
          aria-label={`Disconnect ${connection.clientName}${who ? ` for ${who}` : ''}`}
          aria-expanded={confirm === connection.id}
          onClick={() => {
            setError('');
            setConfirm(connection.id);
          }}
        >
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
    );
  }
  function confirmation(connection: Connection, who?: string) {
    if (confirm !== connection.id) return null;
    return (
      <>
        <div className="settings-confirm" role="group" aria-label="Confirm disconnect">
          <span>
            Disconnect {connection.clientName}
            {who ? ` for ${who}` : ''}? It loses access now and must be connected again.
          </span>
          <button type="button" className="button sm" autoFocus onClick={() => setConfirm('')}>
            Cancel
          </button>
          <button
            type="button"
            className="button sm danger solid"
            disabled={busy === connection.id}
            onClick={() => void disconnect(connection)}
          >
            Disconnect
          </button>
        </div>
        {error && (
          <div className="settings-error" role="alert">
            {error}
          </div>
        )}
      </>
    );
  }
  return { action, confirmation };
}

function Connections({
  connections,
  error,
  lifetime,
  onDisconnected,
  headingRef,
}: {
  connections: Connection[] | null;
  error: string;
  lifetime: string;
  onDisconnected: (id: string) => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const { action, confirmation } = useDisconnect(
    (id) => `/oauth/connections/${encodeURIComponent(id)}`,
    (connection) => onDisconnected(connection.id),
  );
  return (
    <section className="connect-connections" aria-labelledby="connect-connections-title">
      <h2 id="connect-connections-title" ref={headingRef} tabIndex={-1}>
        Your connections
      </h2>
      {error && (
        <div className="settings-error" role="alert">
          {error}
        </div>
      )}
      {!connections && !error && (
        <div className="settings-loading">
          <Loader2 className="settings-spin" size={14} aria-hidden="true" />
          Loading connections…
        </div>
      )}
      {connections && connections.length === 0 && (
        <div className="settings-list">
          <div className="settings-empty-row">
            <span>No apps connected yet.</span>
          </div>
        </div>
      )}
      {connections && connections.length > 0 && (
        <div className="settings-list connect-list">
          <div className="settings-list-columns connect-list-columns" aria-hidden="true">
            <span>App</span>
            <span>Access</span>
            <span>Last used</span>
            <span>Ends</span>
          </div>
          {connections.map((connection) => (
            <div className="settings-list-entry" key={connection.id}>
              <div className="settings-list-row connect-row">
                <AppIcon name={connection.clientName} />
                <div className="settings-list-main">
                  <strong>{connection.clientName}</strong>
                  <span title={connection.clientUri ?? undefined}>
                    {connection.redirectHost}
                    {connection.clientKind === 'registered' && ' · name supplied by the app'}
                  </span>
                </div>
                <span className="connect-row-scope">{access(connection.scope)}</span>
                <LastUsed connection={connection} />
                <Ends connection={connection} />
                {action(connection)}
              </div>
              {confirmation(connection)}
            </div>
          ))}
        </div>
      )}
      <p className="connect-footer-note">
        Apps act as you and can see only what you can see. {lifetime && `${lifetime} `}Disconnect an
        app at any time.
      </p>
    </section>
  );
}

const access = (scope: string) => (scope.split(/\s+/).includes('write') ? 'Can edit' : 'Read only');

/** Administrators: every connection in the installation, to disconnect someone's app. */
function EveryoneConnections({ refreshKey }: { refreshKey: number }) {
  const { data } = useApp();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<AdminConnection[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api<AdminConnection[] | { data: AdminConnection[] }>('/admin/oauth/connections')
      .then((result) => {
        setRows(Array.isArray(result) ? result : result.data);
        setError('');
      })
      .catch((e: unknown) =>
        setError(e instanceof Error ? e.message : 'Could not load connections.'),
      );
  }, []);
  useEffect(() => {
    if (open) load();
  }, [open, load, refreshKey]);
  const { action, confirmation } = useDisconnect(
    (id) => `/admin/oauth/connections/${encodeURIComponent(id)}`,
    (connection) => setRows((list) => list?.filter((row) => row.id !== connection.id) ?? list),
  );
  const panel = useId();
  return (
    <section className="connect-everyone" aria-labelledby={`${panel}-title`}>
      <h2 id={`${panel}-title`}>
        <button
          type="button"
          className="connect-disclosure"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((value) => !value)}
        >
          Everyone’s connections
          {rows && <span className="settings-count">{rows.length}</span>}
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </h2>
      <Disclosure open={open}>
        <div id={panel} className="connect-everyone-body">
          {error && (
            <div className="settings-error" role="alert">
              {error}
            </div>
          )}
          {!rows && !error && (
            <div className="settings-loading">
              <Loader2 className="settings-spin" size={14} aria-hidden="true" />
              Loading connections…
            </div>
          )}
          {rows && rows.length === 0 && (
            <div className="settings-list">
              <div className="settings-empty-row">
                <span>Nobody has connected an app yet.</span>
              </div>
            </div>
          )}
          {rows && rows.length > 0 && (
            <div className="settings-list connect-list is-everyone">
              <div className="settings-list-columns connect-list-columns" aria-hidden="true">
                <span>Person</span>
                <span>Access</span>
                <span>Last used</span>
                <span>Ends</span>
              </div>
              {rows.map((connection) => {
                const person = data.users.find((user) => user.id === connection.user.id);
                const who = connection.user.name;
                return (
                  <div className="settings-list-entry" key={connection.id}>
                    <div className="settings-list-row connect-row">
                      <Avatar user={person} size={24} />
                      <div className="settings-list-main">
                        <strong>{who}</strong>
                        <span title={connection.user.email}>{connection.clientName}</span>
                      </div>
                      <span className="connect-row-scope">{access(connection.scope)}</span>
                      <LastUsed connection={connection} />
                      <Ends connection={connection} />
                      {action(connection, who)}
                    </div>
                    {confirmation(connection, who)}
                  </div>
                );
              })}
            </div>
          )}
          <p className="connect-footer-note">
            Disabling a person under{' '}
            <a
              className="connect-inline-link"
              href="#/settings?tab=people"
              onClick={(event) => {
                event.preventDefault();
                navigate('settings', undefined, 'people');
              }}
            >
              People
            </a>{' '}
            disconnects all their apps at once.
          </p>
        </div>
      </Disclosure>
    </section>
  );
}

const desktopBuild = import.meta.env.VITE_TRESTL_DESKTOP === 'true';

export default function Connect({ tab }: { tab?: string }) {
  const { data } = useApp();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [infoError, setInfoError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [client, setClient] = useState<ConnectClient | null>(null);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [connectionsError, setConnectionsError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [message, setMessage] = useState('');
  const connectionsHeading = useRef<HTMLHeadingElement>(null);
  const requested = tab && tab !== 'list' ? tab : null;
  useEffect(() => {
    announcer = (text) => {
      setMessage('');
      window.setTimeout(() => setMessage(text), 30);
    };
    return () => {
      announcer = null;
    };
  }, []);
  useEffect(() => {
    let current = true;
    setInfoError('');
    api<McpInfo>('/mcp/info')
      .then((value) => {
        if (!current) return;
        const next = { ...value, desktop: value.desktop || desktopBuild };
        setInfo(next);
        setClient(
          (selected) => selected ?? initialClient(requested, readConnectTab(data.user.id), next),
        );
      })
      .catch((e: unknown) => {
        if (current) setInfoError(infoUnavailable(e));
      });
    return () => {
      current = false;
    };
  }, [data.user.id, attempt]);
  const oauth = !!info?.oauth;
  const loadConnections = useCallback(() => {
    api<Connection[] | { data: Connection[] }>('/oauth/connections')
      .then((result) => {
        setConnections(Array.isArray(result) ? result : result.data);
        setConnectionsError('');
      })
      .catch((e: unknown) => {
        // A server without app sign-in has no connections to list.
        if (e instanceof ApiError && e.status === 404) setConnections([]);
        else setConnectionsError(e instanceof Error ? e.message : 'Could not load connections.');
      });
  }, []);
  useEffect(() => {
    if (!oauth) return;
    loadConnections();
    // People approve an app in another tab or window and come back: show it at once.
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      loadConnections();
      setRefreshKey((value) => value + 1);
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [oauth, loadConnections, data.user.id]);
  // `#/connect?tab=…` while the page is open (the command palette, links).
  useEffect(() => {
    if (requested && info) setClient(initialClient(requested, null, info));
  }, [requested]);
  function select(next: ConnectClient) {
    setClient(next);
    saveConnectTab(data.user.id, next);
    const hash = `#/connect?tab=${next}`;
    if (window.location.hash !== hash) window.history.replaceState(null, '', hash);
  }
  const guide =
    info && client
      ? connectGuide(client, info, { cliVersion, installationName: data.workspace?.name })
      : null;
  const currentTab = client ? tabOf(client) : null;
  const lifetime = info ? connectionLifetime(info.connectionDays, connections ?? []) : '';
  return (
    <div className="connect-page">
      <header className="connect-header">
        <h1>Connect to Trestl</h1>
        <p>
          Use your projects and work items from Claude, ChatGPT, your coding tools and the command
          line.{' '}
          <a className="connect-inline-link" href="#/agent-activity">
            View agent activity
          </a>
        </p>
      </header>
      {infoError ? (
        <div className="connect-card is-unavailable">
          <div className="connect-panel">
            <div className="connect-notice" role="alert">
              <Info size={15} aria-hidden="true" />
              <p>{infoError}</p>
            </div>
            <div className="connect-actions">
              <button type="button" className="button lg" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          <Tabs
            label="Apps"
            className="connect-tabs"
            idPrefix="connect-tab"
            options={connectTabs}
            value={currentTab ?? ('' as never)}
            separatorBefore="cli"
            onChange={(id) => {
              if (id === 'other') select(initialClient('other', client, info));
              else select(id);
            }}
            icon={(id) => <AppMark client={id} size={14} />}
          />
          <div
            className="connect-card"
            id="connect-tab-panel"
            role="tabpanel"
            aria-labelledby={currentTab ? `connect-tab-${currentTab}` : undefined}
            aria-busy={!guide}
          >
            {currentTab === 'other' && client && (
              <Tabs
                label="Other apps"
                className="segmented connect-subtabs"
                idPrefix="connect-other"
                options={otherClients}
                value={client as OtherClient}
                onChange={select}
                icon={(id) => <AppMark client={id} size={13} />}
              />
            )}
            <div
              className="connect-panel"
              {...(currentTab === 'other'
                ? {
                    role: 'tabpanel',
                    id: 'connect-other-panel',
                    'aria-labelledby': `connect-other-${client}`,
                  }
                : {})}
            >
              {guide && (
                <Panel
                  key={guide.client}
                  guide={guide}
                  connections={connections}
                  onSelect={select}
                  onShowConnections={() => {
                    const heading = connectionsHeading.current;
                    heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    heading?.focus({ preventScroll: true });
                  }}
                />
              )}
            </div>
          </div>
          {info && client && <Requests client={client} info={info} />}
        </>
      )}
      {info?.oauth ? (
        <>
          <Connections
            connections={connections}
            error={connectionsError}
            lifetime={lifetime}
            headingRef={connectionsHeading}
            onDisconnected={(id) =>
              setConnections((list) =>
                list ? list.filter((connection) => connection.id !== id) : list,
              )
            }
          />
          {data.user.role === 'admin' && <EveryoneConnections refreshKey={refreshKey} />}
        </>
      ) : (
        info && (
          <p className="connect-footer-note is-alone">
            Apps act as you and can see only what you can see. Apps connected through the Trestl CLI
            or with a token are listed under{' '}
            <a
              className="connect-inline-link"
              href="#/account-settings?tab=tokens"
              onClick={(event) => {
                event.preventDefault();
                navigate('account-settings', undefined, 'tokens');
              }}
            >
              API tokens
            </a>
            , where you can revoke them.
          </p>
        )
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {message}
      </div>
    </div>
  );
}
