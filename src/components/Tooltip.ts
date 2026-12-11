/*
 * One tooltip for the whole app: a single delegated controller (listeners on `document`) and one
 * tooltip element in the top layer. It serves every element with a `title` or `data-tip`, and
 * icon buttons that only have an `aria-label`.
 *
 * - The first tooltip appears after a delay (500ms for icon-only controls, longer for controls
 *   that already show a text label; `data-tip-delay` overrides it). While a tooltip is visible,
 *   or within 400ms of one hiding, the next appears at once and without animation.
 * - It hides immediately on leave, pointer down, scroll and key press, and shows on keyboard
 *   focus (focus-visible) after the same delay. Touch input never shows tooltips.
 * - The first time it handles an element it moves `title` to `data-tip`, so the native tooltip
 *   does not double up, and keeps the text available to assistive technology: as the
 *   `aria-label` of a control without a name, or as its `aria-description` otherwise.
 * - A trailing shortcut, "Inbox (G then I)" or "Search ⌘ K", renders as key chips.
 */
import { setOrigin } from './motion';
import './tooltip.css';

const showDelay = 500;
const labelledDelay = 900;
const warmWindow = 400;
const gap = 6;
const margin = 8;
const selector =
  '[title], [data-tip], .icon-button[aria-label], .project-access-trigger[aria-label]';
const namedKeys = new Set([
  'then',
  'ctrl',
  'shift',
  'alt',
  'cmd',
  'option',
  'esc',
  'enter',
  'tab',
  'space',
  'delete',
  'backspace',
  'home',
  'end',
  'pageup',
  'pagedown',
]);

/** Splits "Label (keys)" or "Label ⌘ K" into the label and its key chips. */
export function splitShortcut(text: string): { label: string; keys: string[] } {
  const isKey = (token: string) =>
    [...token].length === 1 || /^F\d{1,2}$/.test(token) || namedKeys.has(token.toLowerCase());
  const tokens = (keys: string) => keys.split(/\s+/).filter((token) => token && token !== '+');
  const bracketed = /^(.*\S)\s*\(([^()]+)\)$/.exec(text.trim());
  if (bracketed) {
    const keys = tokens(bracketed[2]);
    if (keys.length && keys.every(isKey)) return { label: bracketed[1], keys };
  }
  const trailing = /^(.*\S)\s+((?:[⌘⇧⌥⌃](?:\s*\+?\s*)?)+\S)$/.exec(text.trim());
  if (trailing) {
    const keys = [...trailing[2].replace(/[\s+]/g, '')];
    if (keys.every(isKey)) return { label: trailing[1], keys };
  }
  return { label: text, keys: [] };
}

function interactive(element: HTMLElement) {
  return (
    element.matches('a[href], button, input, select, textarea, summary, [tabindex], [role]') &&
    !element.matches('[role="presentation"], [role="none"]')
  );
}

/** Moves `title` to `data-tip` and keeps an accessible name or description in its place. */
function adopt(element: HTMLElement) {
  const title = element.getAttribute('title');
  if (title === null) return;
  element.removeAttribute('title');
  const text = title.trim();
  if (!text) return;
  element.dataset.tip = text;
  if (!interactive(element)) return;
  const ownLabel = element.hasAttribute('data-tip-label')
    ? ''
    : (element.getAttribute('aria-label') ?? '');
  const name =
    ownLabel || (element.hasAttribute('aria-labelledby') ? '…' : element.textContent?.trim()) || '';
  if (!name || element.hasAttribute('data-tip-label')) {
    element.setAttribute('aria-label', text);
    element.setAttribute('data-tip-label', '');
  } else if (name.toLowerCase() !== text.toLowerCase()) {
    element.setAttribute('aria-description', text);
  }
}

function tipFor(element: HTMLElement): string {
  if (element.hasAttribute('title')) adopt(element);
  return element.dataset.tip ?? element.getAttribute('aria-label') ?? '';
}

export function installTooltips() {
  if (typeof document === 'undefined') return () => {};
  const coarse = window.matchMedia('(hover: none)');
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('aria-hidden', 'true');
  const topLayer = 'showPopover' in HTMLElement.prototype;
  if (topLayer) tip.setAttribute('popover', 'manual');
  document.body.append(tip);

  let target: HTMLElement | null = null;
  let timer = 0;
  let visible = false;
  let hiddenAt = -Infinity;
  // After a press, the pressed control shows no tooltip until the pointer leaves it.
  let pressed: HTMLElement | null = null;

  const render = (text: string) => {
    const { label, keys } = splitShortcut(text);
    tip.replaceChildren(document.createTextNode(label));
    if (keys.length) {
      const chips = document.createElement('span');
      chips.className = 'tooltip-keys';
      for (const key of keys) {
        if (key.toLowerCase() === 'then') {
          const then = document.createElement('span');
          then.className = 'tooltip-then';
          then.textContent = 'then';
          chips.append(then);
        } else {
          const kbd = document.createElement('kbd');
          kbd.textContent = key;
          chips.append(kbd);
        }
      }
      tip.append(chips);
    }
  };

  const place = (anchor: DOMRect) => {
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const viewport = window.visualViewport;
    const viewWidth = viewport?.width ?? window.innerWidth;
    const viewHeight = viewport?.height ?? window.innerHeight;
    const above = anchor.top - gap - height;
    const top =
      above >= margin || anchor.bottom + gap + height > viewHeight - margin
        ? Math.max(margin, above)
        : anchor.bottom + gap;
    const left = Math.max(
      margin,
      Math.min(anchor.left + anchor.width / 2 - width / 2, viewWidth - width - margin),
    );
    tip.style.top = `${Math.round(top)}px`;
    tip.style.left = `${Math.round(left)}px`;
    setOrigin(tip, anchor);
  };

  const hide = () => {
    window.clearTimeout(timer);
    if (visible) {
      visible = false;
      hiddenAt = performance.now();
      if (topLayer) tip.hidePopover();
      tip.classList.remove('is-open');
    }
    target = null;
  };

  const show = (element: HTMLElement, instant: boolean) => {
    if (!element.isConnected || element.closest('[data-exit], [inert]')) return;
    const text = tipFor(element);
    if (!text) return;
    render(text);
    tip.toggleAttribute('data-instant', instant);
    // Reopen so the tooltip sits above any popover opened since it was last shown.
    if (topLayer) {
      if (tip.matches(':popover-open')) tip.hidePopover();
      tip.showPopover();
    }
    tip.classList.add('is-open');
    place(element.getBoundingClientRect());
    visible = true;
  };

  const schedule = (element: HTMLElement, delay?: number) => {
    if (coarse.matches) return;
    window.clearTimeout(timer);
    const warm = visible || performance.now() - hiddenAt < warmWindow;
    if (visible) {
      visible = false;
      if (topLayer) tip.hidePopover();
      tip.classList.remove('is-open');
    }
    target = element;
    if (warm) {
      show(element, true);
      return;
    }
    const labelled = !!element.textContent?.trim() && !element.matches('.icon-button');
    const wait =
      delay ?? (Number(element.dataset.tipDelay) || (labelled ? labelledDelay : showDelay));
    timer = window.setTimeout(() => {
      if (target === element) show(element, false);
    }, wait);
  };

  const owner = (node: EventTarget | null) =>
    node instanceof Element ? node.closest<HTMLElement>(selector) : null;

  const onOver = (event: PointerEvent) => {
    if (event.pointerType === 'touch') return;
    const element = owner(event.target);
    if (element === target) return;
    if (!element) {
      if (target) hide();
      return;
    }
    if (element.hasAttribute('title')) adopt(element);
    // Options inside menus and pickers already say what they are.
    if (element.closest('[role="menu"], [role="listbox"]')) {
      if (target) hide();
      return;
    }
    if (pressed === element) return;
    pressed = null;
    schedule(element);
  };
  const onOut = (event: PointerEvent) => {
    const next = owner(event.relatedTarget);
    if (pressed && !pressed.contains(event.relatedTarget as Node | null)) pressed = null;
    if (target && next !== target) hide();
  };
  const onDown = (event: PointerEvent) => {
    pressed = owner(event.target);
    hide();
  };
  const onFocus = (event: FocusEvent) => {
    const element = event.target instanceof HTMLElement ? event.target : null;
    if (!element?.matches(selector)) return;
    // Controls only: rows and fields reached with J/K or Tab do not pop tooltips.
    if (!element.matches('button, [role="button"], summary')) {
      if (element.hasAttribute('title')) adopt(element);
      return;
    }
    let focusVisible = false;
    try {
      focusVisible = element.matches(':focus-visible');
    } catch {
      focusVisible = false;
    }
    if (!focusVisible) {
      if (element.hasAttribute('title')) adopt(element);
      return;
    }
    schedule(element);
  };
  const onBlur = (event: FocusEvent) => {
    if (event.target === target) hide();
  };

  document.addEventListener('pointerover', onOver);
  document.addEventListener('pointerout', onOut);
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, { capture: true, passive: true });
  document.addEventListener('focusin', onFocus);
  document.addEventListener('focusout', onBlur);
  window.addEventListener('blur', hide);
  return () => {
    hide();
    tip.remove();
    document.removeEventListener('pointerover', onOver);
    document.removeEventListener('pointerout', onOut);
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', hide, true);
    document.removeEventListener('scroll', hide, { capture: true });
    document.removeEventListener('focusin', onFocus);
    document.removeEventListener('focusout', onBlur);
    window.removeEventListener('blur', hide);
  };
}
