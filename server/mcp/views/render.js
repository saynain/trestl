// @ts-check
/*
 * Shared rendering for the Trestl MCP views: a DOM builder, glyphs, tags, dates, a safe
 * markdown subset, menus, and the work item detail used by all three views.
 *
 * Everything written by people (titles, descriptions, comments, names, tags) enters the page
 * as text nodes or through the builder below. Nothing here parses HTML.
 */
(function () {
  'use strict';
  const T = /** @type {any} */ (window).TrestlApp;
  const SVG = 'http://www.w3.org/2000/svg';

  // ---- DOM builder ---------------------------------------------------------------------------

  /**
   * h('button', { class: 'button', on: { click }, attrs: { 'aria-label': 'x' } }, 'Text', node)
   * Attribute names are checked: event-handler attributes and style are never set from here.
   * @param {string} tag
   * @param {Record<string, any> | null} [props]
   * @param {...any} children
   * @returns {HTMLElement}
   */
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') el.className = String(value);
        else if (key === 'text') el.textContent = String(value);
        else if (key === 'on')
          for (const [event, handler] of Object.entries(value)) el.addEventListener(event, handler);
        else if (key === 'attrs') for (const [n, v] of Object.entries(value)) setAttr(el, n, v);
        else if (key === 'dataset')
          for (const [n, v] of Object.entries(value)) el.dataset[n] = String(v);
        else setAttr(el, key, value);
      }
    }
    append(el, children);
    return el;
  }
  /** @param {Element} el @param {string} name @param {any} value */
  function setAttr(el, name, value) {
    if (value === undefined || value === null || value === false) return;
    if (/^on/i.test(name) || name === 'style' || name === 'srcdoc') return;
    el.setAttribute(name, value === true ? '' : String(value));
  }
  /** @param {Node} parent @param {any[]} children */
  function append(parent, children) {
    for (const child of children) {
      if (child === undefined || child === null || child === false || child === '') continue;
      if (Array.isArray(child)) append(parent, child);
      else if (child instanceof Node) parent.appendChild(child);
      else parent.appendChild(document.createTextNode(String(child)));
    }
  }
  /**
   * @param {string} tag
   * @param {Record<string, string | number>} attrs
   * @param {...Element} children
   */
  function svg(tag, attrs, ...children) {
    const el = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
    for (const child of children) el.appendChild(child);
    return el;
  }
  /** @param {...Element} children */
  function glyphSvg(...children) {
    return svg(
      'svg',
      { width: 14, height: 14, viewBox: '0 0 14 14', 'aria-hidden': 'true', focusable: 'false' },
      ...children,
    );
  }

  // ---- Vocabulary ----------------------------------------------------------------------------

  const statuses = [
    { id: 'backlog', name: 'Backlog' },
    { id: 'todo', name: 'Todo' },
    { id: 'in_progress', name: 'In progress' },
    { id: 'in_review', name: 'In review' },
    { id: 'done', name: 'Done' },
    { id: 'canceled', name: 'Canceled' },
  ];
  const priorities = [
    { id: 'urgent', name: 'Urgent' },
    { id: 'high', name: 'High' },
    { id: 'medium', name: 'Medium' },
    { id: 'low', name: 'Low' },
    { id: 'none', name: 'No priority' },
  ];
  /** @type {Record<string, string>} */
  const types = { task: 'Task', bug: 'Bug', idea: 'Idea', followup: 'Follow-up' };
  /** @param {unknown} id */
  const statusName = (id) => statuses.find((s) => s.id === id)?.name ?? 'Unknown status';
  /** @param {unknown} id */
  const priorityName = (id) => priorities.find((p) => p.id === id)?.name ?? 'No priority';
  /** @param {unknown} id */
  const typeName = (id) => (typeof id === 'string' && types[id]) || 'Task';

  // ---- Glyphs (shapes copied from StatusIcon and PriorityIcon in src/components/ui.tsx) -----

  /** @param {unknown} status */
  function statusGlyph(status) {
    const id = statuses.some((s) => s.id === status) ? String(status) : 'todo';
    const ring = () =>
      svg('circle', {
        cx: 7,
        cy: 7,
        r: 6.25,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.5,
      });
    /** @type {Element[]} */
    let shapes;
    if (id === 'backlog') {
      const dashed = ring();
      dashed.setAttribute('stroke-dasharray', '2.9 2');
      shapes = [dashed];
    } else if (id === 'todo') shapes = [ring()];
    else if (id === 'in_progress')
      shapes = [ring(), svg('path', { d: 'M7 7V3.5a3.5 3.5 0 0 1 0 7Z', fill: 'currentColor' })];
    else if (id === 'in_review')
      shapes = [ring(), svg('path', { d: 'M7 7V3.5A3.5 3.5 0 1 1 3.5 7Z', fill: 'currentColor' })];
    else if (id === 'done')
      shapes = [
        svg('circle', { cx: 7, cy: 7, r: 7, fill: 'currentColor' }),
        svg('path', {
          class: 'glyph-mark',
          d: 'M4.2 7.2 6.1 9l3.7-3.9',
          fill: 'none',
          'stroke-width': 1.5,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      ];
    else
      shapes = [
        svg('circle', { cx: 7, cy: 7, r: 7, fill: 'currentColor' }),
        svg('path', {
          class: 'glyph-mark',
          d: 'm4.9 4.9 4.2 4.2m0-4.2L4.9 9.1',
          fill: 'none',
          'stroke-width': 1.5,
          'stroke-linecap': 'round',
        }),
      ];
    const el = h('span', { class: `status-icon ${id}`, title: statusName(id) });
    el.appendChild(glyphSvg(...shapes));
    return el;
  }
  /** @param {unknown} priority */
  function priorityGlyph(priority) {
    const id = priorities.some((p) => p.id === priority) ? String(priority) : 'none';
    const level = id === 'high' ? 3 : id === 'medium' ? 2 : id === 'low' ? 1 : 0;
    /** @type {Element[]} */
    let shapes;
    if (id === 'urgent')
      shapes = [
        svg('rect', { x: 1, y: 1, width: 12, height: 12, rx: 3, fill: 'currentColor' }),
        svg('rect', { class: 'glyph-mark', x: 6.25, y: 3.5, width: 1.5, height: 4.5, rx: 0.75 }),
        svg('rect', { class: 'glyph-mark', x: 6.25, y: 9, width: 1.5, height: 1.5, rx: 0.75 }),
      ];
    else if (id === 'none')
      shapes = [
        svg('rect', { x: 2.5, y: 6.25, width: 9, height: 1.5, rx: 0.75, fill: 'currentColor' }),
      ];
    else
      shapes = [
        [1.5, 8, 5, 1],
        [5.75, 5, 8, 2],
        [10, 2, 11, 3],
      ].map(([x, y, height, n]) =>
        svg('rect', {
          class: `bar${level >= n ? ' on' : ''}`,
          x,
          y,
          width: 2.5,
          height,
          rx: 0.75,
        }),
      );
    const el = h('span', { class: `priority-icon priority-${id}`, title: priorityName(id) });
    el.appendChild(glyphSvg(...shapes));
    return el;
  }
  /** A 14px line icon on a 24px grid (Lucide shapes). @param {string} name */
  function icon(name) {
    /** @type {Record<string, string[]>} */
    const paths = {
      external: [
        'M15 3h6v6',
        'M10 14 21 3',
        'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6',
      ],
      back: ['m15 18-6-6 6-6'],
      chevron: ['m6 9 6 6 6-6'],
      check: ['M20 6 9 17l-5-5'],
      alert: ['M12 8v4', 'M12 16h.01', 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z'],
    };
    return svg(
      'svg',
      {
        class: 'icon',
        width: 14,
        height: 14,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 2,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      },
      ...(paths[name] || []).map((d) => svg('path', { d })),
    );
  }

  // ---- Tags, people, dates ------------------------------------------------------------------

  /** The same hash as tagColorIndex in src/lib/model.ts, so a tag keeps its colour. */
  /** @param {string} name */
  function tagColorIndex(name) {
    let hash = 0x811c9dc5;
    for (const char of name.trim().toLowerCase()) {
      hash ^= /** @type {number} */ (char.codePointAt(0));
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    return ((hash >>> 0) % 8) + 1;
  }
  /** @param {unknown} name */
  function tag(name) {
    const text = String(name);
    return h(
      'span',
      { class: `tag tag-c${tagColorIndex(text)}` },
      h('span', { class: 'tag-name', text }),
    );
  }
  /** At most `max` tags, then a "+N" pill naming the rest in its tooltip. */
  /** @param {unknown} labels @param {number} [max] */
  function tagList(labels, max = 2) {
    const list = Array.isArray(labels) ? labels.filter((l) => typeof l === 'string' && l) : [];
    if (!list.length) return null;
    const rest = list.slice(max);
    return h(
      'span',
      { class: 'tag-list' },
      list.slice(0, max).map(tag),
      rest.length
        ? h('span', { class: 'tag tag-more', title: rest.join(', '), text: `+${rest.length}` })
        : null,
    );
  }

  /**
   * People arrive as { id: name }, { id: { name, color } } or [{ id, name }].
   * @param {any} people
   * @param {unknown} id
   * @returns {{ name: string, color: string } | null}
   */
  function person(people, id) {
    if (typeof id !== 'string' || !id || !people || typeof people !== 'object') return null;
    let entry = Array.isArray(people)
      ? people.find((p) => p && p.id === id)
      : Object.prototype.hasOwnProperty.call(people, id)
        ? people[id]
        : null;
    if (typeof entry === 'string') return { name: entry, color: '' };
    if (entry && typeof entry === 'object' && typeof entry.name === 'string')
      return { name: entry.name, color: typeof entry.color === 'string' ? entry.color : '' };
    return null;
  }
  /** @param {string} name */
  function initials(name) {
    return (
      name
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => Array.from(part)[0])
        .slice(0, 2)
        .join('')
        .toUpperCase() || '?'
    );
  }
  const COLOR = /^#[0-9a-f]{6}$/i;
  /** @param {{ name: string, color: string } | null} who */
  function avatar(who) {
    const name = who ? who.name : '';
    const tint = who && COLOR.test(who.color) ? who.color : '';
    const el = h('span', {
      class: `avatar${tint ? '' : ' plain'}`,
      title: name || 'Unassigned',
      'aria-hidden': 'true',
      text: name ? initials(name) : '',
    });
    // Colours are checked as #rrggbb before reaching CSS.
    if (tint) {
      el.style.setProperty('--avatar', tint);
    }
    return el;
  }

  /** "21 Dec", with the year when it is not this year. @param {unknown} value */
  function shortDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
    const date = new Date(`${value.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    const sameYear = date.getFullYear() === new Date().getFullYear();
    return date.toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      ...(sameYear ? {} : { year: 'numeric' }),
    });
  }
  /** "3 h ago", "21 Dec" for older. @param {unknown} value */
  function when(value) {
    if (typeof value !== 'string') return '';
    const time = Date.parse(value);
    if (Number.isNaN(time)) return '';
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
    if (minutes < 7 * 24 * 60) return `${Math.round(minutes / 1440)} d ago`;
    return shortDate(value);
  }
  /** Due-date class: overdue, today or nothing. @param {unknown} value @param {unknown} status */
  function dueState(value, status) {
    if (typeof value !== 'string' || status === 'done' || status === 'canceled') return '';
    const today = new Date();
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const day = value.slice(0, 10);
    return day < iso ? 'overdue' : day === iso ? 'today' : '';
  }

  // ---- Markdown subset ----------------------------------------------------------------------

  /**
   * Paragraphs, headings (as strong lines), lists, task lists, quotes, fenced code, inline
   * code, bold, italic, strikethrough, links and bare addresses. Only http(s) links become
   * links, and they open through the host. Mentions ("#/mention/…") render as their label.
   * @param {unknown} source
   * @returns {HTMLElement}
   */
  function markdown(source) {
    const box = h('div', { class: 'prose' });
    const text = typeof source === 'string' ? source.slice(0, 20000) : '';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = /^\s*(```|~~~)/.exec(line);
      if (fence) {
        const code = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence[1])) code.push(lines[i++]);
        i++;
        box.appendChild(h('pre', null, h('code', { text: code.join('\n') })));
        continue;
      }
      const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
      if (heading) {
        box.appendChild(
          h('p', { class: 'prose-heading' }, inline(heading[1].replace(/\s#+\s*$/, ''))),
        );
        i++;
        continue;
      }
      if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
        box.appendChild(h('hr'));
        i++;
        continue;
      }
      if (/^\s{0,3}>/.test(line)) {
        const quoted = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i]))
          quoted.push(lines[i++].replace(/^\s{0,3}>\s?/, ''));
        box.appendChild(h('blockquote', null, h('p', null, inline(quoted.join(' ')))));
        continue;
      }
      const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
      if (LIST.test(line)) {
        const ordered = /^\s*\d/.test(line);
        const list = h(ordered ? 'ol' : 'ul');
        while (i < lines.length && LIST.test(lines[i])) {
          const match = /** @type {RegExpExecArray} */ (LIST.exec(lines[i]));
          let body = match[3];
          const nested = match[1].length >= 2;
          const task = /^\[([ xX])\]\s+(.*)$/.exec(body);
          const li = h('li', { class: nested ? 'nested' : undefined });
          if (task) {
            li.classList.add('task');
            const done = task[1] !== ' ';
            li.appendChild(
              h('span', {
                class: `task-box${done ? ' done' : ''}`,
                role: 'img',
                'aria-label': done ? 'Done' : 'Not done',
              }),
            );
            body = task[2];
          }
          li.appendChild(h('span', null, inline(body)));
          list.appendChild(li);
          i++;
          // Continuation lines of the same item.
          while (
            i < lines.length &&
            lines[i].trim() &&
            /^\s{2,}\S/.test(lines[i]) &&
            !LIST.test(lines[i])
          ) {
            li.lastChild && li.lastChild.appendChild(document.createTextNode(' '));
            li.lastChild && append(li.lastChild, [inline(lines[i++].trim())]);
          }
        }
        box.appendChild(list);
        continue;
      }
      const para = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^\s*(```|~~~)/.test(lines[i]) &&
        !/^\s{0,3}(#{1,6}\s|>)/.test(lines[i]) &&
        !LIST.test(lines[i])
      )
        para.push(lines[i++].trim());
      box.appendChild(h('p', null, inline(para.join(' '))));
    }
    return box;
  }

  /**
   * @param {string} text
   * @returns {DocumentFragment}
   */
  function inline(text) {
    const out = document.createDocumentFragment();
    // Order matters: code first so nothing inside it is interpreted.
    const TOKEN =
      /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!?\[((?:\\.|[^\]\\]){0,500})\]\(\s*<?([^()\s<>]*(?:\([^()\s]*\)[^()\s<>]*)*)>?(?:\s+"[^"]*")?\s*\)|\*\*([^*]+?)\*\*|__([^_]+?)__|~~([^~]+?)~~|(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?!\w)|\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"\]]/g;
    let last = 0;
    let match;
    while ((match = TOKEN.exec(text))) {
      if (match.index > last)
        out.appendChild(document.createTextNode(unescape(text.slice(last, match.index))));
      last = TOKEN.lastIndex;
      const [whole, , code, label, href, bold1, bold2, strike, em1, em2] = match;
      if (code !== undefined) out.appendChild(h('code', { text: code.trim() || code }));
      else if (label !== undefined) {
        const isImage = whole.startsWith('!');
        if (isImage)
          out.appendChild(h('span', { class: 'image-alt', text: unescape(label) || 'image' }));
        else if (/^#\/mention\//.test(href || ''))
          out.appendChild(h('span', { class: 'mention', text: unescape(label) }));
        else out.appendChild(link(href || '', inline(label)));
      } else if (bold1 !== undefined || bold2 !== undefined)
        out.appendChild(h('strong', null, inline(/** @type {string} */ (bold1 ?? bold2))));
      else if (strike !== undefined) out.appendChild(h('s', null, inline(strike)));
      else if (em1 !== undefined || em2 !== undefined)
        out.appendChild(h('em', null, inline(/** @type {string} */ (em1 ?? em2))));
      else out.appendChild(link(whole, document.createTextNode(whole)));
    }
    if (last < text.length) out.appendChild(document.createTextNode(unescape(text.slice(last))));
    return out;
  }
  /** @param {string} text */
  function unescape(text) {
    return text.replace(/\\([\\`*_{}[\]()#+\-.!~>|])/g, '$1');
  }
  /**
   * A link that opens through the host, or plain text when the address is not http(s).
   * @param {string} href
   * @param {Node} content
   */
  function link(href, content) {
    const url = T.safeUrl(href);
    if (!url) return h('span', { class: 'link-text' }, content);
    return externalLink(url, {}, content);
  }
  /**
   * A real link to a web address (target _blank). A host that opens links for views gets the
   * click through `ui/open-link`; otherwise the browser follows the link itself. A sandboxed
   * frame may block both, so when the host refuses, or when the browser had to try in a host
   * frame, the address is shown beside the link to copy.
   * @param {string} href
   * @param {Record<string, any>} props
   * @param {...any} children
   */
  function externalLink(href, props, ...children) {
    const url = T.safeUrl(href);
    if (!url) return h('span', { class: 'link-text' }, ...children);
    return h(
      'a',
      {
        title: url,
        ...props,
        href: url,
        target: '_blank',
        rel: 'noopener noreferrer',
        on: {
          click: (/** @type {MouseEvent} */ event) => {
            const anchor = /** @type {HTMLElement} */ (event.currentTarget);
            if (!T.canOpenLinks()) {
              if (window.parent !== window) showAddress(anchor, url);
              return;
            }
            event.preventDefault();
            T.openLink(url).catch(() => showAddress(anchor, url));
          },
        },
      },
      ...children,
    );
  }
  /**
   * Shows an address beside the link that could not open it, selected for copying.
   * @param {HTMLElement} anchor
   * @param {string} url
   */
  function showAddress(anchor, url) {
    const next = anchor.nextElementSibling;
    if (next && next.classList.contains('link-address')) return;
    const field = /** @type {HTMLInputElement} */ (
      h('input', {
        class: 'link-address-field',
        type: 'text',
        readonly: true,
        value: url,
        'aria-label': 'Address to copy',
        on: {
          focus: (/** @type {FocusEvent} */ e) =>
            /** @type {HTMLInputElement} */ (e.target).select(),
        },
      })
    );
    anchor.after(
      h(
        'span',
        { class: 'link-address', role: 'status' },
        'If it did not open, copy the address: ',
        field,
      ),
    );
    field.focus();
  }

  // ---- Menus ---------------------------------------------------------------------------------

  /** @type {null | (() => void)} */
  let closeOpenMenu = null;
  /**
   * A small popover menu anchored to `trigger`. Arrow keys move, Enter or Space picks,
   * Escape or Tab closes and returns focus to the trigger.
   * @param {HTMLElement} trigger
   * @param {{ id: string, label: string, glyph?: Node, current?: boolean }[]} options
   * @param {(id: string) => void} onPick
   */
  function openMenu(trigger, options, onPick) {
    if (closeOpenMenu) closeOpenMenu();
    const menu = h('div', {
      class: 'menu',
      role: 'menu',
      'aria-label': trigger.getAttribute('aria-label') || undefined,
    });
    const items = options.map((option) =>
      h(
        'button',
        {
          type: 'button',
          class: 'menu-item',
          role: 'menuitemradio',
          'aria-checked': option.current ? 'true' : 'false',
          tabindex: '-1',
          on: {
            click: () => {
              close();
              // Focus goes back to the trigger first, so the re-render after the change keeps it.
              trigger.focus();
              if (!option.current) onPick(option.id);
            },
          },
        },
        option.glyph || null,
        h('span', { class: 'menu-label', text: option.label }),
        option.current ? h('span', { class: 'menu-check' }, icon('check')) : null,
      ),
    );
    append(menu, items);
    document.body.appendChild(menu);
    const rect = trigger.getBoundingClientRect();
    const top = rect.bottom + window.scrollY + 4;
    const left = Math.max(
      8,
      Math.min(rect.left + window.scrollX, document.documentElement.clientWidth - 208),
    );
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
    trigger.setAttribute('aria-expanded', 'true');
    const focusAt = (/** @type {number} */ index) =>
      items[(index + items.length) % items.length].focus();
    const currentIndex = Math.max(
      0,
      options.findIndex((o) => o.current),
    );
    focusAt(currentIndex);
    const onKey = (/** @type {KeyboardEvent} */ event) => {
      const index = items.indexOf(/** @type {any} */ (document.activeElement));
      if (event.key === 'ArrowDown') focusAt(index + 1);
      else if (event.key === 'ArrowUp') focusAt(index - 1);
      else if (event.key === 'Home') focusAt(0);
      else if (event.key === 'End') focusAt(items.length - 1);
      else if (event.key === 'Escape' || event.key === 'Tab') {
        close();
        trigger.focus();
      } else return;
      event.preventDefault();
    };
    const onPointer = (/** @type {PointerEvent} */ event) => {
      if (!menu.contains(/** @type {Node} */ (event.target)) && event.target !== trigger) close();
    };
    menu.addEventListener('keydown', onKey);
    setTimeout(() => document.addEventListener('pointerdown', onPointer), 0);
    function close() {
      menu.remove();
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onPointer);
      closeOpenMenu = null;
    }
    closeOpenMenu = close;
  }

  // ---- Mounting with focus kept across re-renders --------------------------------------------

  /**
   * Re-renders a whole view into `root`, keeping keyboard focus on the element with the same
   * data-key, so writes and refreshes do not throw the user's place away.
   * @param {HTMLElement} root
   * @param {() => Node} build
   */
  function mount(root, build) {
    // A control that is disabled while it saves loses focus without a focusout; remember it.
    /** @type {string | undefined} */
    let lastKey;
    root.addEventListener('focusin', (event) => {
      lastKey = /** @type {HTMLElement} */ (event.target).dataset.key;
    });
    root.addEventListener('focusout', (event) => {
      if (!event.relatedTarget) lastKey = undefined;
    });
    return function rerender() {
      const active = /** @type {HTMLElement | null} */ (document.activeElement);
      const key =
        active && root.contains(active)
          ? active.dataset.key
          : !active || active === document.body
            ? lastKey
            : undefined;
      const selection =
        active instanceof HTMLInputElement ? [active.selectionStart, active.selectionEnd] : null;
      if (closeOpenMenu) closeOpenMenu();
      let node;
      try {
        node = build();
      } catch (error) {
        console.error('[trestl] render failed', error);
        node = notice('error', 'This view could not show the result.');
      }
      root.replaceChildren(node);
      if (key) {
        const next = /** @type {HTMLElement | null} */ (
          root.querySelector(`[data-key="${CSS.escape(key)}"]`)
        );
        if (next) {
          next.focus({ preventScroll: true });
          if (selection && next instanceof HTMLInputElement)
            next.setSelectionRange(selection[0], selection[1]);
        }
      }
    };
  }

  // ---- States -------------------------------------------------------------------------------

  /** @param {'loading' | 'empty' | 'error' | 'info'} kind @param {string} text @param {...any} extra */
  function notice(kind, text, ...extra) {
    return h(
      'div',
      { class: `state state-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      kind === 'loading' ? h('span', { class: 'spinner', 'aria-hidden': 'true' }) : null,
      kind === 'error' ? icon('alert') : null,
      h('span', { class: 'state-text', text }),
      ...extra,
    );
  }
  /** A loading line that names what is being loaded, from the tool arguments. */
  /** @param {string} what @param {any} input */
  function loading(what, input) {
    const args = input && typeof input === 'object' ? input : {};
    const name = ['item', 'project'].map((k) => args[k]).find((v) => typeof v === 'string' && v);
    return notice(
      'loading',
      name ? `Loading ${what} ${String(name).slice(0, 80)}…` : `Loading ${what}…`,
    );
  }
  /**
   * The lifecycle states every view shares. Returns null in the result phase.
   * @param {any} state
   * @param {string} what
   * @param {() => void} retry
   */
  function lifecycle(state, what, retry) {
    if (state.phase === 'failed') return notice('error', state.error);
    if (state.phase === 'cancelled')
      return notice('info', state.reason ? `Cancelled: ${state.reason}` : 'Cancelled.');
    if (state.phase !== 'result') return loading(what, state.input);
    const result = state.result;
    if (result && result.isError)
      return notice(
        'error',
        T.resultText(result) || `Trestl could not load the ${what}.`,
        // Retrying cannot help when the thing does not exist.
        T.canCallTools() && !/\b404\b|not found/i.test(T.resultText(result))
          ? h('button', {
              type: 'button',
              class: 'button sm',
              text: 'Try again',
              on: { click: retry },
            })
          : null,
      );
    return null;
  }
  /** @param {any} result */
  function structured(result) {
    const data = result && result.structuredContent;
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  }

  // ---- Work item detail ---------------------------------------------------------------------

  /**
   * Accepts show_work_item's shape and, defensively, get_work_item's ({ item, activity }).
   * @param {any} data
   */
  function normalizeItem(data) {
    if (!data || typeof data !== 'object' || !data.item || typeof data.item !== 'object')
      return null;
    const comments = Array.isArray(data.comments)
      ? data.comments
      : Array.isArray(data.activity)
        ? data.activity.filter((/** @type {any} */ a) => a && a.kind === 'comment')
        : [];
    return {
      item: data.item,
      project: data.project && typeof data.project === 'object' ? data.project : null,
      comments: comments.filter((/** @type {any} */ c) => c && typeof c === 'object').slice(-5),
      commentCount:
        typeof data.commentCount === 'number'
          ? data.commentCount
          : typeof data.totalComments === 'number'
            ? data.totalComments
            : comments.length,
      people: data.people || {},
      webUrl: T.safeUrl(data.webUrl) || T.safeUrl(data.item.webUrl),
      canWrite: data.canWrite === true,
      viewerId:
        typeof data.viewerId === 'string'
          ? data.viewerId
          : typeof data.viewer?.id === 'string'
            ? data.viewer.id
            : null,
    };
  }
  /** @param {any} item */
  const itemRef = (item) => String(item.identifier || item.id || '');

  /**
   * The work item detail with its own write state. `rerender` repaints the surrounding view.
   * @param {any} data normalized
   * @param {{ rerender: () => void, back?: { label: string, onBack: () => void }, onChange?: (data: any) => void }} options
   */
  function createItemDetail(data, options) {
    const ctl = {
      data,
      busy: '',
      error: '',
      notice: '',
      draft: '',
      render,
    };
    /** Runs a write, then re-reads and repaints. */
    /**
     * @param {string} busy
     * @param {string} tool
     * @param {Record<string, unknown>} args
     * @param {string} summary for the model
     */
    async function write(busy, tool, args, summary) {
      ctl.busy = busy;
      ctl.error = '';
      ctl.notice = '';
      options.rerender();
      let result;
      try {
        result = await T.callTool(tool, args);
      } catch (error) {
        ctl.busy = '';
        ctl.error = describe(error);
        options.rerender();
        return false;
      }
      if (result.isError) {
        const conflict = T.isConflict(result);
        await reload();
        ctl.busy = '';
        if (conflict) ctl.notice = 'This item changed in the meantime. Showing the latest version.';
        else ctl.error = T.resultText(result) || 'Trestl refused the change.';
        options.rerender();
        return false;
      }
      // A claim names its claimer: that is the viewer.
      const changed = structured(result);
      if (
        tool === 'claim_work_item' &&
        changed &&
        changed.item &&
        typeof changed.item.assigneeId === 'string' &&
        !ctl.data.viewerId
      )
        ctl.data.viewerId = changed.item.assigneeId;
      await reload();
      ctl.busy = '';
      options.rerender();
      T.updateModelContext(summary);
      return true;
    }
    async function reload() {
      try {
        const result = await T.callTool('show_work_item', { item: itemRef(ctl.data.item) });
        const next = normalizeItem(structured(result));
        if (!result.isError && next) {
          if (!next.viewerId) next.viewerId = ctl.data.viewerId;
          ctl.data = next;
          if (options.onChange) options.onChange(next);
        }
      } catch {
        // Keep showing what we had; the write itself succeeded or failed on its own terms.
      }
    }
    /** @param {any} error */
    function describe(error) {
      if (error && error.kind === 'timeout')
        return 'No answer from Trestl. Check the item before trying again.';
      return `Could not reach Trestl: ${error && error.message ? error.message : 'unknown error'}`;
    }

    function render() {
      const { item, project, comments, people, webUrl, viewerId } = ctl.data;
      const canWrite = ctl.data.canWrite && T.canCallTools();
      const key = itemRef(item);
      const assignee = person(people, item.assigneeId);
      const mine = !!viewerId && item.assigneeId === viewerId;
      // Todo work assigned to the viewer is still theirs to claim (the API allows it).
      const claimable =
        canWrite && item.status === 'todo' && (!item.assigneeId || mine) && item.ready !== false;
      const held = mine && item.status === 'in_progress';
      const releasable = canWrite && held;
      const busy = !!ctl.busy;

      const statusControl = canWrite
        ? h(
            'button',
            {
              type: 'button',
              class: 'chip',
              'aria-haspopup': 'menu',
              'aria-expanded': 'false',
              'aria-label': `Status: ${statusName(item.status)}. Change status`,
              'aria-disabled': busy ? 'true' : undefined,
              dataset: { key: 'status' },
              on: {
                click: (/** @type {MouseEvent} */ event) =>
                  !ctl.busy &&
                  openMenu(
                    /** @type {HTMLElement} */ (event.currentTarget),
                    statuses.map((s) => ({
                      id: s.id,
                      label: s.name,
                      glyph: statusGlyph(s.id),
                      current: s.id === item.status,
                    })),
                    (status) =>
                      write(
                        'status',
                        'update_work_item',
                        { item: key, expectedRevision: revisionOf(item), status },
                        `The user changed the status of ${key} to ${statusName(status)} in the Trestl view.`,
                      ),
                  ),
              },
            },
            statusGlyph(item.status),
            h('span', { text: ctl.busy === 'status' ? 'Saving…' : statusName(item.status) }),
            h('span', { class: 'chip-caret' }, icon('chevron')),
          )
        : h(
            'span',
            { class: 'chip static' },
            statusGlyph(item.status),
            h('span', { text: statusName(item.status) }),
          );

      const priorityControl = canWrite
        ? h(
            'button',
            {
              type: 'button',
              class: 'chip',
              'aria-haspopup': 'menu',
              'aria-expanded': 'false',
              'aria-label': `Priority: ${priorityName(item.priority)}. Change priority`,
              'aria-disabled': busy ? 'true' : undefined,
              dataset: { key: 'priority' },
              on: {
                click: (/** @type {MouseEvent} */ event) =>
                  !ctl.busy &&
                  openMenu(
                    /** @type {HTMLElement} */ (event.currentTarget),
                    priorities.map((p) => ({
                      id: p.id,
                      label: p.name,
                      glyph: priorityGlyph(p.id),
                      current: p.id === (item.priority || 'none'),
                    })),
                    (priority) =>
                      write(
                        'priority',
                        'update_work_item',
                        { item: key, expectedRevision: revisionOf(item), priority },
                        `The user changed the priority of ${key} to ${priorityName(priority)} in the Trestl view.`,
                      ),
                  ),
              },
            },
            priorityGlyph(item.priority),
            h('span', { text: ctl.busy === 'priority' ? 'Saving…' : priorityName(item.priority) }),
            h('span', { class: 'chip-caret' }, icon('chevron')),
          )
        : h(
            'span',
            { class: 'chip static' },
            priorityGlyph(item.priority),
            h('span', { text: priorityName(item.priority) }),
          );

      const due = shortDate(item.dueDate);
      const start = shortDate(item.startDate);
      const meta = h(
        'div',
        { class: 'props' },
        statusControl,
        priorityControl,
        h(
          'span',
          { class: `chip static${assignee ? '' : ' unset'}` },
          avatar(assignee),
          h('span', {
            text: assignee
              ? mine
                ? `${assignee.name} (you)`
                : assignee.name
              : item.assigneeId
                ? 'Someone'
                : 'Unassigned',
          }),
        ),
        start
          ? h(
              'span',
              { class: 'chip static date', title: 'Start date' },
              h('span', { class: 'chip-label', text: 'Start' }),
              h('span', { text: start }),
            )
          : null,
        due
          ? h(
              'span',
              {
                class: `chip static date ${dueState(item.dueDate, item.status)}`,
                title: 'Due date',
              },
              h('span', { class: 'chip-label', text: 'Due' }),
              h('span', { text: due }),
            )
          : null,
      );

      const actions = [];
      if (held)
        actions.push(
          h(
            'span',
            { class: 'claimed', dataset: { key: 'claimed' } },
            icon('check'),
            'Claimed by you',
          ),
        );
      if (claimable)
        actions.push(
          h('button', {
            type: 'button',
            class: 'button primary sm',
            'aria-disabled': busy ? 'true' : undefined,
            dataset: { key: 'claim' },
            text: ctl.busy === 'claim' ? 'Claiming…' : 'Claim',
            title: 'Assign yourself and start',
            on: {
              click: () =>
                !ctl.busy &&
                write(
                  'claim',
                  'claim_work_item',
                  { item: key, idempotencyKey: T.newKey() },
                  `The user claimed ${key} in the Trestl view: it is now in progress and assigned to them.`,
                ),
            },
          }),
        );
      if (releasable)
        actions.push(
          h('button', {
            type: 'button',
            class: 'button sm',
            'aria-disabled': busy ? 'true' : undefined,
            dataset: { key: 'release' },
            text: ctl.busy === 'release' ? 'Releasing…' : 'Release',
            title: 'Return it to the queue',
            on: {
              click: () =>
                !ctl.busy &&
                write(
                  'release',
                  'release_work_item',
                  { item: key, idempotencyKey: T.newKey() },
                  `The user released ${key} in the Trestl view: it is back in the queue, unassigned.`,
                ),
            },
          }),
        );
      if (webUrl)
        actions.push(
          externalLink(
            webUrl,
            { class: 'button ghost sm', dataset: { key: 'open' } },
            'Open in Trestl',
            icon('external'),
          ),
        );

      const description = typeof item.description === 'string' && item.description.trim();
      const total = Math.max(ctl.data.commentCount || 0, comments.length);
      const commentSection = h(
        'section',
        { class: 'comments', 'aria-label': 'Comments' },
        total
          ? h(
              'div',
              { class: 'section-title' },
              h('span', { text: 'Comments' }),
              h('span', { class: 'count', text: String(total) }),
              total > comments.length
                ? h('span', { class: 'muted', text: `Latest ${comments.length}` })
                : null,
            )
          : null,
        comments.map((/** @type {any} */ c) => {
          const author =
            person(people, c.userId ?? c.authorId) ||
            (typeof c.author === 'string' && c.author ? { name: c.author, color: '' } : null) ||
            (typeof c.authorName === 'string' ? { name: c.authorName, color: '' } : null) ||
            (c.importedFrom && typeof c.importedFrom.authorName === 'string'
              ? { name: c.importedFrom.authorName, color: '' }
              : null) ||
            (c.source && typeof c.source.author === 'string'
              ? { name: c.source.author, color: '' }
              : null);
          return h(
            'article',
            { class: 'comment' },
            h(
              'div',
              { class: 'comment-head' },
              avatar(author),
              h('span', { class: 'comment-author', text: author ? author.name : 'Someone' }),
              // The app or token the comment came through: "via Claude Code".
              c.via && typeof c.via.name === 'string'
                ? h('span', {
                    class: 'comment-via',
                    text: `via ${c.via.name}`,
                    title:
                      typeof c.via.connectionId === 'string'
                        ? `${c.via.name}, connection ${c.via.connectionId}`
                        : undefined,
                  })
                : null,
              h('time', {
                class: 'muted',
                datetime: typeof c.createdAt === 'string' ? c.createdAt : undefined,
                title: typeof c.createdAt === 'string' ? c.createdAt : undefined,
                text: when(c.createdAt),
              }),
            ),
            markdown(c.body),
          );
        }),
        canWrite
          ? h(
              // Not a <form>: sandboxed frames without allow-forms block submission entirely.
              'div',
              { class: 'comment-form', role: 'group', 'aria-label': 'Add a comment' },
              h('input', {
                class: 'input',
                type: 'text',
                name: 'comment',
                placeholder: 'Add a comment…',
                'aria-label': `Comment on ${key}`,
                autocomplete: 'off',
                maxlength: 50000,
                value: ctl.draft,
                readonly: ctl.busy === 'comment',
                dataset: { key: 'comment' },
                on: {
                  input: (/** @type {Event} */ event) =>
                    (ctl.draft = /** @type {HTMLInputElement} */ (event.target).value),
                  keydown: (/** @type {KeyboardEvent} */ event) => {
                    if (event.key === 'Enter' && !event.isComposing) {
                      event.preventDefault();
                      submitComment();
                    }
                  },
                },
              }),
              h('button', {
                type: 'button',
                class: 'button sm',
                'aria-disabled': busy ? 'true' : undefined,
                dataset: { key: 'comment-send' },
                text: ctl.busy === 'comment' ? 'Posting…' : 'Comment',
                on: { click: submitComment },
              }),
            )
          : null,
      );

      function submitComment() {
        const body = ctl.draft.trim();
        if (!body || ctl.busy) return;
        const excerpt = body.length > 160 ? `${body.slice(0, 160)}…` : body;
        write(
          'comment',
          'add_comment',
          { item: key, body, idempotencyKey: T.newKey() },
          `The user commented on ${key} in the Trestl view: "${excerpt}"`,
        ).then((ok) => {
          if (ok) ctl.draft = '';
          options.rerender();
          const input = /** @type {HTMLElement | null} */ (
            document.querySelector('[data-key="comment"]')
          );
          if (input) input.focus();
        });
      }
      const projectName = project && (project.name || project.key);
      return h(
        'article',
        { class: 'item', 'aria-busy': busy ? 'true' : 'false' },
        options.back
          ? h(
              'button',
              {
                type: 'button',
                class: 'back',
                dataset: { key: 'back' },
                on: { click: options.back.onBack },
              },
              icon('back'),
              options.back.label,
            )
          : null,
        h(
          'header',
          { class: 'item-head' },
          h(
            'div',
            { class: 'item-kicker' },
            key ? h('span', { class: 'key', text: key }) : null,
            h('span', { class: 'kicker-sep', 'aria-hidden': 'true' }),
            h('span', { text: typeName(item.type) }),
            projectName ? h('span', { class: 'kicker-project', text: String(projectName) }) : null,
          ),
          h('h1', {
            class: 'item-title',
            text: typeof item.title === 'string' && item.title ? item.title : 'Untitled',
          }),
        ),
        meta,
        tagList(item.labels, 8),
        ctl.notice ? notice('info', ctl.notice) : null,
        ctl.error ? notice('error', ctl.error) : null,
        description
          ? markdown(item.description)
          : h('p', { class: 'placeholder', text: 'No description.' }),
        actions.length ? h('div', { class: 'actions' }, actions) : null,
        commentSection,
      );
    }
    return ctl;
  }
  /** "Open in Trestl" for list headers; the label hides on narrow frames, the icon stays. */
  /** @param {string} webUrl */
  function openButton(webUrl) {
    return externalLink(
      webUrl,
      {
        class: 'button ghost sm open-web',
        dataset: { key: 'open-web' },
        'aria-label': 'Open in Trestl',
      },
      h('span', { class: 'wide-label', text: 'Open in Trestl' }),
      icon('external'),
    );
  }
  /** @param {any} item */
  function revisionOf(item) {
    return typeof item.revision === 'number' ? item.revision : 0;
  }

  Object.assign(T, {
    h,
    statuses,
    priorities,
    statusName,
    priorityName,
    typeName,
    statusGlyph,
    priorityGlyph,
    icon,
    tag,
    tagList,
    person,
    avatar,
    shortDate,
    when,
    dueState,
    markdown,
    openMenu,
    mount,
    notice,
    lifecycle,
    structured,
    normalizeItem,
    createItemDetail,
    itemRef,
    revisionOf,
    openButton,
    externalLink,
  });
})();
