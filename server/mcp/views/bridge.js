// @ts-check
/*
 * Trestl MCP app bridge: the view side of the MCP Apps protocol (SEP-1865, 2026-01-26),
 * JSON-RPC 2.0 over window.parent.postMessage, written without the client SDK.
 *
 * Assembly convention (server/mcp/apps.ts builds one document per view):
 *
 *   <!doctype html><html><head><meta charset="utf-8">
 *   <meta name="viewport" content="width=device-width, initial-scale=1">
 *   <style>{base.css}</style></head>
 *   <body><div id="app"></div><script>{bridge.js}{render.js}{<view>.js}</script></body></html>
 *
 * The scripts are plain browser scripts (no modules, no imports, no network). Each wraps itself
 * in an IIFE and shares one namespace object, window.TrestlApp. The view script ends with
 * TrestlApp.start({ name, tool, render }).
 *
 * The handshake matches the reference App class of @modelcontextprotocol/ext-apps 2.x:
 * ui/initialize { appInfo, appCapabilities, protocolVersion } -> result
 * { protocolVersion, hostInfo, hostCapabilities, hostContext }, then ui/notifications/initialized.
 */
(function () {
  'use strict';
  const PROTOCOL_VERSION = '2026-01-26';
  const APP_VERSION = '1';
  const TrestlApp = /** @type {any} */ (window).TrestlApp || {};
  /** @type {any} */ (window).TrestlApp = TrestlApp;

  let nextId = 1;
  /** @type {Map<number, { resolve: (v: any) => void, reject: (e: Error) => void, timer: number }>} */
  const pending = new Map();
  /** @type {Record<string, any>} */
  let hostCapabilities = {};
  /** @type {Record<string, any>} */
  let hostContext = {};
  let connected = false;
  let tornDown = false;

  /** Errors from the bridge carry a kind the views can word: timeout, host, closed. */
  class BridgeError extends Error {
    /** @param {string} message @param {string} kind @param {number} [code] */
    constructor(message, kind, code) {
      super(message);
      this.kind = kind;
      this.code = code;
    }
  }

  /** @param {object} message */
  function post(message) {
    // A sandboxed view has an opaque origin and cannot name the host's; the reference
    // transport also posts to '*'. Incoming messages are checked by source instead.
    window.parent.postMessage(message, '*');
  }

  /**
   * @param {string} method
   * @param {object} [params]
   * @param {number} [timeout] milliseconds
   * @returns {Promise<any>}
   */
  function request(method, params, timeout = 60000) {
    if (tornDown) return Promise.reject(new BridgeError('The view was closed.', 'closed'));
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(new BridgeError('The host did not answer in time.', 'timeout'));
      }, timeout);
      pending.set(id, { resolve, reject, timer });
      post({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  /** @param {string} method @param {object} [params] */
  function notify(method, params) {
    if (tornDown) return;
    post({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  /** @type {Record<string, (params: any) => void>} */
  const notificationHandlers = {};
  /** @type {Record<string, (params: any) => any>} */
  const requestHandlers = {
    ping: () => ({}),
    'ui/resource-teardown': () => {
      tornDown = true;
      for (const [id, entry] of pending) {
        window.clearTimeout(entry.timer);
        entry.reject(new BridgeError('The view was closed.', 'closed'));
        pending.delete(id);
      }
      if (resizeObserver) resizeObserver.disconnect();
      return {};
    },
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.jsonrpc !== '2.0') return;
    const hasId = typeof data.id === 'number' || typeof data.id === 'string';
    if (typeof data.method === 'string') {
      if (hasId) {
        const handler = requestHandlers[data.method];
        if (!handler) {
          post({
            jsonrpc: '2.0',
            id: data.id,
            error: { code: -32601, message: `Method not found: ${data.method}` },
          });
          return;
        }
        let result;
        try {
          result = handler(data.params);
        } catch (error) {
          post({
            jsonrpc: '2.0',
            id: data.id,
            error: { code: -32603, message: String(/** @type {Error} */ (error).message) },
          });
          return;
        }
        // The id goes back exactly as received, string or number.
        post({ jsonrpc: '2.0', id: data.id, result });
        return;
      }
      const handler = notificationHandlers[data.method];
      if (handler) {
        try {
          handler(data.params && typeof data.params === 'object' ? data.params : {});
        } catch (error) {
          console.error('[trestl] notification handler failed', error);
        }
      }
      return;
    }
    if (!hasId) return;
    const entry = pending.get(/** @type {number} */ (data.id));
    if (!entry) return;
    pending.delete(/** @type {number} */ (data.id));
    window.clearTimeout(entry.timer);
    if (data.error && typeof data.error === 'object')
      entry.reject(
        new BridgeError(
          typeof data.error.message === 'string' ? data.error.message : 'The host refused.',
          'host',
          data.error.code,
        ),
      );
    else entry.resolve(data.result ?? {});
  });

  // ---- Host context: theme, style variables, fonts, dimensions -------------------------------

  const root = document.documentElement;
  const VARIABLE_NAME = /^--[a-z0-9-]{1,64}$/;

  /** @param {Record<string, any>} context */
  function applyHostContext(context) {
    if (context.theme === 'light' || context.theme === 'dark') {
      root.setAttribute('data-theme', context.theme);
      root.style.colorScheme = context.theme;
    }
    const variables = context.styles && context.styles.variables;
    if (variables && typeof variables === 'object')
      for (const [name, value] of Object.entries(variables))
        if (VARIABLE_NAME.test(name) && typeof value === 'string' && value.length < 2000)
          root.style.setProperty(name, value);
    const fonts = context.styles && context.styles.css && context.styles.css.fonts;
    if (typeof fonts === 'string' && fonts && !document.getElementById('host-fonts')) {
      const style = document.createElement('style');
      style.id = 'host-fonts';
      style.textContent = fonts;
      document.head.appendChild(style);
    }
    const dims = context.containerDimensions;
    if (dims && typeof dims === 'object') {
      // Fixed height: fill it and scroll inside. Flexible: grow with the content (the host
      // clamps at maxHeight and the document scrolls past that).
      const fixed = typeof dims.height === 'number';
      root.toggleAttribute('data-fixed-height', fixed);
      root.style.height = fixed ? '100vh' : '';
      root.style.maxHeight =
        !fixed && typeof dims.maxHeight === 'number' ? `${dims.maxHeight}px` : '';
    }
    const insets = context.safeAreaInsets;
    if (insets && typeof insets === 'object')
      for (const side of ['top', 'right', 'bottom', 'left'])
        if (typeof insets[side] === 'number')
          root.style.setProperty(`--safe-${side}`, `${Math.max(0, insets[side])}px`);
  }

  // ---- Size reporting -------------------------------------------------------------------------

  /** @type {ResizeObserver | null} */
  let resizeObserver = null;
  function reportSize() {
    let scheduled = false;
    let lastWidth = 0;
    let lastHeight = 0;
    const measure = () => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => {
        scheduled = false;
        if (tornDown) return;
        // Measure the content, not the frame: the same technique as the reference App.
        const height = root.style.height;
        root.style.height = 'max-content';
        const contentHeight = Math.ceil(root.getBoundingClientRect().height);
        root.style.height = height;
        const width = Math.ceil(window.innerWidth);
        if (width === lastWidth && contentHeight === lastHeight) return;
        lastWidth = width;
        lastHeight = contentHeight;
        notify('ui/notifications/size-changed', { width, height: contentHeight });
      });
    };
    measure();
    resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(root);
    resizeObserver.observe(document.body);
  }

  // ---- Helpers for views ------------------------------------------------------------------------

  /**
   * Calls a server tool through the host. Resolves with the CallToolResult (check isError).
   * @param {string} name
   * @param {Record<string, unknown>} args
   */
  function callTool(name, args) {
    if (!canCallTools())
      return Promise.reject(new BridgeError('This host cannot run tools.', 'host'));
    return request('tools/call', { name, arguments: args }, 60000).then((result) => {
      if (!result || typeof result !== 'object')
        throw new BridgeError('The host returned an empty result.', 'host');
      return result;
    });
  }
  function canCallTools() {
    return connected && !tornDown && !!hostCapabilities.serverTools;
  }
  /** Does the host open links for the view (`ui/open-link`)? */
  function canOpenLinks() {
    return connected && !tornDown && !!hostCapabilities.openLinks;
  }
  /** Opens an http(s) address in the host's browser. Other schemes are refused here. */
  /** @param {string} url */
  function openLink(url) {
    const safe = TrestlApp.safeUrl(url);
    if (!safe) return Promise.reject(new BridgeError('Only web addresses can be opened.', 'host'));
    return request('ui/open-link', { url: safe }, 15000);
  }
  /** @param {string} text */
  function sendMessage(text) {
    return request('ui/message', { role: 'user', content: [{ type: 'text', text }] }, 15000);
  }
  /**
   * Tells the model what the user did in the view. Best effort: hosts without the capability,
   * or that refuse, are ignored.
   * @param {string} text
   */
  function updateModelContext(text) {
    if (!connected || !hostCapabilities.updateModelContext) return Promise.resolve();
    return request('ui/update-model-context', { content: [{ type: 'text', text }] }, 15000).catch(
      () => undefined,
    );
  }
  /** @param {unknown} value @returns {string | null} */
  TrestlApp.safeUrl = function (value) {
    if (typeof value !== 'string' || value.length > 4096) return null;
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch {
      return null;
    }
  };
  /** A fresh idempotency key per user action. */
  TrestlApp.newKey = function () {
    const c = window.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const bytes = c.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  /** The readable text of a CallToolResult. @param {any} result */
  TrestlApp.resultText = function (result) {
    const content = result && Array.isArray(result.content) ? result.content : [];
    return content
      .filter(
        (/** @type {any} */ block) =>
          block && block.type === 'text' && typeof block.text === 'string',
      )
      .map((/** @type {any} */ block) => block.text)
      .join('\n')
      .trim();
  };
  /** A tool error that asks the caller to read the item again (a stale revision). */
  /** @param {any} result */
  TrestlApp.isConflict = function (result) {
    return /\bconflict\b|read (it|the item) again/i.test(TrestlApp.resultText(result));
  };

  Object.assign(TrestlApp, {
    BridgeError,
    callTool,
    canCallTools,
    canOpenLinks,
    openLink,
    sendMessage,
    updateModelContext,
    hostContext: () => hostContext,
    hostCapabilities: () => hostCapabilities,
  });

  /**
   * Starts the view. `render(state)` is called whenever the lifecycle state changes:
   * state.phase is 'connecting' | 'waiting' | 'input' | 'result' | 'cancelled' | 'failed'.
   * @param {{ name: string, render: (state: any) => void }} view
   */
  TrestlApp.start = function (view) {
    /** @type {any} */
    const state = { phase: 'connecting', input: null, result: null, reason: '', error: '' };
    const update = (/** @type {object} */ patch) => {
      Object.assign(state, patch);
      try {
        view.render(state);
      } catch (error) {
        console.error('[trestl] render failed', error);
      }
    };
    notificationHandlers['ui/notifications/tool-input-partial'] = (params) => {
      if (state.phase === 'connecting' || state.phase === 'waiting' || state.phase === 'input')
        update({ phase: 'input', input: params.arguments || {} });
    };
    notificationHandlers['ui/notifications/tool-input'] = (params) => {
      if (state.phase !== 'result') update({ phase: 'input', input: params.arguments || {} });
      else state.input = params.arguments || {};
    };
    notificationHandlers['ui/notifications/tool-result'] = (params) => {
      update({ phase: 'result', result: params });
    };
    notificationHandlers['ui/notifications/tool-cancelled'] = (params) => {
      update({
        phase: 'cancelled',
        reason: typeof params.reason === 'string' ? params.reason : '',
      });
    };
    notificationHandlers['ui/notifications/host-context-changed'] = (params) => {
      hostContext = { ...hostContext, ...params };
      if (params.styles) hostContext.styles = { ...(hostContext.styles || {}), ...params.styles };
      applyHostContext(params);
      if (TrestlApp.onHostContext) TrestlApp.onHostContext(hostContext);
    };
    update({ phase: 'connecting' });
    request(
      'ui/initialize',
      {
        appInfo: { name: view.name, version: APP_VERSION },
        appCapabilities: { availableDisplayModes: ['inline'] },
        protocolVersion: PROTOCOL_VERSION,
      },
      20000,
    ).then(
      (result) => {
        hostCapabilities =
          result && typeof result.hostCapabilities === 'object' && result.hostCapabilities
            ? result.hostCapabilities
            : {};
        hostContext =
          result && typeof result.hostContext === 'object' && result.hostContext
            ? result.hostContext
            : {};
        applyHostContext(hostContext);
        connected = true;
        notify('ui/notifications/initialized');
        reportSize();
        // A tool-input or tool-result may already have arrived; never step back from it.
        if (state.phase === 'connecting') update({ phase: 'waiting' });
        else update({});
      },
      (error) => {
        update({
          phase: 'failed',
          error:
            error && error.kind === 'timeout'
              ? 'This view could not connect to the app it is shown in.'
              : `This view could not start: ${error && error.message ? error.message : 'unknown error'}.`,
        });
      },
    );
  };
})();
