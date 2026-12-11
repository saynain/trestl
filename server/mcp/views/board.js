// @ts-check
/* The project board view: the result of show_project_board. Status changes from a card's
   menu; a card opens the work item in place. No drag and drop. */
(function () {
  'use strict';
  const T = /** @type {any} */ (window).TrestlApp;
  const h = T.h;
  const root = /** @type {HTMLElement} */ (document.getElementById('app'));
  /** @type {any} */
  let lifecycleState = { phase: 'connecting' };
  /** @type {any} */
  let shownResult = null;
  /** @type {any} */
  let board = null;
  /** @type {{ ref: string, detail: any, error: string } | null} */
  let open = null;
  /** Item id being saved. */
  let saving = '';
  let notice = '';
  let error = '';
  /** Folded lanes the user opened. @type {Set<string>} */
  const expanded = new Set();
  const narrow = () => window.innerWidth <= 520;
  let wasNarrow = narrow();
  const rerender = T.mount(root, build);

  /** @param {any} data */
  function normalize(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.columns)) return null;
    const columns = data.columns
      .filter((/** @type {any} */ c) => c && typeof c === 'object')
      .map((/** @type {any} */ c) => ({
        status: typeof c.status === 'string' ? c.status : '',
        label: typeof c.label === 'string' && c.label ? c.label : T.statusName(c.status),
        items: Array.isArray(c.items)
          ? c.items.filter(
              (/** @type {any} */ i) => i && typeof i === 'object' && (i.id || i.identifier),
            )
          : [],
        total: typeof c.total === 'number' ? c.total : null,
      }));
    return {
      project: data.project && typeof data.project === 'object' ? data.project : {},
      columns,
      people: data.people || {},
      webUrl: T.safeUrl(data.webUrl),
      canWrite: data.canWrite === true,
      viewerId: typeof data.viewerId === 'string' ? data.viewerId : null,
    };
  }

  function build() {
    const waiting = T.lifecycle(lifecycleState, 'board', reload);
    if (waiting) return waiting;
    if (lifecycleState.result !== shownResult) {
      shownResult = lifecycleState.result;
      board = normalize(T.structured(shownResult));
    }
    if (!board) return T.notice('empty', T.resultText(shownResult) || 'Nothing to show.');
    if (open) {
      if (open.detail) return open.detail.render();
      return h(
        'div',
        { class: 'item' },
        h(
          'button',
          { type: 'button', class: 'back', dataset: { key: 'back' }, on: { click: back } },
          T.icon('back'),
          'Board',
        ),
        open.error ? T.notice('error', open.error) : T.notice('loading', `Loading ${open.ref}…`),
      );
    }
    return renderBoard();
  }

  function renderBoard() {
    const { project, columns, people, webUrl } = board;
    const canWrite = board.canWrite && T.canCallTools();
    const canOpen = T.canCallTools();
    const total = columns.reduce(
      (/** @type {number} */ n, /** @type {any} */ c) => n + (c.total ?? c.items.length),
      0,
    );
    const name = typeof project.name === 'string' && project.name ? project.name : 'Board';
    return h(
      'div',
      { class: 'board-view' },
      h(
        'header',
        { class: 'list-head' },
        h(
          'h1',
          { class: 'list-title' },
          typeof project.key === 'string' && project.key
            ? h('span', { class: 'key', text: project.key })
            : null,
          h('span', { class: 'list-name', text: name }),
          h('span', { class: 'count', text: String(total) }),
        ),
        webUrl ? T.openButton(webUrl) : null,
      ),
      notice ? T.notice('info', notice) : null,
      error ? T.notice('error', error) : null,
      total === 0
        ? T.notice('empty', 'No work items on this board yet.')
        : h(
            'div',
            { class: 'lanes', role: 'list' },
            columns.map((/** @type {any} */ column) => {
              const count = column.total ?? column.items.length;
              // Stacked on a narrow frame, finished work folds away until asked for.
              const foldable =
                narrow() &&
                column.items.length > 0 &&
                (column.status === 'done' || column.status === 'canceled');
              const folded = foldable && !expanded.has(column.status);
              const headContent = [
                T.statusGlyph(column.status),
                h('span', { class: 'lane-name', text: column.label }),
                h('span', {
                  class: `count${column.items.length ? '' : ' is-zero'}`,
                  text: String(count),
                }),
              ];
              return h(
                'section',
                {
                  class: `lane${column.items.length ? '' : ' is-empty'}${folded ? ' is-folded' : ''}`,
                  role: 'listitem',
                  'aria-label': `${column.label}, ${count}`,
                },
                h(
                  'h2',
                  { class: 'lane-head' },
                  foldable
                    ? h(
                        'button',
                        {
                          type: 'button',
                          class: 'lane-toggle',
                          'aria-expanded': folded ? 'false' : 'true',
                          dataset: { key: `lane-${column.status}` },
                          on: {
                            click: () => {
                              if (folded) expanded.add(column.status);
                              else expanded.delete(column.status);
                              rerender();
                            },
                          },
                        },
                        headContent,
                        h('span', { class: 'lane-caret' }, T.icon('chevron')),
                      )
                    : headContent,
                ),
                column.items.length && !folded
                  ? h(
                      'ul',
                      { class: 'cards', role: 'list' },
                      column.items.map((/** @type {any} */ item) =>
                        card(item, people, canWrite, canOpen),
                      ),
                    )
                  : null,
                !folded && column.total !== null && column.total > column.items.length && webUrl
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'more',
                        on: { click: () => T.openLink(webUrl).catch(() => undefined) },
                      },
                      `${column.total - column.items.length} more in Trestl`,
                    )
                  : null,
              );
            }),
          ),
    );
  }

  /** @param {any} item @param {any} people @param {boolean} canWrite @param {boolean} canOpen */
  function card(item, people, canWrite, canOpen) {
    const ref = T.itemRef(item);
    const title = typeof item.title === 'string' && item.title ? item.title : 'Untitled';
    const due = T.shortDate(item.dueDate);
    const assignee = T.person(people, item.assigneeId);
    const busy = saving === item.id;
    const status = canWrite
      ? h(
          'button',
          {
            type: 'button',
            class: 'card-status',
            'aria-haspopup': 'menu',
            'aria-expanded': 'false',
            'aria-label': `${ref} status: ${T.statusName(item.status)}. Change status`,
            disabled: !!saving,
            dataset: { key: `status-${item.id}` },
            on: {
              click: (/** @type {MouseEvent} */ event) =>
                T.openMenu(
                  /** @type {HTMLElement} */ (event.currentTarget),
                  T.statuses.map((/** @type {any} */ s) => ({
                    id: s.id,
                    label: s.name,
                    glyph: T.statusGlyph(s.id),
                    current: s.id === item.status,
                  })),
                  (/** @type {string} */ next) => setStatus(item, next),
                ),
            },
          },
          T.statusGlyph(item.status),
        )
      : h('span', { class: 'card-status' }, T.statusGlyph(item.status));
    return h(
      'li',
      { class: `card${busy ? ' is-busy' : ''}`, 'aria-busy': busy ? 'true' : undefined },
      h(
        'div',
        { class: 'card-top' },
        status,
        h('span', { class: 'key', text: ref }),
        busy ? h('span', { class: 'muted', text: 'Saving…' }) : null,
        h('span', { class: 'flex' }),
        T.priorityGlyph(item.priority),
      ),
      canOpen
        ? h(
            'button',
            {
              type: 'button',
              class: 'card-title',
              dataset: { key: `card-${item.id}` },
              title: `Open ${ref}`,
              on: { click: () => openItem(item) },
            },
            title,
          )
        : h('span', { class: 'card-title', text: title }),
      T.tagList(item.labels, 1) || due || assignee
        ? h(
            'div',
            { class: 'card-foot' },
            T.tagList(item.labels, 1),
            h('span', { class: 'flex' }),
            due
              ? h('span', {
                  class: `row-date ${T.dueState(item.dueDate, item.status)}`,
                  title: `Due ${due}`,
                  text: due,
                })
              : null,
            assignee ? T.avatar(assignee) : null,
          )
        : null,
    );
  }

  /** @param {any} item @param {string} status */
  async function setStatus(item, status) {
    const ref = T.itemRef(item);
    saving = item.id;
    notice = '';
    error = '';
    rerender();
    try {
      const result = await T.callTool('update_work_item', {
        item: ref,
        expectedRevision: T.revisionOf(item),
        status,
      });
      if (result.isError) {
        if (T.isConflict(result))
          notice = `${ref} changed in the meantime. The board has been refreshed.`;
        else error = T.resultText(result) || `Could not change ${ref}.`;
      } else {
        T.updateModelContext(
          `The user moved ${ref} to ${T.statusName(status)} on the Trestl board.`,
        );
      }
    } catch (e) {
      error = `Could not reach Trestl: ${/** @type {Error} */ (e).message}`;
    }
    await refresh();
    saving = '';
    rerender();
  }

  /** @param {any} item */
  async function openItem(item) {
    const ref = T.itemRef(item);
    open = { ref, detail: null, error: '' };
    rerender();
    try {
      const result = await T.callTool('show_work_item', { item: ref });
      if (!open || open.ref !== ref) return;
      const data = T.normalizeItem(T.structured(result));
      if (result.isError || !data) open.error = T.resultText(result) || `Could not open ${ref}.`;
      else {
        if (!data.viewerId) data.viewerId = board.viewerId;
        open.detail = T.createItemDetail(data, {
          rerender,
          back: { label: 'Board', onBack: back },
        });
      }
    } catch (e) {
      if (open) open.error = `Could not open ${ref}: ${/** @type {Error} */ (e).message}`;
    }
    rerender();
    focusKey('back');
  }
  async function back() {
    const id = open && open.detail ? open.detail.data.item.id : null;
    const changed = !!(open && open.detail);
    open = null;
    rerender();
    if (id) focusKey(`card-${id}`);
    if (changed) {
      await refresh();
      rerender();
      if (id) focusKey(`card-${id}`);
    }
  }
  /** @param {string} key */
  function focusKey(key) {
    const el = /** @type {HTMLElement | null} */ (
      root.querySelector(`[data-key="${CSS.escape(key)}"]`)
    );
    if (el) el.focus();
  }
  function projectArg() {
    const input = lifecycleState.input || {};
    if (typeof input.project === 'string' && input.project) return input;
    const p = board && board.project;
    return { project: (p && (p.key || p.id)) || '' };
  }
  async function refresh() {
    try {
      const result = await T.callTool('show_project_board', projectArg());
      const next = normalize(T.structured(result));
      if (!result.isError && next) {
        if (!next.viewerId) next.viewerId = board.viewerId;
        board = next;
      }
    } catch {
      // Keep the current board.
    }
  }
  async function reload() {
    lifecycleState = { ...lifecycleState, phase: 'input' };
    rerender();
    let result;
    try {
      result = await T.callTool('show_project_board', projectArg());
    } catch (e) {
      result = {
        isError: true,
        content: [{ type: 'text', text: String(/** @type {Error} */ (e).message) }],
      };
    }
    lifecycleState = { ...lifecycleState, phase: 'result', result };
    rerender();
  }

  window.addEventListener('resize', () => {
    if (narrow() !== wasNarrow) {
      wasNarrow = narrow();
      if (board && !open) rerender();
    }
  });

  T.start({
    name: 'trestl-board',
    render(/** @type {any} */ state) {
      lifecycleState = { ...state };
      rerender();
    },
  });
})();
