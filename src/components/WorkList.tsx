import { AgentHint } from './AgentStrip';
import { ParentPicker, HierarchyMenu } from './ParentPicker';
import { childProgress, parentBoardItems } from '../lib/hierarchy';
import { assigneeOptions } from '../lib/assignees';
import { itemAccessMembers } from '../lib/project-access';
import { useAccessConfirm } from './ItemAccess';
import { useShortcuts, activateItemControl } from '../lib/keyboard';
import { itemActions, formatShortcut, type ItemAction } from '../lib/shortcuts';
import { Select } from './Select';
import { BoardSettings } from './BoardSettings';
import {
  boardMoveUpdates,
  moveColumn,
  readBoardPreferences,
  saveBoardPreferences,
  type BoardPreferences,
} from '../lib/board';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Disclosure } from './Disclosure';
import { captureFlip, layoutRect, playFlip, type FlipSnapshot } from '../lib/motion';
import { followGhost, liftGhost, settleGhost, type BoardGhost } from '../lib/board-motion';
import { useGroupMoveMotion, useNewItemWash } from '../lib/list-motion';
import { buildWorkTree, flattenWorkTree } from '../lib/work-tree';
import './work-tree.css';
import './worklist.css';
import {
  Search,
  SlidersHorizontal,
  ChevronRight,
  Plus,
  CalendarDays,
  LockKeyhole,
  ListFilter,
  ListChecks,
  ListTree,
  BookmarkPlus,
  X,
  Tag,
  GripVertical,
  CircleDot,
  SignalHigh,
  UserRound,
  Shapes,
  Milestone,
  GitBranch,
  Rows3,
  Settings2,
} from 'lucide-react';
import type { Priority, Status, User, WorkItem } from '../../shared/types';
import { useApp } from '../lib/context';
import { ApiError, patch, post } from '../lib/api';
import {
  navigate,
  readRoute,
  filterWorkItems,
  groupWorkItemsByTag,
  groupedStatuses,
  sortWorkItems,
  isDone,
  isOverdue,
  priorities,
  shortDate,
  statuses,
  today,
} from '../lib/model';
import { Avatar, EmptyState, Modal, PriorityIcon, StatusIcon, TagDot, TagList } from './ui';
import { SourceBadge } from './SourceBadge';
interface Props {
  items: WorkItem[];
  projectId?: string;
  board?: boolean;
  initialFilters?: Record<string, string>;
  baseFilters?: Record<string, string>;
}
const groupingOptions = [
  { id: 'status', name: 'Status' },
  { id: 'priority', name: 'Priority' },
  { id: 'project', name: 'Project' },
  { id: 'tag', name: 'Tag' },
  { id: 'none', name: 'No grouping' },
];
export default function WorkList({
  items,
  projectId,
  board = false,
  initialFilters = {},
  baseFilters = {},
}: Props) {
  const { data, refresh, applyItems, toast, openItem, createItem } = useApp();
  const [search, setSearch] = useState(initialFilters.search || '');
  const [filterOpen, setFilterOpen] = useState(false);
  const [displayOpen, setDisplayOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState(initialFilters.status || '');
  const [priorityFilter, setPriorityFilter] = useState(initialFilters.priority || '');
  const [assigneeFilter, setAssigneeFilter] = useState(initialFilters.assigneeId || '');
  const [typeFilter, setTypeFilter] = useState(initialFilters.type || '');
  const [milestoneFilter, setMilestoneFilter] = useState(initialFilters.milestoneId || '');
  const [sourceFilter, setSourceFilter] = useState(initialFilters.source || '');
  const [hierarchyFilter, setHierarchyFilter] = useState(
    initialFilters.hierarchy || (initialFilters.parentId ? 'subtasks' : ''),
  );
  const [parentFilter, setParentFilter] = useState(initialFilters.parentId || '');
  const [indentSubtasks, setIndentSubtasks] = useState(initialFilters.indentSubtasks !== 'false');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState(new Set<string>());
  const [parentTargets, setParentTargets] = useState<WorkItem[] | null>(null);
  const progress = useMemo(() => childProgress(data.items), [data.items]);
  const hierarchyParentId = hierarchyFilter === 'subtasks' ? parentFilter : '';
  const [tagFilter, setTagFilter] = useState(
    initialFilters.untagged === 'true'
      ? 'untagged'
      : initialFilters.tag
        ? `tag:${initialFilters.tag.toLowerCase()}`
        : '',
  );
  const tagOptions = useMemo(
    () => groupWorkItemsByTag(items).filter((group) => group.id !== 'untagged'),
    [items],
  );
  const tag = tagFilter.startsWith('tag:') ? tagFilter.slice(4) : '';
  const untagged = tagFilter === 'untagged' ? 'true' : '';
  const repositories = [
    ...new Map(
      items.flatMap((item) =>
        item.source ? [[item.source.integrationId, item.source] as const] : [],
      ),
    ).values(),
  ].sort((a, b) => a.repository.localeCompare(b.repository));
  const [groupBy, setGroupBy] = useState(
    initialFilters.groupBy || (initialFilters.due || initialFilters.followUp ? 'none' : 'status'),
  );
  const route = readRoute();
  const boardKey = `trestl.board.v1.${data.user.id}.${data.user.workspaceId || 'default'}.${route.page}.${route.id || projectId || ''}`;
  const [boardPreferences, setBoardPreferences] = useState(() =>
    readBoardPreferences(boardKey, initialFilters.board, initialFilters.showDone === 'true'),
  );
  const [listShowDone, setListShowDone] = useState(initialFilters.showDone === 'true');
  const showDone = board ? boardPreferences.showDone : listShowDone;
  const [boardSettingsOpen, setBoardSettingsOpen] = useState(false);
  const [columnDragging, setColumnDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ status: Status; beforeId: string | null } | null>(
    null,
  );
  // Board motion: the card shown at its new place while the move saves, the card whose
  // dragged copy is still settling, the column that just received a card, and FLIP state.
  const [pendingMove, setPendingMove] = useState<{
    id: string;
    status: Status;
    beforeId: string | null;
  } | null>(null);
  const [settling, setSettling] = useState<string | null>(null);
  const dropTargetRef = useRef<{ status: Status; beforeId: string | null } | null>(null);
  const [landed, setLanded] = useState<string | null>(null);
  const ghost = useRef<BoardGhost | null>(null);
  const flipBefore = useRef<FlipSnapshot | null>(null);
  const settleRequest = useRef<BoardGhost | null>(null);
  function customizeBoard(value: BoardPreferences) {
    setBoardPreferences(value);
    saveBoardPreferences(boardKey, value);
  }
  function setShowDone(value: boolean) {
    if (board) customizeBoard({ ...boardPreferences, showDone: value });
    else setListShowDone(value);
  }
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const [expandedItems, setExpandedItems] = useState(new Set<string>());
  const appliedTreeFilter = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const writePending = useRef(false);
  function beginWrite() {
    if (writePending.current) return false;
    writePending.current = true;
    setSaving(true);
    return true;
  }
  function finishWrite() {
    writePending.current = false;
    setSaving(false);
  }
  function isRevisionConflict(error: unknown) {
    return (
      error instanceof ApiError &&
      error.status === 409 &&
      /work items? changed|revision/i.test(error.message)
    );
  }
  async function reportWriteError(error: unknown) {
    if (isRevisionConflict(error)) {
      try {
        await refresh();
        toast('Changed elsewhere. Latest work loaded; review it before trying again.', 'error');
      } catch {
        toast('Changed elsewhere. Refresh the page before trying again.', 'error');
      }
    } else toast(error instanceof Error ? error.message : 'Could not save the change.', 'error');
  }
  const [saveOpen, setSaveOpen] = useState(false);
  const [viewName, setViewName] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const pointerDrag = useRef<{
    id: string;
    kind: 'card' | 'column';
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const suppressClick = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  const filterTrigger = useRef<HTMLButtonElement>(null);
  const displayTrigger = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const dateField = initialFilters.followUp === 'true' ? 'followUpDate' : 'dueDate';
  const overdue = (item: WorkItem) =>
    dateField === 'followUpDate'
      ? !!item.followUpDate && item.followUpDate < today() && !isDone(item)
      : isOverdue(item);
  const filterCount =
    Number(!!statusFilter) +
    Number(!!priorityFilter) +
    Number(!!assigneeFilter) +
    Number(!!typeFilter) +
    Number(!!milestoneFilter) +
    Number(!!sourceFilter) +
    Number(!!tagFilter) +
    Number(!!hierarchyFilter);
  const visible = useMemo(
    () =>
      sortWorkItems(
        filterWorkItems(
          items,
          data.user.id,
          {
            status: statusFilter,
            priority: priorityFilter,
            assigneeId: assigneeFilter,
            type: typeFilter,
            source: sourceFilter,
            milestoneId: milestoneFilter,
            hierarchy: hierarchyFilter,
            parentId: hierarchyParentId,
            tag,
            untagged,
            search,
          },
          showDone,
          data.items,
          data.projects,
        ),
        board ? {} : initialFilters,
      ),
    [
      items,
      board,
      showDone,
      statusFilter,
      priorityFilter,
      assigneeFilter,
      typeFilter,
      sourceFilter,
      milestoneFilter,
      hierarchyFilter,
      hierarchyParentId,
      data.items,
      data.projects,
      tag,
      untagged,
      search,
      data.user.id,
      initialFilters.due,
      initialFilters.followUp,
    ],
  );
  const treeFiltered = filterCount > 0 || !!search.trim();
  const treeFilterKey = JSON.stringify([
    search.trim(),
    statusFilter,
    priorityFilter,
    assigneeFilter,
    typeFilter,
    sourceFilter,
    milestoneFilter,
    tagFilter,
    hierarchyFilter,
    hierarchyParentId,
  ]);
  useEffect(() => {
    setSelected(new Set());
  }, [treeFilterKey]);
  const tree = useMemo(
    () => buildWorkTree(items, visible, sortWorkItems(data.items, initialFilters), treeFiltered),
    [items, visible, data.items, treeFiltered, initialFilters.due, initialFilters.followUp],
  );
  useEffect(() => {
    if (board) return;
    if (!treeFiltered) {
      appliedTreeFilter.current = null;
      return;
    }
    if (appliedTreeFilter.current === treeFilterKey) return;
    appliedTreeFilter.current = treeFilterKey;
    setCollapsed(new Set());
    setExpandedItems(
      new Set(
        [...tree.nodes.values()].filter((node) => node.children.length).map((node) => node.item.id),
      ),
    );
  }, [tree, treeFiltered, treeFilterKey, board]);
  const groupedItems = board
    ? boardPreferences.collapseSubtasks
      ? parentBoardItems(visible)
      : visible
    : indentSubtasks
      ? tree.roots.map((node) => node.item)
      : visible;
  const groupOptions = board
    ? boardPreferences.columns.filter((column) => !column.hidden || column.id === statusFilter)
    : groupBy === 'status'
      ? groupedStatuses.map((s) => ({ id: s.id, name: s.name }))
      : groupBy === 'priority'
        ? priorities.map((p) => ({ id: p.id, name: p.name }))
        : groupBy === 'project'
          ? [
              ...data.projects.map((p) => ({ id: p.id, name: p.name })),
              { id: 'inbox', name: 'Inbox' },
            ]
          : [
              {
                id: 'all',
                name: initialFilters.followUp
                  ? 'Follow-ups'
                  : initialFilters.due
                    ? 'Upcoming deadlines'
                    : 'Work items',
              },
            ];
  const groups =
    groupBy === 'tag' && !board
      ? groupWorkItemsByTag(groupedItems)
      : groupOptions
          .map((g) => ({
            ...g,
            items: groupedItems.filter((i) =>
              groupBy === 'none' && !board
                ? true
                : (board || groupBy === 'status'
                    ? i.status
                    : groupBy === 'priority'
                      ? i.priority
                      : i.projectId || 'inbox') === g.id,
            ),
          }))
          .filter((g) =>
            board
              ? showDone || g.id === statusFilter || !['done', 'canceled'].includes(g.id)
              : g.items.length > 0,
          );
  // While a card is dragged or saving, show it where it will land; the rest make room.
  const boardMove = board
    ? (pendingMove ?? (dragging && dropTarget ? { id: dragging, ...dropTarget } : null))
    : null;
  const movedCard = boardMove && groups.flatMap((g) => g.items).find((i) => i.id === boardMove.id);
  const boardGroups =
    boardMove && movedCard && groups.some((g) => g.id === boardMove.status)
      ? groups.map((g) => {
          const rest = g.items.filter((i) => i.id !== boardMove.id);
          if (g.id !== boardMove.status) return { ...g, items: rest };
          const index = boardMove.beforeId
            ? rest.findIndex((i) => i.id === boardMove.beforeId)
            : -1;
          rest.splice(index < 0 ? rest.length : index, 0, {
            ...movedCard,
            status: boardMove.status,
          });
          return { ...g, items: rest };
        })
      : groups;
  const rowGroups = new Map<string, string>();
  if (!board)
    for (const group of groups)
      if (!collapsed.has(group.id))
        for (const item of group.items) rowGroups.set(item.id, group.id);
  useGroupMoveMotion(
    listRef,
    rowGroups,
    new Set(groups.filter((group) => !collapsed.has(group.id)).map((group) => group.id)),
    `${board}|${groupBy}|${treeFilterKey}|${showDone}`,
  );
  useNewItemWash(listRef, items, data.user.id);
  function pointerTarget(x: number, y: number, draggedId: string) {
    const column = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-board-status]');
    if (!column || !listRef.current?.contains(column)) return null;
    const cards = Array.from(column.querySelectorAll<HTMLElement>('[data-item-id]')).filter(
      (card) => card.dataset.itemId !== draggedId,
    );
    // Layout positions, not on-screen ones: cards may be mid-way through making room.
    const before = cards.find((card) => {
      const rect = layoutRect(card);
      return y < rect.top + rect.height / 2;
    });
    return {
      status: column.dataset.boardStatus as Status,
      beforeId: before?.dataset.itemId || null,
    };
  }
  function captureBoard() {
    flipBefore.current = captureFlip(listRef.current, '.board-card', 'itemId');
  }
  async function moveCard(item: WorkItem, status: Status, beforeId: string | null) {
    const updates = boardMoveUpdates(items, item, status, beforeId);
    if (!updates.length || !beginWrite()) return;
    // Show the card at its new place right away; the saved order replaces the preview.
    captureBoard();
    setPendingMove({ id: item.id, status, beforeId });
    try {
      const result = await post<{ data: WorkItem[] }>('/items/batch', {
        updates: updates.map((entry) => ({
          id: entry.item.id,
          expectedRevision: entry.item.revision ?? 0,
          status: entry.status,
          position: entry.position,
        })),
      });
      applyItems(result.data);
      if (
        updates.some(
          (entry) =>
            entry.item.recurrence && entry.status === 'done' && entry.item.status !== 'done',
        )
      )
        void refresh().catch(() =>
          toast('Saved. Refresh to see the next recurring item.', 'error'),
        );
    } catch (error) {
      await reportWriteError(error);
    } finally {
      finishWrite();
      captureBoard();
      setPendingMove(null);
    }
  }
  useEffect(() => {
    if (!board) return;
    const move = (e: PointerEvent) => {
      const drag = pointerDrag.current;
      if (!drag) return;
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) {
        drag.moved = true;
        if (drag.kind === 'card') {
          if (!ghost.current) {
            const card = listRef.current?.querySelector<HTMLElement>(
              `.board-card[data-item-id="${CSS.escape(drag.id)}"]`,
            );
            // WebKit starts a text selection on press; drop it once this is a drag.
            window.getSelection()?.removeAllRanges();
            if (card) ghost.current = liftGhost(card, drag.x, drag.y);
            setDragging(drag.id);
          }
          if (ghost.current) followGhost(ghost.current, e.clientX, e.clientY);
          const target = pointerTarget(e.clientX, e.clientY, drag.id);
          const current = dropTargetRef.current;
          if (target?.status !== current?.status || target?.beforeId !== current?.beforeId) {
            dropTargetRef.current = target;
            captureBoard();
            setDropTarget(target);
          }
        } else setColumnDragging(drag.id);
        document.body.classList.add('board-dragging');
        const bounds = listRef.current?.getBoundingClientRect();
        if (bounds && e.clientY >= bounds.top && e.clientY <= bounds.bottom) {
          if (e.clientX > bounds.right - 45) listRef.current!.scrollLeft += 18;
          if (e.clientX < bounds.left + 45) listRef.current!.scrollLeft -= 18;
        }
      }
    };
    const end = (e: PointerEvent) => {
      const drag = pointerDrag.current;
      pointerDrag.current = null;
      const lifted = ghost.current;
      ghost.current = null;
      dropTargetRef.current = null;
      setDragging(null);
      setColumnDragging(null);
      setDropTarget(null);
      document.body.classList.remove('board-dragging');
      if (lifted && drag) {
        // Keep the placeholder until the copy has settled onto it.
        settleRequest.current = lifted;
        setSettling(drag.id);
      }
      if (e.type === 'pointercancel' || !drag?.moved) return;
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 50);
      const target = pointerTarget(e.clientX, e.clientY, drag.id);
      if (!target) return;
      if (drag.kind === 'column') {
        customizeBoard({
          ...boardPreferences,
          columns: moveColumn(boardPreferences.columns, drag.id, target.status),
        });
      } else {
        const item = items.find((entry) => entry.id === drag.id);
        if (item && item.status !== target.status) setLanded(target.status);
        if (item) void moveCard(item, target.status, target.beforeId);
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      document.body.classList.remove('board-dragging');
    };
  }, [board, items, boardPreferences, saving]);
  useLayoutEffect(() => {
    if (flipBefore.current) {
      playFlip(listRef.current, '.board-card', 'itemId', flipBefore.current, {
        // The slot appears in a new column instead of sliding across the board.
        crossAxis: false,
      });
      flipBefore.current = null;
    }
    const lifted = settleRequest.current;
    if (lifted) {
      settleRequest.current = null;
      const id = settling;
      const target = id
        ? listRef.current?.querySelector<HTMLElement>(
            `.board-card[data-item-id="${CSS.escape(id)}"]`,
          )
        : null;
      settleGhost(lifted, target ?? null, () =>
        setSettling((current) => (current === id ? null : current)),
      );
    }
  });
  useEffect(() => {
    if (!landed) return;
    const timer = window.setTimeout(() => setLanded(null), 700);
    return () => window.clearTimeout(timer);
  }, [landed]);
  useEffect(
    () => () => {
      ghost.current?.outer.remove();
      settleRequest.current?.outer.remove();
    },
    [],
  );
  function activeRow() {
    const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(
      '[data-item-id]',
    );
    return focused && listRef.current?.contains(focused)
      ? focused
      : listRef.current?.querySelector<HTMLElement>('[data-item-id]:hover') || null;
  }
  function activeItem() {
    return data.items.find((item) => item.id === activeRow()?.dataset.itemId);
  }
  function toggleItem(id: string) {
    setExpandedItems((previous) => {
      const next = new Set(previous);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }
  function navigateTree(direction: 'open' | 'close') {
    if (board || !indentSubtasks) return false;
    const row = activeRow();
    if (!row) return false;
    const focused = document.activeElement as HTMLElement | null;
    if (row.contains(focused) && focused !== row && !focused?.closest('.tree-toggle')) return false;
    const id = row.dataset.itemId!;
    const node = tree.nodes.get(id);
    if (!node) return false;
    if (direction === 'open' && node.children.length) {
      if (!expandedItems.has(id)) {
        toggleItem(id);
        row.focus();
      } else {
        const child = row.nextElementSibling as HTMLElement | null;
        if (child?.dataset.treeParent === id) child.focus();
      }
    } else if (direction === 'close') {
      if (node.children.length && expandedItems.has(id)) {
        toggleItem(id);
        row.focus();
      } else if (row.dataset.treeParent) {
        const rows = row.closest('.work-group')?.querySelectorAll<HTMLElement>('[data-item-id]');
        Array.from(rows || [])
          .find((entry) => entry.dataset.itemId === row.dataset.treeParent)
          ?.focus();
      }
    }
  }
  function moveFocus(direction: number) {
    const rendered = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>('[data-item-id]') || [],
    );
    if (!rendered.length) return false;
    const row = activeRow();
    const index = row ? rendered.indexOf(row) : -1;
    const next =
      index < 0
        ? direction > 0
          ? 0
          : rendered.length - 1
        : Math.max(0, Math.min(rendered.length - 1, index + direction));
    rendered[next].focus();
    rendered[next].scrollIntoView({ block: 'nearest' });
  }
  function act(action: ItemAction) {
    const item = activeItem();
    if (!item) return false;
    if (!activateItemControl(activeRow(), action)) openItem(item.id, action);
  }
  const copy = (identifier: boolean) => {
    const item = activeItem();
    if (!item) return false;
    const url = new URL(location.href);
    url.hash = `/item/${item.id}`;
    void navigator.clipboard
      .writeText(identifier ? item.identifier : url.href)
      .then(() => toast(identifier ? 'Identifier copied' : 'Link copied'))
      .catch(() => toast('Could not access clipboard', 'error'));
  };
  useShortcuts(
    'list',
    {
      ...((filterOpen || displayOpen) && {
        dismiss: () => {
          setFilterOpen(false);
          setDisplayOpen(false);
          if (filterOpen) filterTrigger.current?.focus();
          else displayTrigger.current?.focus();
        },
      }),
      listSearch: () => {
        searchInput.current?.focus();
        searchInput.current?.select();
      },
      filter: () => {
        setFilterOpen((value) => !value);
        setDisplayOpen(false);
      },
      layout: () => {
        const route = readRoute();
        navigate(route.page, route.id, board ? 'list' : 'board');
      },
      next: () => moveFocus(1),
      previous: () => moveFocus(-1),
      expandTree: () => navigateTree('open'),
      collapseTree: () => navigateTree('close'),
      open: () => {
        const focused = document.activeElement as HTMLElement | null;
        if (
          focused?.closest('button,a,input,textarea,select') &&
          !focused.matches('[data-item-id]')
        )
          return false;
        const item = activeItem();
        if (!item) return false;
        openItem(item.id);
      },
      ...Object.fromEntries(itemActions.map((action) => [action, () => act(action)])),
      assignMe: () => {
        const item = activeItem();
        if (!item || saving) return false;
        if (item.assigneeId !== data.user.id) void update(item, { assigneeId: data.user.id });
      },
      subtask: () => {
        const item = activeItem();
        if (!item) return false;
        createItem(item.projectId, 'todo', item.id);
      },
      copyLink: () => copy(false),
      copyId: () => copy(true),
    },
    { root: listRef },
  );
  useEffect(() => {
    if (filterOpen)
      filterPanel.current?.querySelector<HTMLButtonElement>('.picker-trigger')?.focus();
  }, [filterOpen]);
  async function update(item: WorkItem, fields: Partial<WorkItem>) {
    if (!beginWrite()) return;
    try {
      const result = await patch<{ item: WorkItem }>(`/items/${item.id}`, {
        ...fields,
        expectedRevision: item.revision ?? 0,
      });
      applyItems([result.item]);
      if (item.recurrence && fields.status !== undefined && fields.status !== item.status)
        void refresh().catch(() =>
          toast('Saved. Refresh to see the next recurring item.', 'error'),
        );
    } catch (error) {
      await reportWriteError(error);
    } finally {
      finishWrite();
    }
  }
  const { confirmAccess, accessDialog } = useAccessConfirm();
  // Rows with the same project, parent and visibility share one list of people.
  const accessCache = useMemo(() => new Map<string, User[]>(), [data]);
  const peopleFor = (item: WorkItem) => {
    const key = [item.projectId, item.parentId, item.visibility, item.creatorId].join('|');
    if (!accessCache.has(key)) accessCache.set(key, itemAccessMembers(item, data));
    return accessCache.get(key)!;
  };
  async function setParentForItems(targets: WorkItem[], parentId: string | null) {
    if (!targets.length || !(await confirmAccess(targets, { parentId }))) return false;
    if (!beginWrite()) return false;
    try {
      const result = await post<{ data: WorkItem[] }>('/items/batch', {
        updates: targets.map((item) => ({
          id: item.id,
          expectedRevision: item.revision ?? 0,
          parentId,
        })),
      });
      applyItems(result.data);
      const completed = new Set(result.data.map((item) => item.id));
      setSelected((previous) => new Set([...previous].filter((id) => !completed.has(id))));
      toast(
        parentId
          ? `Parent set for ${completed.size} work items`
          : `Moved ${completed.size} work items to top level`,
      );
      return true;
    } catch (error) {
      await reportWriteError(error);
      // Close the dialog after a conflict so its next attempt uses refreshed revisions.
      return isRevisionConflict(error);
    } finally {
      finishWrite();
    }
  }
  async function saveView() {
    if (!viewName.trim()) return;
    const filters: Record<string, string> = {
      ...initialFilters,
      ...baseFilters,
      ...(projectId ? { projectId } : {}),
      showDone: String(showDone),
      groupBy,
      indentSubtasks: String(indentSubtasks),
      ...(board ? { board: JSON.stringify(boardPreferences) } : {}),
    };
    for (const key of [
      'status',
      'priority',
      'assigneeId',
      'type',
      'source',
      'hierarchy',
      'parentId',
      'tag',
      'untagged',
      'search',
    ])
      delete filters[key];
    for (const [key, value] of Object.entries({
      status: statusFilter,
      priority: priorityFilter,
      assigneeId: assigneeFilter,
      type: typeFilter,
      source: sourceFilter,
      milestoneId: milestoneFilter,
      hierarchy: hierarchyFilter,
      parentId: hierarchyParentId,
      tag,
      untagged,
      search: search.trim(),
    }))
      if (value) filters[key] = value;
    setSaving(true);
    try {
      await post('/views', {
        name: viewName.trim(),
        icon: 'bookmark',
        layout: board ? 'board' : 'list',
        filters,
      });
      await refresh();
      setSaveOpen(false);
      toast('View saved to your sidebar');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  }
  function clearFilters() {
    setStatusFilter('');
    setPriorityFilter('');
    setAssigneeFilter('');
    setTypeFilter('');
    setMilestoneFilter('');
    setSourceFilter('');
    setTagFilter('');
    setHierarchyFilter('');
    setParentFilter('');
  }
  const typeNames: Record<string, string> = {
    task: 'Task',
    bug: 'Bug',
    idea: 'Idea',
    followup: 'Follow-up',
  };
  const hierarchyNames: Record<string, string> = {
    'top-level': 'Top level only',
    'has-subtasks': 'Has subtasks',
  };
  const activeFilters = [
    statusFilter && {
      id: 'status',
      label: 'Status',
      value: statuses.find((s) => s.id === statusFilter)?.name || statusFilter,
      clear: () => setStatusFilter(''),
    },
    priorityFilter && {
      id: 'priority',
      label: 'Priority',
      value: priorities.find((p) => p.id === priorityFilter)?.name || priorityFilter,
      clear: () => setPriorityFilter(''),
    },
    assigneeFilter && {
      id: 'assignee',
      label: 'Assignee',
      value:
        assigneeFilter === 'me'
          ? 'Me'
          : data.users.find((u) => u.id === assigneeFilter)?.name || 'Unknown person',
      clear: () => setAssigneeFilter(''),
    },
    typeFilter && {
      id: 'type',
      label: 'Type',
      value: typeNames[typeFilter] || typeFilter,
      clear: () => setTypeFilter(''),
    },
    tagFilter && {
      id: 'tag',
      label: 'Tag',
      value: tagFilter === 'untagged' ? 'No tags' : tag,
      clear: () => setTagFilter(''),
    },
    milestoneFilter && {
      id: 'milestone',
      label: 'Milestone',
      value:
        milestoneFilter === 'null'
          ? 'No milestone'
          : data.milestones.find((m) => m.id === milestoneFilter)?.title || 'Unknown milestone',
      clear: () => setMilestoneFilter(''),
    },
    sourceFilter && {
      id: 'source',
      label: 'Source',
      value:
        sourceFilter === 'native'
          ? 'Trestl'
          : sourceFilter === 'gitlab'
            ? 'GitLab'
            : sourceFilter === 'gitea'
              ? 'Gitea'
              : sourceFilter === 'github'
                ? 'GitHub'
                : repositories.find((s) => sourceFilter === `integration:${s.integrationId}`)
                    ?.repository || 'Saved repository',
      clear: () => setSourceFilter(''),
    },
    hierarchyFilter && {
      id: 'hierarchy',
      label: 'Hierarchy',
      value:
        hierarchyFilter === 'subtasks'
          ? `Subtasks of ${data.items.find((item) => item.id === parentFilter)?.identifier || '…'}`
          : hierarchyNames[hierarchyFilter] || hierarchyFilter,
      clear: () => {
        setHierarchyFilter('');
        setParentFilter('');
      },
    },
  ].filter(Boolean) as { id: string; label: string; value: string; clear: () => void }[];
  function addToGroup(groupId: string) {
    createItem(
      groupBy === 'project' ? (groupId === 'inbox' ? null : groupId) : projectId,
      groupBy === 'status' ? (groupId as Status) : 'todo',
    );
  }
  function statusControl(item: WorkItem) {
    return (
      <span className="inline-control status-control" onClick={(e) => e.stopPropagation()}>
        <StatusIcon status={item.status} />
        <Select
          disabled={saving}
          shortcut="s"
          value={item.status}
          aria-label={`Status of ${item.identifier}`}
          onChange={(e) => update(item, { status: e.target.value as Status })}
        >
          {statuses.map((s) => (
            <option value={s.id} key={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </span>
    );
  }
  function dateClass(item: WorkItem) {
    if (overdue(item)) return 'overdue';
    return item[dateField] === today() && !isDone(item) ? 'due-today' : '';
  }
  function itemRow({
    node,
    depth,
    parentId,
    position,
    setSize,
  }: ReturnType<typeof flattenWorkTree>[number]) {
    const { item } = node;
    const expanded = expandedItems.has(item.id);
    const assignee = data.users.find((u) => u.id === item.assigneeId);
    return (
      <div
        className={`work-row ${depth ? 'is-child' : ''} ${!node.matches && treeFiltered ? 'is-context' : ''}`}
        key={item.id}
        data-item-id={item.id}
        data-tree-parent={parentId}
        style={{ '--tree-depth': Math.min(depth, 4) } as CSSProperties}
        tabIndex={0}
        role="treeitem"
        aria-selected={selecting ? selected.has(item.id) : undefined}
        aria-level={depth + 1}
        aria-posinset={position}
        aria-setsize={setSize}
        aria-expanded={node.children.length ? expanded : undefined}
        aria-label={`${item.identifier} ${item.title}`}
        onClick={() => openItem(item.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            openItem(item.id);
          }
          if (e.key === ' ') {
            e.preventDefault();
            update(item, { status: item.status === 'done' ? 'todo' : 'done' });
          }
        }}
      >
        <div className="work-row-main" data-tag-scope>
          {selecting && (
            <input
              type="checkbox"
              className="work-row-check"
              aria-label={`Select ${item.identifier}`}
              checked={selected.has(item.id)}
              onClick={(event) => event.stopPropagation()}
              onChange={(event) =>
                setSelected((previous) => {
                  const next = new Set(previous);
                  event.target.checked ? next.add(item.id) : next.delete(item.id);
                  return next;
                })
              }
            />
          )}
          {node.childCount > 0 ? (
            <button
              className="tree-toggle tree-chevron"
              aria-label={`${expanded ? 'Collapse' : 'Expand'} subtasks of ${item.identifier}`}
              aria-expanded={node.children.length ? expanded : undefined}
              disabled={!node.children.length}
              title={
                node.children.length
                  ? `${expanded ? 'Collapse' : 'Expand'} subtasks (← / →)`
                  : !indentSubtasks
                    ? 'Subtasks are displayed as separate rows'
                    : 'No subtasks match the current filters'
              }
              onClick={(event) => {
                event.stopPropagation();
                toggleItem(item.id);
              }}
            >
              <ChevronRight size={14} className="disclosure-chevron" />
            </button>
          ) : (
            <span className="tree-spacer" aria-hidden="true" />
          )}
          {statusControl(item)}
          <span className="item-identifier">{item.identifier}</span>
          <span className={`work-row-title ${isDone(item) ? 'completed-title' : ''}`}>
            {item.title}
          </span>
          <AgentHint id={item.id} />
          {node.childCount > 0 && (
            <button
              className="tree-toggle tree-count"
              aria-label={`${node.completedChildren} of ${node.childCount} subtasks completed for ${item.identifier}`}
              aria-expanded={node.children.length ? expanded : undefined}
              disabled={!node.children.length}
              title={`${node.completedChildren} of ${node.childCount} subtasks completed${treeFiltered ? ` · ${node.children.length} shown by filters` : ''}`}
              onClick={(event) => {
                event.stopPropagation();
                toggleItem(item.id);
              }}
            >
              <ListTree size={12} aria-hidden="true" />
              {node.completedChildren}/{node.childCount}
            </button>
          )}
          {item.visibility === 'private' && (
            <LockKeyhole size={12} className="work-row-lock" aria-label="Private" />
          )}
          <span className="work-row-meta">
            <TagList tags={item.labels} />
            <SourceBadge item={item} />
            {depth > 0 && (
              <span className="sr-only">
                {statuses.find((status) => status.id === item.status)?.name}
              </span>
            )}
            {!node.matches && treeFiltered && (
              <span className="tree-context-label">Parent context</span>
            )}
          </span>
        </div>
        <span className="inline-control priority-cell" onClick={(e) => e.stopPropagation()}>
          <PriorityIcon priority={item.priority} />
          {item.priority !== 'none' && (
            <span className="priority-name">
              {priorities.find((p) => p.id === item.priority)?.name}
            </span>
          )}
          <Select
            disabled={saving}
            shortcut="p"
            aria-label={`Priority of ${item.identifier}`}
            value={item.priority}
            onChange={(e) => update(item, { priority: e.target.value as Priority })}
          >
            {priorities.map((p) => (
              <option value={p.id} key={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        </span>
        <span
          className={`inline-control assignee-cell ${assignee ? '' : 'unassigned'}`}
          onClick={(e) => e.stopPropagation()}
        >
          <Avatar user={assignee} size={20} />
          <Select
            disabled={saving}
            shortcut="a"
            aria-label={`Assignee of ${item.identifier}`}
            value={item.assigneeId || ''}
            onChange={(e) => update(item, { assigneeId: e.target.value || null })}
          >
            <option value="">Unassigned</option>
            {assigneeOptions(data.users, item.assigneeId, peopleFor(item)).map((u) => (
              <option key={u.id} value={u.id} disabled={u.disabled}>
                {u.label}
              </option>
            ))}
          </Select>
        </span>
        <span className={`work-row-date ${dateClass(item)}`}>
          {item[dateField] ? shortDate(item[dateField]) : ''}
        </span>
        <span className="work-row-actions">
          <HierarchyMenu
            item={item}
            disabled={saving}
            onParent={() => setParentTargets([item])}
            onClear={() => void setParentForItems([item], null)}
            onUpdate={(fields) => update(item, fields)}
          />
        </span>
      </div>
    );
  }
  const filtered = filterCount > 0 || !!search.trim();
  const scope = baseFilters.scope;
  const newItemButton = (
    <button className="button" onClick={() => createItem(projectId)}>
      <Plus size={15} />
      New item
      <kbd>C</kbd>
    </button>
  );
  const emptyState = board ? (
    <EmptyState
      title="No visible columns"
      description="Choose the columns to show in Customize board."
      action={
        <button className="button" onClick={() => setBoardSettingsOpen(true)}>
          Customize board
        </button>
      }
    />
  ) : items.length && filtered ? (
    <EmptyState
      title="No matching work items"
      description="Try another search or clear the filters."
      action={
        <button
          className="button"
          onClick={() => {
            clearFilters();
            setSearch('');
          }}
        >
          Clear filters
        </button>
      }
    />
  ) : items.length && !showDone ? (
    <EmptyState
      title="Everything here is done"
      description="Completed items are hidden."
      action={
        <button className="button" onClick={() => setShowDone(true)}>
          Show completed items
        </button>
      }
    />
  ) : (
    <EmptyState
      title={
        scope === 'inbox'
          ? 'Inbox is empty'
          : scope === 'my-work'
            ? 'Nothing assigned to you'
            : 'No work items yet'
      }
      action={newItemButton}
    />
  );
  return (
    <div
      className={`work-view ${board ? 'board-view' : 'list-view'} ${selecting ? 'is-selecting' : ''} ${activeFilters.length ? 'has-filter-chips' : ''} ${board && boardPreferences.compact ? 'board-compact' : ''}`}
    >
      <div className="work-head">
        <div className="work-toolbar">
          <div className="popover-parent">
            <button
              ref={filterTrigger}
              title="Filter (F)"
              className="button ghost work-filter-button"
              aria-expanded={filterOpen}
              onClick={() => {
                setFilterOpen(!filterOpen);
                setDisplayOpen(false);
              }}
            >
              <ListFilter size={15} />
              <span className="work-toolbar-label">Filter</span>
              {filterCount > 0 && <span className="work-filter-count">{filterCount}</span>}
            </button>
            {filterOpen && (
              <>
                <button
                  className="popover-dismiss"
                  aria-label="Close filters"
                  onClick={() => setFilterOpen(false)}
                />
                <div
                  ref={filterPanel}
                  className="popover work-menu work-filter-menu"
                  role="group"
                  aria-label="Filter work items"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.preventDefault();
                      event.stopPropagation();
                      setFilterOpen(false);
                      filterTrigger.current?.focus();
                    }
                  }}
                >
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <CircleDot size={15} aria-hidden="true" />
                      Status
                    </span>
                    <Select
                      placeholder="All statuses"
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value)}
                    >
                      <option value="">All statuses</option>
                      {statuses.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <SignalHigh size={15} aria-hidden="true" />
                      Priority
                    </span>
                    <Select
                      placeholder="All priorities"
                      value={priorityFilter}
                      onChange={(e) => setPriorityFilter(e.target.value)}
                    >
                      <option value="">All priorities</option>
                      {priorities.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <UserRound size={15} aria-hidden="true" />
                      Assignee
                    </span>
                    <Select
                      placeholder="Anyone"
                      value={assigneeFilter}
                      onChange={(e) => setAssigneeFilter(e.target.value)}
                    >
                      <option value="">Anyone</option>
                      <option value="me">Assigned to me</option>
                      {data.users.map((u) => (
                        <option value={u.id} key={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <Shapes size={15} aria-hidden="true" />
                      Type
                    </span>
                    <Select
                      placeholder="All types"
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value)}
                    >
                      <option value="">All types</option>
                      <option value="task">Task</option>
                      <option value="bug">Bug</option>
                      <option value="idea">Idea</option>
                      <option value="followup">Follow-up</option>
                    </Select>
                  </label>
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <Tag size={15} aria-hidden="true" />
                      Tag
                    </span>
                    <Select
                      placeholder="All tags"
                      value={tagFilter}
                      onChange={(e) => setTagFilter(e.target.value)}
                    >
                      <option value="">All tags</option>
                      <option value="untagged">No tags</option>
                      {tagOptions.map((group) => (
                        <option key={group.id} value={group.id}>
                          {group.name}
                        </option>
                      ))}
                      {tag && !tagOptions.some((group) => group.id === tagFilter) && (
                        <option value={tagFilter}>{tag} (no items here)</option>
                      )}
                    </Select>
                  </label>
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <Milestone size={15} aria-hidden="true" />
                      Milestone
                    </span>
                    <Select
                      placeholder="All milestones"
                      value={milestoneFilter}
                      onChange={(e) => setMilestoneFilter(e.target.value)}
                    >
                      <option value="">All milestones</option>
                      <option value="null">No milestone</option>
                      {data.milestones
                        .filter(
                          (m) =>
                            !projectId ||
                            m.projectId === projectId ||
                            items.some((item) => item.projectId === m.projectId),
                        )
                        .map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.title} · {data.projects.find((p) => p.id === m.projectId)?.name}
                          </option>
                        ))}
                    </Select>
                  </label>
                  {(repositories.length > 0 || sourceFilter) && (
                    <label className="work-menu-row">
                      <span className="work-menu-label">
                        <GitBranch size={15} aria-hidden="true" />
                        Source
                      </span>
                      <Select
                        placeholder="All sources"
                        value={sourceFilter}
                        onChange={(e) => setSourceFilter(e.target.value)}
                      >
                        <option value="">All sources</option>
                        <option value="native">Native · Trestl</option>
                        <option value="gitea">Gitea</option>
                        <option value="gitlab">GitLab</option>
                        <option value="github">GitHub</option>
                        <optgroup label="Repositories">
                          {repositories.map((source) => (
                            <option
                              key={source.integrationId}
                              value={`integration:${source.integrationId}`}
                            >
                              {source.repository} · {new URL(source.url).host}
                            </option>
                          ))}
                        </optgroup>
                        {sourceFilter.startsWith('integration:') &&
                          !repositories.some(
                            (source) => sourceFilter === `integration:${source.integrationId}`,
                          ) && (
                            <option value={sourceFilter}>Saved repository (no items here)</option>
                          )}
                      </Select>
                    </label>
                  )}
                  <label className="work-menu-row">
                    <span className="work-menu-label">
                      <ListTree size={15} aria-hidden="true" />
                      Hierarchy
                    </span>
                    <Select
                      placeholder="All levels"
                      value={hierarchyFilter}
                      onChange={(event) => setHierarchyFilter(event.target.value)}
                    >
                      <option value="">All levels</option>
                      <option value="top-level">Top level only</option>
                      <option value="has-subtasks">Has subtasks</option>
                      <option value="subtasks">Subtasks of…</option>
                    </Select>
                  </label>
                  {hierarchyFilter === 'subtasks' && (
                    <label className="work-menu-row">
                      <span className="work-menu-label work-menu-sublabel">Subtasks of</span>
                      <Select
                        searchable
                        aria-label="Subtasks of"
                        value={parentFilter}
                        onChange={(event) => setParentFilter(event.target.value)}
                      >
                        <option value="">Choose a parent…</option>
                        {data.items
                          .filter((item) => progress.has(item.id))
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.identifier} · {item.title}
                            </option>
                          ))}
                        {parentFilter &&
                          !data.items.some(
                            (item) => item.id === parentFilter && progress.has(item.id),
                          ) && (
                            <option value={parentFilter}>Saved parent (no subtasks here)</option>
                          )}
                      </Select>
                    </label>
                  )}
                  <div className="menu-separator" />
                  <button className="menu-item" disabled={!filterCount} onClick={clearFilters}>
                    <X size={15} aria-hidden="true" />
                    Clear filters
                  </button>
                </div>
              </>
            )}
          </div>
          <label className="list-search">
            <Search size={15} />
            <input
              ref={searchInput}
              aria-label="Search work items"
              placeholder="Search work items…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setSearch('');
                  event.currentTarget.blur();
                }
              }}
            />
            {search ? (
              <button onClick={() => setSearch('')} aria-label="Clear search">
                <X size={13} />
              </button>
            ) : (
              <kbd>{formatShortcut('mod+f')}</kbd>
            )}
          </label>
          <div className="toolbar-spacer" />
          {!board && (
            <button
              className="button ghost selection-toggle"
              title={selecting ? 'Done selecting' : 'Select items'}
              aria-label={selecting ? 'Done selecting' : 'Select items'}
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelected(new Set());
              }}
            >
              <ListChecks size={15} aria-hidden="true" />
              <span className="work-toolbar-label">{selecting ? 'Done' : 'Select'}</span>
            </button>
          )}
          <button
            className="icon-button save-view-button"
            title="Save view"
            aria-label="Save view"
            onClick={() => setSaveOpen(true)}
          >
            <BookmarkPlus size={16} />
          </button>
          {!board && (
            <span className="work-group-select">
              <Select
                className="toolbar"
                aria-label="Group by"
                title="Group by"
                prefix="Group"
                icon={<Rows3 aria-hidden="true" />}
                value={groupBy}
                onChange={(e) => setGroupBy(e.target.value)}
              >
                {groupingOptions.map((group) => (
                  <option key={group.id} value={group.id}>
                    {group.name}
                  </option>
                ))}
              </Select>
            </span>
          )}
          {board && (
            <button
              className="button ghost board-customize-button"
              title="Customize board. Drag column handles to rearrange. Drag cards to move or reorder; Alt + ↑ / ↓ reorders a focused card."
              aria-label="Customize board"
              onClick={() => setBoardSettingsOpen(true)}
            >
              <Settings2 size={15} />
              <span className="work-toolbar-label">Customize</span>
            </button>
          )}
          <div className="popover-parent">
            <button
              className="button ghost display-button"
              ref={displayTrigger}
              aria-label="Display"
              title="Display"
              aria-expanded={displayOpen}
              onClick={() => {
                setDisplayOpen(!displayOpen);
                setFilterOpen(false);
              }}
            >
              <SlidersHorizontal size={15} />
              <span className="work-toolbar-label">Display</span>
            </button>
            {displayOpen && (
              <>
                <button
                  className="popover-dismiss"
                  aria-label="Close display options"
                  onClick={() => setDisplayOpen(false)}
                />
                <div
                  className="popover work-menu work-display-menu"
                  role="group"
                  aria-label="Display options"
                >
                  {!board && (
                    <label className="work-menu-row work-display-group">
                      <span className="work-menu-label">
                        <Rows3 size={15} aria-hidden="true" />
                        Group by
                      </span>
                      <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
                        {groupingOptions.map((group) => (
                          <option key={group.id} value={group.id}>
                            {group.name}
                          </option>
                        ))}
                      </Select>
                    </label>
                  )}
                  {!board && (
                    <label className="check-field work-menu-check">
                      <input
                        type="checkbox"
                        checked={indentSubtasks}
                        onChange={(event) => setIndentSubtasks(event.target.checked)}
                      />
                      Show subtasks under their parent
                    </label>
                  )}
                  <label className="check-field work-menu-check">
                    <input
                      type="checkbox"
                      checked={showDone}
                      onChange={(e) => setShowDone(e.target.checked)}
                    />
                    Show completed items
                  </label>
                </div>
              </>
            )}
          </div>
        </div>
        <Disclosure open={activeFilters.length > 0}>
          <div className="work-filter-chips" role="group" aria-label="Active filters">
            {activeFilters.map((filter) => (
              <span className="work-filter-chip" key={filter.id}>
                <button
                  className="work-filter-chip-label"
                  title="Edit filters"
                  onClick={() => {
                    setFilterOpen(true);
                    setDisplayOpen(false);
                  }}
                >
                  <span>{filter.label}</span>
                  {filter.id === 'tag' && tag && <TagDot name={tag} />}
                  {filter.value}
                </button>
                <button
                  className="work-filter-chip-remove"
                  aria-label={`Remove ${filter.label} filter`}
                  title="Remove filter"
                  onClick={filter.clear}
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            {activeFilters.length > 1 && (
              <button className="button ghost sm" onClick={clearFilters}>
                Clear all
              </button>
            )}
          </div>
        </Disclosure>
      </div>
      {boardSettingsOpen && (
        <BoardSettings
          value={boardPreferences}
          onSave={customizeBoard}
          onClose={() => setBoardSettingsOpen(false)}
        />
      )}
      <div ref={listRef} className={board ? 'board-columns' : 'work-groups'}>
        {(board ? groups.length === 0 : visible.length === 0) ? (
          emptyState
        ) : board ? (
          boardGroups.map((group) => (
            <section
              key={group.id}
              data-board-status={group.id}
              className={`board-column ${dropTarget?.status === group.id ? 'drop-ready' : ''} ${columnDragging === group.id ? 'column-dragging' : ''} ${landed === group.id ? 'is-landed' : ''}`}
            >
              <header className="board-column-header">
                <StatusIcon status={group.id as Status} />
                <strong>{group.name}</strong>
                <span className="board-column-count">{group.items.length}</span>
                <span className="board-column-actions">
                  <button
                    className="icon-button sm"
                    onClick={() => createItem(projectId, group.id as Status)}
                    aria-label={`Add ${group.name} item`}
                    title={`Add ${group.name} item`}
                  >
                    <Plus size={15} />
                  </button>
                  <button
                    className="icon-button sm board-column-handle"
                    aria-label={`Rearrange ${group.name} column`}
                    title="Drag to rearrange, or press Enter to customize"
                    onClick={() => {
                      if (!suppressClick.current) setBoardSettingsOpen(true);
                    }}
                    onPointerDown={(event) => {
                      if (event.button !== 0) return;
                      event.currentTarget.setPointerCapture(event.pointerId);
                      pointerDrag.current = {
                        id: group.id,
                        kind: 'column',
                        x: event.clientX,
                        y: event.clientY,
                        moved: false,
                      };
                    }}
                  >
                    <GripVertical size={14} />
                  </button>
                </span>
              </header>
              <div className="board-column-cards">
                {group.items.map((item) => (
                  <article
                    key={item.id}
                    className={`board-card ${dragging === item.id ? 'dragging' : ''} ${dragging === item.id || settling === item.id ? 'is-placeholder' : ''}`}
                    onPointerDown={(e) => {
                      if (
                        saving ||
                        e.button !== 0 ||
                        (e.target as HTMLElement).closest('select,input,button,a')
                      )
                        return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      pointerDrag.current = {
                        id: item.id,
                        kind: 'card',
                        x: e.clientX,
                        y: e.clientY,
                        moved: false,
                      };
                    }}
                    onClick={() => {
                      if (!suppressClick.current) openItem(item.id);
                    }}
                    onKeyDown={(e) => {
                      if (
                        e.target === e.currentTarget &&
                        e.altKey &&
                        ['ArrowUp', 'ArrowDown'].includes(e.key)
                      ) {
                        e.preventDefault();
                        const index = group.items.findIndex((entry) => entry.id === item.id);
                        if (e.key === 'ArrowUp' && index > 0)
                          void moveCard(item, item.status, group.items[index - 1].id);
                        if (e.key === 'ArrowDown' && index < group.items.length - 1)
                          void moveCard(item, item.status, group.items[index + 2]?.id || null);
                      }
                      if (e.target === e.currentTarget && e.key === 'Enter') {
                        e.preventDefault();
                        openItem(item.id);
                      }
                    }}
                    tabIndex={0}
                    role="button"
                    data-item-id={item.id}
                    aria-label={`${item.identifier} ${item.title}`}
                  >
                    <div className="board-card-meta">
                      <span className="board-card-key">{item.identifier}</span>
                      <AgentHint id={item.id} />
                      {item.visibility === 'private' && (
                        <LockKeyhole size={12} aria-label="Private" />
                      )}
                      <PriorityIcon priority={item.priority} />
                    </div>
                    <h3 className="board-card-title">{item.title}</h3>
                    {progress.has(item.id) && (
                      <span className="board-card-progress">
                        <ListTree size={12} aria-hidden="true" />
                        {progress.get(item.id)!.done}/{progress.get(item.id)!.total} subtasks done
                      </span>
                    )}
                    <SourceBadge item={item} />
                    <div className="board-card-footer" data-tag-scope>
                      {statusControl(item)}
                      {boardPreferences.showLabels && item.labels.length > 0 && (
                        <span className="board-card-tags">
                          <TagList tags={item.labels} />
                        </span>
                      )}
                      {item[dateField] && (
                        <span className={`board-card-date ${dateClass(item)}`}>
                          <CalendarDays size={12} />
                          {shortDate(item[dateField])}
                        </span>
                      )}
                      <Avatar user={data.users.find((u) => u.id === item.assigneeId)} size={20} />
                    </div>
                  </article>
                ))}
                <button
                  className="board-add"
                  onClick={() => createItem(projectId, group.id as Status)}
                >
                  <Plus size={14} />
                  Add item
                </button>
              </div>
            </section>
          ))
        ) : (
          <>
            <div className="work-columns" aria-hidden="true">
              <span className="work-columns-title">Title</span>
              <span>Priority</span>
              <span>Assignee</span>
              <span className="work-columns-date">
                {dateField === 'followUpDate' ? 'Follow-up' : 'Due'}
              </span>
              <span />
            </div>
            {groups.map((group) => {
              const isCollapsed = collapsed.has(group.id);
              return (
                <section
                  key={group.id}
                  className={`work-group ${isCollapsed ? 'is-collapsed' : ''}`}
                >
                  <div className="work-group-header">
                    <button
                      className="work-group-toggle"
                      aria-expanded={!isCollapsed}
                      onClick={() =>
                        setCollapsed((prev) => {
                          const next = new Set(prev);
                          next.has(group.id) ? next.delete(group.id) : next.add(group.id);
                          return next;
                        })
                      }
                    >
                      <ChevronRight size={14} className="disclosure-chevron" />
                      {groupBy === 'status' ? (
                        <StatusIcon status={group.id as Status} />
                      ) : groupBy === 'priority' ? (
                        <PriorityIcon priority={group.id as Priority} />
                      ) : groupBy === 'tag' ? (
                        group.id === 'untagged' ? (
                          <Tag size={14} className="work-group-icon" />
                        ) : (
                          <TagDot name={group.name} />
                        )
                      ) : null}
                      <strong>{group.name}</strong>
                      <span
                        className="work-group-count"
                        title={`${group.items.length} ${indentSubtasks ? 'top-level ' : ''}items`}
                      >
                        {group.items.length}
                      </span>
                    </button>
                    <button
                      className="icon-button sm work-group-add"
                      aria-label={`Add item to ${group.name}`}
                      title="Add item"
                      onClick={() => addToGroup(group.id)}
                    >
                      <Plus size={15} />
                    </button>
                  </div>
                  <Disclosure open={!isCollapsed}>
                    <>
                      <div
                        role="tree"
                        aria-label={groupBy === 'none' ? group.name : `${group.name} work items`}
                      >
                        {(indentSubtasks
                          ? flattenWorkTree(
                              group.items.map((item) => tree.nodes.get(item.id)!),
                              expandedItems,
                            )
                          : group.items.map((item, index) => ({
                              node: { ...tree.nodes.get(item.id)!, children: [] },
                              depth: 0,
                              position: index + 1,
                              setSize: group.items.length,
                            }))
                        ).map(itemRow)}
                      </div>
                      <button className="add-item-row" onClick={() => addToGroup(group.id)}>
                        <Plus size={14} />
                        Add item
                      </button>
                    </>
                  </Disclosure>
                </section>
              );
            })}
          </>
        )}
      </div>
      <div className="work-footer">
        <span>
          {visible.length} work {visible.length === 1 ? 'item' : 'items'}
          {projectId && <span className="work-footer-note">Includes subprojects</span>}
        </span>
        <span className="work-footer-keys">
          {saving ? (
            'Saving…'
          ) : (
            <>
              <span>
                <kbd>J</kbd>
                <kbd>K</kbd> navigate
              </span>
              <span>
                <kbd>↵</kbd> open
              </span>
              {!board && (
                <span>
                  <kbd>←</kbd>
                  <kbd>→</kbd> subtasks
                </span>
              )}
            </>
          )}
        </span>
      </div>
      {selecting && !board && (
        <div className="work-bulk-bar" role="toolbar" aria-label="Selected work items">
          <span className={`work-bulk-count ${selected.size ? '' : 'is-empty'}`}>
            {selected.size} selected
          </span>
          <span className="work-bulk-divider" aria-hidden="true" />
          <button
            disabled={!visible.length || selected.size === visible.length}
            onClick={() => setSelected(new Set(visible.map((item) => item.id)))}
          >
            Select all {visible.length} matching
          </button>
          <button
            disabled={!selected.size || saving}
            onClick={() => setParentTargets(data.items.filter((item) => selected.has(item.id)))}
          >
            <ListTree size={14} aria-hidden="true" />
            Set parent
          </button>
          <button disabled={!selected.size} onClick={() => setSelected(new Set())}>
            Clear selection
          </button>
          <span className="work-bulk-divider" aria-hidden="true" />
          <button
            className="work-bulk-close"
            aria-label="Done selecting"
            title="Done selecting"
            onClick={() => {
              setSelecting(false);
              setSelected(new Set());
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      {parentTargets && (
        <ParentPicker
          items={parentTargets}
          onClose={() => setParentTargets(null)}
          onSave={(parentId) => setParentForItems(parentTargets, parentId)}
        />
      )}
      {/* After the picker, which stays open while this asks. */}
      {accessDialog}
      {saveOpen && (
        <Modal title="Save this view" onClose={() => setSaveOpen(false)}>
          <form
            className="simple-form"
            onSubmit={(e) => {
              e.preventDefault();
              saveView();
            }}
          >
            <p className="muted">Keep this list and its filters in your sidebar.</p>
            <label className="field">
              View name
              <input
                className="input"
                autoFocus
                value={viewName}
                onChange={(e) => setViewName(e.target.value)}
                required
                placeholder="e.g. Platform priorities"
                maxLength={100}
              />
            </label>
            <div className="form-actions">
              <button type="button" className="button ghost" onClick={() => setSaveOpen(false)}>
                Cancel
              </button>
              <button disabled={saving} className="button primary">
                Save view
              </button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  );
}
