// @ts-check
/* The work item view: the result of show_work_item. */
(function () {
  'use strict';
  const T = /** @type {any} */ (window).TrestlApp;
  const root = /** @type {HTMLElement} */ (document.getElementById('app'));
  /** @type {any} */
  let lifecycleState = { phase: 'connecting' };
  /** @type {any} */
  let detail = null;
  /** @type {any} */
  let shownResult = null;
  const rerender = T.mount(root, build);

  function build() {
    const waiting = T.lifecycle(lifecycleState, 'work item', retry);
    if (waiting) return waiting;
    if (lifecycleState.result !== shownResult) {
      shownResult = lifecycleState.result;
      const data = T.normalizeItem(T.structured(shownResult));
      detail = data ? T.createItemDetail(data, { rerender }) : null;
    }
    if (!detail) return T.notice('empty', T.resultText(shownResult) || 'Nothing to show.');
    return detail.render();
  }
  async function retry() {
    lifecycleState = { ...lifecycleState, phase: 'input' };
    rerender();
    try {
      const result = await T.callTool('show_work_item', lifecycleState.input || {});
      lifecycleState = { ...lifecycleState, phase: 'result', result };
    } catch (error) {
      lifecycleState = {
        ...lifecycleState,
        phase: 'result',
        result: {
          isError: true,
          content: [{ type: 'text', text: String(/** @type {Error} */ (error).message) }],
        },
      };
    }
    rerender();
  }

  T.start({
    name: 'trestl-work-item',
    render(/** @type {any} */ state) {
      lifecycleState = { ...state };
      rerender();
    },
  });
})();
