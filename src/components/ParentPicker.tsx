import { useState } from 'react';
import { ListTree, MoreHorizontal, Unlink, UserRound } from 'lucide-react';
import type { WorkItem } from '../../shared/types';
import { assigneeOptions } from '../lib/assignees';
import { itemAccessMembers } from '../lib/project-access';
import { parentCandidates } from '../lib/hierarchy';
import { useApp } from '../lib/context';
import { priorities, statuses } from '../lib/model';
import { Menu, type MenuEntry } from './Menu';
import { Select } from './Select';
import { Avatar, Modal, PriorityIcon, StatusIcon } from './ui';
import './hierarchy.css';

export function ParentSelect({
  items,
  movingIds,
  value,
  onChange,
  disabled = false,
}: {
  items: WorkItem[];
  movingIds: string[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
  const candidates = parentCandidates(items, movingIds);
  return (
    <Select
      aria-label="Parent"
      searchable
      value={value || ''}
      placeholder="No parent"
      disabled={disabled}
      onChange={(event) => onChange(event.target.value || null)}
    >
      <option value="">No parent</option>
      {value && !candidates.some((item) => item.id === value) && (
        <option value={value} disabled>
          Current parent (unavailable)
        </option>
      )}
      {candidates.map((item) => (
        <option key={item.id} value={item.id}>
          {item.identifier} {item.title}
        </option>
      ))}
    </Select>
  );
}

export function ParentPicker({
  items,
  onSave,
  onClose,
}: {
  items: WorkItem[];
  onSave: (parentId: string | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const { data } = useApp();
  const [parentId, setParentId] = useState<string | null>(
    items.length === 1 ? items[0].parentId : null,
  );
  const [saving, setSaving] = useState(false);
  return (
    <Modal
      title={items.length === 1 ? 'Convert to subtask of…' : 'Set parent'}
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form
        className="simple-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (saving) return;
          setSaving(true);
          try {
            if (await onSave(parentId)) onClose();
          } finally {
            setSaving(false);
          }
        }}
      >
        <p className="muted">
          {items.length === 1
            ? `${items[0].identifier} ${items[0].title}`
            : `${items.length} selected work items`}
        </p>
        <label className="field">
          Parent
          <ParentSelect
            items={data.items}
            movingIds={items.map((item) => item.id)}
            value={parentId}
            onChange={setParentId}
            disabled={saving}
          />
        </label>
        <p className="muted">
          Choose a parent, or select No parent to return to the top level. Selected items and their
          descendants cannot be parents.
        </p>
        <div className="form-actions">
          <button type="button" className="button" disabled={saving} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={saving}>
            {saving ? 'Saving…' : 'Set parent'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * The work item actions menu (list rows and the item header). With `onUpdate`, it also offers
 * Status, Priority and Assignee submenus with the options the item sheet offers.
 */
export function HierarchyMenu({
  item,
  onParent,
  onClear,
  onUpdate,
  disabled = false,
}: {
  item: WorkItem;
  onParent: () => void;
  onClear: () => void;
  onUpdate?: (fields: Partial<WorkItem>) => void | Promise<unknown>;
  disabled?: boolean;
}) {
  const { data } = useApp();
  // A change can move the row to another group, which remounts the trigger: keep keyboard focus
  // on the item instead of letting it fall to the page.
  const change = (fields: Partial<WorkItem>) =>
    void Promise.resolve(onUpdate?.(fields)).then(() =>
      // After the list has re-rendered (a frame later in WebKit).
      window.setTimeout(() => {
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        document
          .querySelector<HTMLElement>(`[data-item-id="${CSS.escape(item.id)}"]`)
          ?.focus({ preventScroll: true });
      }, 60),
    );
  const items = (): MenuEntry[] => {
    const hierarchy: MenuEntry[] = [
      { label: 'Convert to subtask of…', icon: <ListTree size={15} />, onSelect: onParent },
      ...(item.parentId
        ? [{ label: 'Remove parent', icon: <Unlink size={15} />, onSelect: onClear }]
        : []),
    ];
    if (!onUpdate) return hierarchy;
    const users = assigneeOptions(data.users, item.assigneeId, itemAccessMembers(item, data));
    return [
      {
        kind: 'submenu',
        label: 'Status',
        icon: <StatusIcon status={item.status} />,
        items: statuses.map((status) => ({
          kind: 'radio',
          label: status.name,
          icon: <StatusIcon status={status.id} />,
          checked: item.status === status.id,
          onSelect: () => {
            if (item.status !== status.id) change({ status: status.id });
          },
        })),
      },
      {
        kind: 'submenu',
        label: 'Priority',
        icon: <PriorityIcon priority={item.priority} />,
        items: priorities.map((priority) => ({
          kind: 'radio',
          label: priority.name,
          icon: <PriorityIcon priority={priority.id} />,
          checked: item.priority === priority.id,
          onSelect: () => {
            if (item.priority !== priority.id) change({ priority: priority.id });
          },
        })),
      },
      {
        kind: 'submenu',
        label: 'Assignee',
        icon: <UserRound size={15} />,
        items: [
          {
            kind: 'radio',
            label: 'Unassigned',
            icon: <Avatar user={null} size={16} />,
            checked: !item.assigneeId,
            onSelect: () => {
              if (item.assigneeId) change({ assigneeId: null });
            },
          },
          ...users.map((user): MenuEntry => ({
            kind: 'radio',
            label: user.label,
            icon: <Avatar user={data.users.find((entry) => entry.id === user.id)} size={16} />,
            checked: item.assigneeId === user.id,
            disabled: user.disabled,
            onSelect: () => {
              if (item.assigneeId !== user.id) change({ assigneeId: user.id });
            },
          })),
        ],
      },
      { kind: 'separator' },
      ...hierarchy,
    ];
  };
  return (
    <span className="hierarchy-menu" onClick={(event) => event.stopPropagation()}>
      <Menu
        label={`Actions for ${item.identifier}`}
        className="hierarchy-actions"
        items={items}
        trigger={(props) => (
          <button
            {...props}
            className="icon-button"
            aria-label={`Actions for ${item.identifier}`}
            title="Item actions"
            disabled={disabled}
          >
            <MoreHorizontal size={15} />
          </button>
        )}
      />
    </span>
  );
}
