// @ts-check
/* The ready work view: the result of show_ready_work, with claiming and an in-place item view. */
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
  let list = null;
  /** Per item id: 'claiming' | 'claimed' | an error message. @type {Map<string, string>} */
  const claims = new Map();
  /** @type {{ ref: string, detail: any, error: string } | null} */
  let open = null;
  let notice = '';
  let loadingMore = false;
  const rerender = T.mount(root, build);

  /** @param {any} data */
  function normalize(data) {
    if (!data || typeof data !== 'object') return null;
    const items = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data.data)
        ? data.data
        : null;
    if (!items) return null;
    return {
      items: items.filter(
        (/** @type {any} */ i) => i && typeof i === 'object' && (i.id || i.identifier),
      ),
      projects: data.projects && typeof data.projects === 'object' ? data.projects : {},
      more: typeof data.nextCursor === 'string' && !!data.nextCursor,
      cursor: typeof data.nextCursor === 'string' ? data.nextCursor : '',
      webUrl: T.safeUrl(data.webUrl),
      canWrite: data.canWrite === true,
      viewerId: typeof data.viewerId === 'string' ? data.viewerId : null,
    };
  }
  /** @param {any} projects @param {unknown} id */
  function projectOf(projects, id) {
    if (typeof id !== 'string' || !id) return null;
    const p = Array.isArray(projects) ? projects.find((x) => x && x.id === id) : projects[id];
    if (!p || typeof p !== 'object') return null;
    return {
      key: typeof p.key === 'string' ? p.key : '',
      name: typeof p.name === 'string' ? p.name : '',
    };
  }

  function build() {
    const waiting = T.lifecycle(lifecycleState, 'ready work', reload);
    if (waiting) return waiting;
    if (lifecycleState.result !== shownResult) {
      shownResult = lifecycleState.result;
      list = normalize(T.structured(shownResult));
    }
    if (!list) return T.notice('empty', T.resultText(shownResult) || 'Nothing to show.');
    if (open) {
      if (open.detail) return open.detail.render();
      return h(
        'div',
        { class: 'item' },
        backButton(),
        open.error ? T.notice('error', open.error) : T.notice('loading', `Loading ${open.ref}…`),
      );
    }
    return renderList();
  }
  function backButton() {
    return h(
      'button',
      { type: 'button', class: 'back', dataset: { key: 'back' }, on: { click: back } },
      T.icon('back'),
      'Ready work',
    );
  }

  function renderList() {
    const { items, projects, more, webUrl } = list;
    const canWrite = list.canWrite && T.canCallTools();
    const canOpen = T.canCallTools();
    const projectIds = new Set(items.map((/** @type {any} */ i) => i.projectId).filter(Boolean));
    const showProject = projectIds.size > 1;
    const header = h(
      'header',
      { class: 'list-head' },
      h(
        'h1',
        { class: 'list-title' },
        'Ready work',
        h('span', { class: 'count', text: String(items.length) + (more ? '+' : '') }),
      ),
      webUrl ? T.openButton(webUrl) : null,
    );
    if (!items.length)
      return h(
        'div',
        { class: 'list' },
        header,
        T.notice(
          'empty',
          'Nothing is ready. Work shows up here when it is todo, unassigned or yours, and not blocked.',
        ),
      );
    const listEl = h(
      'div',
      { class: 'list' },
      header,
      notice ? T.notice('info', notice) : null,
      h(
        'ul',
        { class: 'rows', role: 'list' },
        items.map((/** @type {any} */ item) => {
          const ref = T.itemRef(item);
          const claim = claims.get(item.id) || '';
          const claimed = claim === 'claimed';
          const project = projectOf(projects, item.projectId);
          const due = T.shortDate(item.dueDate);
          const title = typeof item.title === 'string' && item.title ? item.title : 'Untitled';
          const content = [
            T.statusGlyph(claimed ? 'in_progress' : item.status),
            h('span', { class: 'key', text: ref }),
            h('span', { class: 'row-title', text: title }),
            T.tagList(item.labels, 1),
            h(
              'span',
              { class: 'row-meta' },
              showProject && project && project.key
                ? h('span', { class: 'row-project', title: project.name, text: project.key })
                : null,
              T.priorityGlyph(item.priority),
              h('span', {
                class: `row-date ${T.dueState(item.dueDate, item.status)}`,
                title: due ? `Due ${due}` : undefined,
                text: due,
              }),
            ),
          ];
          return h(
            'li',
            { class: `row${claimed ? ' is-claimed' : ''}`, dataset: { tagScope: '' } },
            canOpen
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'row-main',
                    dataset: { key: `row-${item.id}` },
                    'aria-label': `${ref} ${title}. Open`,
                    on: { click: () => openItem(item) },
                  },
                  content,
                )
              : h('div', { class: 'row-main' }, content),
            claimed
              ? h('span', { class: 'row-claimed' }, T.icon('check'), 'Claimed by you')
              : canWrite
                ? h('button', {
                    type: 'button',
                    class: `button sm row-action${claim === 'claiming' ? ' is-busy' : ''}`,
                    dataset: { key: `claim-${item.id}` },
                    'aria-label': `Claim ${ref}`,
                    disabled: claim === 'claiming',
                    text: claim === 'claiming' ? 'Claiming…' : 'Claim',
                    on: { click: () => claimItem(item) },
                  })
                : null,
            claim && claim !== 'claiming' && !claimed
              ? h('p', { class: 'row-error', role: 'alert', text: claim })
              : null,
          );
        }),
      ),
      more && canOpen
        ? h(
            'button',
            {
              type: 'button',
              class: 'more',
              dataset: { key: 'more' },
              disabled: loadingMore,
              on: { click: loadMore },
            },
            loadingMore ? 'Loading…' : 'Show more',
          )
        : null,
    );
    // One key column per list, as wide as its longest key, so titles line up.
    const keyChars = Math.min(
      12,
      Math.max(4, ...items.map((/** @type {any} */ i) => T.itemRef(i).length)),
    );
    listEl.style.setProperty('--key-width', `${keyChars}ch`);
    return listEl;
  }

  /** The next page, appended; items already shown are not repeated. */
  async function loadMore() {
    loadingMore = true;
    rerender();
    try {
      const result = await T.callTool('show_ready_work', {
        ...(lifecycleState.input || {}),
        cursor: list.cursor,
      });
      const next = normalize(T.structured(result));
      if (!result.isError && next) {
        const known = new Set(list.items.map((/** @type {any} */ i) => i.id));
        list.items = [
          ...list.items,
          ...next.items.filter((/** @type {any} */ i) => !known.has(i.id)),
        ];
        list.projects = { ...list.projects, ...next.projects };
        list.more = next.more && next.cursor !== list.cursor;
        list.cursor = next.cursor;
      } else notice = T.resultText(result) || 'Could not load more.';
    } catch (error) {
      notice = `Could not load more: ${/** @type {Error} */ (error).message}`;
    }
    loadingMore = false;
    rerender();
  }

  /** @param {any} item */
  async function claimItem(item) {
    const ref = T.itemRef(item);
    claims.set(item.id, 'claiming');
    notice = '';
    rerender();
    try {
      const result = await T.callTool('claim_work_item', { item: ref, idempotencyKey: T.newKey() });
      if (result.isError) {
        claims.delete(item.id);
        // Someone else won the claim, or the item stopped being ready: show what is ready now.
        notice =
          T.isConflict(result) || /already|only todo/i.test(T.resultText(result))
            ? `${ref} is no longer available. The list has been refreshed.`
            : '';
        if (!notice) claims.set(item.id, T.resultText(result) || 'Could not claim this item.');
        if (notice) await refresh();
      } else {
        claims.set(item.id, 'claimed');
        const changed = T.structured(result);
        if (
          changed &&
          changed.item &&
          typeof changed.item.assigneeId === 'string' &&
          !list.viewerId
        )
          list.viewerId = changed.item.assigneeId;
        // The key and the action only: a title is text other people wrote (prompt injection).
        T.updateModelContext(
          `The user claimed ${ref} in the Trestl view: it is now in progress and assigned to them.`,
        );
      }
    } catch (error) {
      claims.set(
        item.id,
        error && /** @type {any} */ (error).kind === 'timeout'
          ? 'No answer from Trestl. Open the item to check before trying again.'
          : 'Could not reach Trestl.',
      );
    }
    rerender();
  }

  /** @param {any} item */
  async function openItem(item) {
    const ref = T.itemRef(item);
    open = { ref, detail: null, error: '' };
    rerender();
    focusKey('back');
    try {
      const result = await T.callTool('show_work_item', { item: ref });
      if (!open || open.ref !== ref) return;
      const data = T.normalizeItem(T.structured(result));
      if (result.isError || !data) open.error = T.resultText(result) || `Could not open ${ref}.`;
      else {
        if (!data.viewerId) data.viewerId = list.viewerId;
        open.detail = T.createItemDetail(data, {
          rerender,
          back: { label: 'Ready work', onBack: back },
        });
      }
    } catch (error) {
      if (open) open.error = `Could not open ${ref}: ${/** @type {Error} */ (error).message}`;
    }
    rerender();
    if (open && open.detail) focusKey('back');
  }
  function back() {
    const id = open && open.detail ? open.detail.data.item.id : null;
    const ref = open ? open.ref : '';
    open = null;
    rerender();
    const row = list.items.find((/** @type {any} */ i) => i.id === id || T.itemRef(i) === ref);
    if (row) focusKey(`row-${row.id}`);
    refresh();
  }
  /** @param {string} key */
  function focusKey(key) {
    const el = /** @type {HTMLElement | null} */ (
      root.querySelector(`[data-key="${CSS.escape(key)}"]`)
    );
    if (el) el.focus();
  }
  /** Re-reads the list with the original arguments; claimed rows stay marked. */
  async function refresh() {
    try {
      const result = await T.callTool('show_ready_work', lifecycleState.input || {});
      const next = normalize(T.structured(result));
      if (result.isError || !next) return;
      if (!next.viewerId) next.viewerId = list.viewerId;
      // Keep rows claimed here visible so the user sees what happened.
      const kept = list.items.filter(
        (/** @type {any} */ i) =>
          claims.get(i.id) === 'claimed' &&
          !next.items.some((/** @type {any} */ n) => n.id === i.id),
      );
      next.items = [...kept, ...next.items];
      list = next;
      if (!open) rerender();
    } catch {
      // The current list stays.
    }
  }
  async function reload() {
    lifecycleState = { ...lifecycleState, phase: 'input' };
    rerender();
    let result;
    try {
      result = await T.callTool('show_ready_work', lifecycleState.input || {});
    } catch (error) {
      result = {
        isError: true,
        content: [{ type: 'text', text: String(/** @type {Error} */ (error).message) }],
      };
    }
    lifecycleState = { ...lifecycleState, phase: 'result', result };
    rerender();
  }

  T.start({
    name: 'trestl-ready-work',
    render(/** @type {any} */ state) {
      lifecycleState = { ...state };
      rerender();
    },
  });
})();
