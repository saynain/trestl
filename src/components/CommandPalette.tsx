import { providerNames } from '../../shared/git';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Activity,
  Home,
  Keyboard,
  SlidersHorizontal,
  Search,
  Plus,
  FolderPlus,
  Settings,
  Inbox,
  CircleCheck,
  Plug,
} from 'lucide-react';
import { useApp } from '../lib/context';
import { itemActions, shortcuts, formatShortcut, type ShortcutId } from '../lib/shortcuts';
import { navigate, itemMatcher, readRoute } from '../lib/model';
import { projectAncestors } from '../lib/navigation';
import { openProject } from '../lib/project-picker';
import { Modal, ProjectIcon, StatusIcon } from './ui';
import './command-palette.css';

type Entry = {
  id: string;
  kind: 'command' | 'project' | 'item';
  label: string;
  icon: ReactNode;
  /** Mono key shown before the title (work items). */
  itemKey?: string;
  /** Quiet text after the title (parent path, item source). */
  detail?: string;
  /** Right-aligned hint: a keyboard shortcut for commands, the key for projects. */
  shortcut?: string;
  trailing?: string;
  run: () => void;
};

const hint = (id: ShortcutId) => formatShortcut(shortcuts[id].keys[0]);

/** Renders "G then M" or "⌘ K" as kbd chips. */
function KeyHint({ keys }: { keys: string }) {
  return (
    <span className="command-keys" aria-hidden="true">
      {keys.split(' then ').map((stroke, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="command-keys-then">then</span>}
          {stroke.split(/ \+ | /).map((key, j) => (
            <kbd key={j}>{key}</kbd>
          ))}
        </Fragment>
      ))}
    </span>
  );
}

export default function CommandPalette({
  onClose,
  onHelp,
  mode = 'all',
  itemId,
}: {
  onClose: () => void;
  onHelp: () => void;
  mode?: 'all' | 'items';
  itemId?: string;
}) {
  const { data, openItem, createItem, createProject } = useApp();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const view = mode;
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const keyboard = useRef(false);
  const currentItem = data.items.find((item) => item.id === itemId);
  const itemCommands: Entry[] = currentItem
    ? itemActions
        .filter((action) => !currentItem.source || !['title', 'description'].includes(action))
        .map((action) => ({
          id: `item-${action}`,
          kind: 'command',
          label: shortcuts[action].label,
          shortcut: hint(action),
          icon: <SlidersHorizontal size={16} />,
          run: () => openItem(currentItem.id, action),
        }))
    : [];
  const workspaceCommands: Entry[] = [
    {
      id: 'new',
      kind: 'command',
      label: 'Create a work item',
      shortcut: hint('create'),
      icon: <Plus size={16} />,
      run: () => {
        const route = readRoute();
        createItem(route.page === 'project' ? route.id : undefined);
      },
    },
    {
      id: 'project',
      kind: 'command',
      label: 'Create a project',
      icon: <FolderPlus size={16} />,
      run: () => createProject(),
    },
    {
      id: 'home',
      kind: 'command',
      label: 'Go to Home',
      shortcut: hint('home'),
      icon: <Home size={16} />,
      run: () => navigate('home'),
    },
    {
      id: 'my',
      kind: 'command',
      label: 'Go to My work',
      shortcut: hint('myWork'),
      icon: <CircleCheck size={16} />,
      run: () => navigate('my-work'),
    },
    {
      id: 'inbox',
      kind: 'command',
      label: 'Go to Inbox',
      shortcut: hint('inbox'),
      icon: <Inbox size={16} />,
      run: () => navigate('inbox'),
    },
    {
      id: 'settings',
      kind: 'command',
      label: 'Open settings',
      shortcut: hint('settings'),
      icon: <Settings size={16} />,
      run: () => navigate('settings'),
    },
    {
      id: 'agent-activity',
      kind: 'command',
      label: 'Agent activity',
      detail: 'MCP history',
      icon: <Activity size={16} />,
      run: () => navigate('agent-activity'),
    },
    {
      id: 'connect',
      kind: 'command',
      label: 'Connect an app',
      icon: <Plug size={16} />,
      run: () => navigate('connect'),
    },
    {
      id: 'shortcuts',
      kind: 'command',
      label: 'Keyboard shortcuts',
      shortcut: hint('help'),
      icon: <Keyboard size={16} />,
      run: onHelp,
    },
  ];
  const q = query.toLowerCase();
  const matches = (entry: Entry) => entry.label.toLowerCase().includes(q);
  const itemCommandMatches = view === 'all' ? itemCommands.filter(matches) : [];
  const commands = view === 'all' ? workspaceCommands.filter(matches) : [];
  const projects: Entry[] = (view === 'items' ? [] : data.projects)
    .filter((p) => [p.name, p.key, ...(p.formerKeys ?? [])].join(' ').toLowerCase().includes(q))
    .slice(0, 6)
    .map((p) => ({
      id: p.id,
      kind: 'project',
      label: p.name,
      detail: projectAncestors(data.projects, p)
        .map((ancestor) => ancestor.name)
        .join(' / '),
      trailing: p.key,
      icon: <ProjectIcon project={p} size={16} />,
      run: () => openProject(data, p.id),
    }));
  const items: Entry[] = data.items
    .filter(itemMatcher(query))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 15)
    .map((i) => ({
      id: i.id,
      kind: 'item',
      label: i.title,
      itemKey: i.identifier,
      trailing: i.source ? `${providerNames[i.source.provider]} #${i.source.number}` : undefined,
      icon: <StatusIcon status={i.status} />,
      run: () => openItem(i.id),
    }));
  const sections = [
    { name: currentItem ? `Work item ${currentItem.identifier}` : '', entries: itemCommandMatches },
    { name: 'Commands', entries: commands },
    { name: 'Projects', entries: projects },
    { name: query ? 'Work items' : 'Recent work items', entries: items },
  ];
  const all = sections.flatMap((section) => section.entries);
  useEffect(() => {
    setIndex(0);
  }, [query]);
  useEffect(() => {
    // Only keyboard moves scroll the list; the pointer already points at the row.
    if (!keyboard.current) return;
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  const select = (i: number) => {
    const action = all[i];
    if (action) {
      onClose();
      action.run();
    }
  };
  const move = (to: number) => {
    keyboard.current = true;
    setIndex(to);
  };
  let offset = 0;
  return (
    <Modal title="Command palette" onClose={onClose} className="command-modal">
      <div className="command-search">
        <Search size={18} aria-hidden="true" />
        <input
          ref={input}
          autoFocus
          placeholder={view === 'items' ? 'Find work items…' : 'Search or run a command'}
          aria-label="Command search"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-results"
          aria-activedescendant={all[index] ? `command-option-${index}` : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(Math.max(0, Math.min(index + 1, all.length - 1)));
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(Math.max(0, index - 1));
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              select(index);
            }
          }}
        />
        {view === 'items' && <span className="command-scope">Work items</span>}
      </div>
      <div
        className="command-results"
        id="command-results"
        ref={list}
        role="listbox"
        aria-label="Search results"
      >
        {sections.map((section) => {
          const start = offset;
          offset += section.entries.length;
          if (!section.entries.length) return null;
          return (
            <section key={section.name || 'item'} aria-label={section.name || undefined}>
              {section.name && <div className="command-section-label">{section.name}</div>}
              {section.entries.map((entry, i) => {
                const position = start + i;
                const active = index === position;
                return (
                  <button
                    key={entry.id}
                    id={`command-option-${position}`}
                    role="option"
                    aria-selected={active}
                    className={`command-option ${entry.kind} ${active ? 'selected' : ''}`}
                    onMouseMove={() => {
                      if (index === position) return;
                      keyboard.current = false;
                      setIndex(position);
                    }}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => select(position)}
                  >
                    <span className="command-icon" aria-hidden="true">
                      {entry.icon}
                    </span>
                    {entry.itemKey && <span className="command-key">{entry.itemKey}</span>}
                    <span className="command-label" title={entry.label}>
                      {entry.label}
                    </span>
                    {entry.detail && <span className="command-detail">{entry.detail}</span>}
                    {entry.trailing && <span className="command-trailing">{entry.trailing}</span>}
                    {entry.shortcut && <KeyHint keys={entry.shortcut} />}
                  </button>
                );
              })}
            </section>
          );
        })}
        {all.length === 0 && (
          <div className="command-empty" role="status">
            No results for “{query}”
          </div>
        )}
      </div>
      <div className="command-footer" aria-hidden="true">
        <span>
          <kbd>↑</kbd>
          <kbd>↓</kbd>
          navigate
        </span>
        <span>
          <kbd>↵</kbd>
          open
        </span>
        <span>
          <kbd>esc</kbd>
          close
        </span>
      </div>
    </Modal>
  );
}
