import {
  Fragment,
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
  CircleCheck,
  CodeXml,
  Copy,
  Info,
  Loader2,
  MessageCircle,
  SquareCode,
  SquareTerminal,
  Trash2,
} from 'lucide-react';
import { version as cliVersion } from '../../package.json';
import { useApp } from '../lib/context';
import { api, ApiError, remove } from '../lib/api';
import {
  clientNames,
  connectGuide,
  connectTabs,
  fallbackInfo,
  initialClient,
  joinNames,
  otherClients,
  readConnectTab,
  saveConnectTab,
  tabOf,
  type ConnectClient,
  type Guide,
  type McpInfo,
} from '../lib/connect';
import { fullDateTime, navigate, shortDate } from '../lib/model';
import { Logo, Modal } from './ui';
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
};

/*
 * App marks. Claude, Cursor and the Model Context Protocol mark are single paths from Simple Icons
 * 16.40.0 (CC0-1.0, https://simpleicons.org). Apps without a freely licensed mark use a neutral
 * Lucide icon.
 */
const marks: Partial<Record<ConnectClient, string>> = {
  claude:
    'm4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z',
  cursor:
    'M11.503.131 1.891 5.678a.84.84 0 0 0-.42.726v11.188c0 .3.162.575.42.724l9.609 5.55a1 1 0 0 0 .998 0l9.61-5.55a.84.84 0 0 0 .42-.724V6.404a.84.84 0 0 0-.42-.726L12.497.131a1.01 1.01 0 0 0-.996 0M2.657 6.338h18.55c.263 0 .43.287.297.515L12.23 22.918c-.062.107-.229.064-.229-.06V12.335a.59.59 0 0 0-.295-.51l-9.11-5.257c-.109-.063-.064-.23.061-.23',
  any: 'M13.85 0a4.16 4.16 0 0 0-2.95 1.217L1.456 10.66a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l9.442-9.442a2.49 2.49 0 0 1 3.541 0 2.49 2.49 0 0 1 0 3.541L8.59 12.97l-.1.1a.835.835 0 0 0 0 1.18.835.835 0 0 0 1.18 0l.1-.098 7.03-7.034a2.49 2.49 0 0 1 3.542 0l.049.05a2.49 2.49 0 0 1 0 3.54l-8.54 8.54a1.96 1.96 0 0 0 0 2.755l1.753 1.753a.835.835 0 0 0 1.18 0 .835.835 0 0 0 0-1.18l-1.753-1.753a.266.266 0 0 1 0-.394l8.54-8.54a4.185 4.185 0 0 0 0-5.9l-.05-.05a4.16 4.16 0 0 0-2.95-1.218c-.2 0-.401.02-.6.048a4.17 4.17 0 0 0-1.17-3.552A4.16 4.16 0 0 0 13.85 0m0 3.333a.84.84 0 0 0-.59.245L6.275 10.56a4.186 4.186 0 0 0 0 5.902 4.186 4.186 0 0 0 5.902 0L19.16 9.48a.835.835 0 0 0 0-1.18.835.835 0 0 0-1.18 0l-6.985 6.984a2.49 2.49 0 0 1-3.54 0 2.49 2.49 0 0 1 0-3.54l6.983-6.985a.835.835 0 0 0 0-1.18.84.84 0 0 0-.59-.245',
};
marks['claude-code'] = marks.claude;

function ClientGlyph({ client, size = 16 }: { client: ConnectClient | 'other'; size?: number }) {
  const key = client === 'other' ? 'any' : client;
  const path = marks[key];
  if (path)
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d={path} />
      </svg>
    );
  const Icon =
    key === 'chatgpt'
      ? MessageCircle
      : key === 'codex'
        ? CodeXml
        : key === 'vscode'
          ? SquareCode
          : SquareTerminal;
  return <Icon size={size} strokeWidth={1.75} aria-hidden="true" />;
}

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
}: {
  text: string;
  label: string;
  labelled?: boolean;
}) {
  const { copied, copy } = useCopy(text);
  const Icon = copied ? Check : Copy;
  if (labelled)
    return (
      <button
        type="button"
        className="button sm connect-copy"
        onClick={() => void copy()}
        aria-label={label}
      >
        <Icon size={14} aria-hidden="true" />
        {copied ? 'Copied' : 'Copy'}
      </button>
    );
  return (
    <button
      type="button"
      className={`icon-button sm connect-copy ${copied ? 'is-copied' : ''}`}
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

function Terminal({ lines, label = 'Terminal' }: { lines: string[]; label?: string }) {
  const text = lines.join('\n');
  return (
    <div className="connect-terminal">
      <div className="connect-terminal-header">
        <SquareTerminal size={14} aria-hidden="true" />
        <span>{label}</span>
        <CopyButton
          text={text}
          labelled
          label={lines.length > 1 ? `Copy ${lines.length} commands` : 'Copy command'}
        />
      </div>
      <pre className="connect-terminal-body" tabIndex={0} aria-label={label}>
        {lines.map((line, index) => (
          <div className="connect-line" key={index}>
            <span className="connect-prompt" aria-hidden="true">
              $
            </span>
            <code>
              <CommandText line={line} />
            </code>
          </div>
        ))}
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

function Tiles({ client }: { client: ConnectClient }) {
  return (
    <div className="connect-tiles" aria-hidden="true">
      <span className="connect-tile is-trestl">
        <Logo small />
      </span>
      <span className="connect-tiles-plus">+</span>
      <span className={`connect-tile is-${client}`}>
        <ClientGlyph client={client} size={22} />
      </span>
    </div>
  );
}

function HowToConnect({ guide, onClose }: { guide: Guide; onClose: () => void }) {
  const name = clientNames[guide.client];
  return (
    <Modal
      title={`How to connect ${name}`}
      onClose={onClose}
      className="connect-dialog"
      header={
        <>
          <span className="connect-dialog-glyph" aria-hidden="true">
            <ClientGlyph client={guide.client} size={16} />
          </span>
          <h2>How to connect {name}</h2>
        </>
      }
    >
      <div className="connect-dialog-body">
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
            <CodeBlock code={snippet.code} label={snippet.label} />
          </div>
        ))}
        {guide.footnote && <p className="connect-footnote">{guide.footnote}</p>}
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
  const names = joinNames((connections ?? []).map((connection) => connection.clientName));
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
              <a
                className="button primary lg"
                href={guide.link.href}
                target="_blank"
                rel="noreferrer"
              >
                {guide.link.label}
                <ArrowUpRight size={15} aria-hidden="true" />
              </a>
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

function Connections({
  connections,
  error,
  onRevoked,
  headingRef,
}: {
  connections: Connection[] | null;
  error: string;
  onRevoked: (id: string) => void;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const { toast } = useApp();
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [revokeError, setRevokeError] = useState('');
  async function revoke(connection: Connection) {
    setBusy(connection.id);
    setRevokeError('');
    try {
      await remove(`/oauth/connections/${encodeURIComponent(connection.id)}`);
      setConfirm('');
      onRevoked(connection.id);
      toast(`${connection.clientName} disconnected`);
    } catch (e) {
      setRevokeError(e instanceof Error ? e.message : 'Could not revoke the connection.');
    } finally {
      setBusy('');
    }
  }
  return (
    <section className="connect-connections" aria-labelledby="connect-connections-title">
      <h2 id="connect-connections-title" ref={headingRef} tabIndex={-1}>
        Connections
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
            <span>Connected</span>
            <span>Last used</span>
          </div>
          {connections.map((connection) => (
            <div className="settings-list-entry" key={connection.id}>
              <div className="settings-list-row connect-row">
                <span className="settings-list-icon" aria-hidden="true">
                  {connection.clientName.trim().charAt(0).toUpperCase() || '?'}
                </span>
                <div className="settings-list-main">
                  <strong>{connection.clientName}</strong>
                  <span title={connection.clientUri ?? undefined}>
                    {connection.redirectHost}
                    {connection.clientKind === 'registered' && ' · name supplied by the app'}
                  </span>
                </div>
                <span className="connect-row-scope">
                  {connection.scope.split(/\s+/).includes('write') ? 'Can edit' : 'Read only'}
                </span>
                <span
                  className="settings-list-meta connect-row-date"
                  title={fullDateTime(connection.createdAt)}
                >
                  {shortDate(connection.createdAt)}
                </span>
                <span
                  className={`settings-list-meta connect-row-date ${connection.lastUsedAt ? '' : 'is-never'}`}
                  title={connection.lastUsedAt ? fullDateTime(connection.lastUsedAt) : undefined}
                >
                  {connection.lastUsedAt ? shortDate(connection.lastUsedAt) : 'Not yet'}
                </span>
                <div className="settings-list-actions">
                  <button
                    type="button"
                    className="icon-button sm settings-quiet-action"
                    title="Revoke"
                    aria-label={`Revoke ${connection.clientName}`}
                    aria-expanded={confirm === connection.id}
                    onClick={() => {
                      setRevokeError('');
                      setConfirm(connection.id);
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {confirm === connection.id && (
                <div className="settings-confirm" role="group" aria-label="Confirm revoke">
                  <span>
                    Revoke {connection.clientName}? It loses access now and must be connected again.
                  </span>
                  <button
                    type="button"
                    className="button sm"
                    autoFocus
                    onClick={() => setConfirm('')}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="button sm danger solid"
                    disabled={busy === connection.id}
                    onClick={() => void revoke(connection)}
                  >
                    Revoke
                  </button>
                </div>
              )}
              {confirm === connection.id && revokeError && (
                <div className="settings-error" role="alert">
                  {revokeError}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="connect-footer-note">
        Apps act as you and can see only what you can see. Revoke a connection at any time.
      </p>
    </section>
  );
}

const desktopBuild = import.meta.env.VITE_TRESTL_DESKTOP === 'true';

export default function Connect({ tab }: { tab?: string }) {
  const { data } = useApp();
  const [info, setInfo] = useState<McpInfo | null>(null);
  const [client, setClient] = useState<ConnectClient | null>(null);
  const [connections, setConnections] = useState<Connection[] | null>(null);
  const [connectionsError, setConnectionsError] = useState('');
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
    api<McpInfo>('/mcp/info')
      .catch(() => fallbackInfo(window.location.origin, desktopBuild))
      .then((value) => {
        if (!current) return;
        const next = { ...value, desktop: value.desktop || desktopBuild };
        setInfo(next);
        setClient(
          (selected) => selected ?? initialClient(requested, readConnectTab(data.user.id), next),
        );
        if (!next.oauth) return;
        api<Connection[] | { data: Connection[] }>('/oauth/connections')
          .then((result) => {
            if (current) setConnections(Array.isArray(result) ? result : result.data);
          })
          .catch((e: unknown) => {
            if (!current) return;
            // An older server: no OAuth connections to list.
            if (e instanceof ApiError && e.status === 404) setConnections([]);
            else
              setConnectionsError(e instanceof Error ? e.message : 'Could not load connections.');
          });
      });
    return () => {
      current = false;
    };
  }, [data.user.id]);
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
  const guide = info && client ? connectGuide(client, info, { cliVersion }) : null;
  const currentTab = client ? tabOf(client) : null;
  return (
    <div className="connect-page">
      <header className="connect-header">
        <h1>Connect to Trestl</h1>
        <p>
          Use your projects and work items from Claude, ChatGPT, your coding tools and the command
          line.
        </p>
      </header>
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
        icon={(id) => <ClientGlyph client={id} size={14} />}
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
            value={client as 'vscode' | 'any'}
            onChange={select}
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
      {info?.oauth ? (
        <Connections
          connections={connections}
          error={connectionsError}
          headingRef={connectionsHeading}
          onRevoked={(id) =>
            setConnections((list) =>
              list ? list.filter((connection) => connection.id !== id) : list,
            )
          }
        />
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
