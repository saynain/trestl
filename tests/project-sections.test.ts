import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectSection,
  readWorkLayouts,
  recordWorkLayout,
  workTab,
} from '../src/lib/project-sections.ts';
import { saveProjectHistory } from '../src/lib/project-picker.ts';

function withStorage(run: (values: Map<string, string>) => void) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
      },
    });
    run(values);
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
}

test('project tabs map to sidebar sections', () => {
  assert.equal(projectSection('list'), 'work');
  assert.equal(projectSection('board'), 'work');
  assert.equal(projectSection('gantt'), 'work');
  assert.equal(projectSection('overview'), 'overview');
  assert.equal(projectSection('overview/abc'), 'overview');
  assert.equal(projectSection('roadmap-present'), 'roadmap');
  assert.equal(projectSection('canvases/abc'), 'canvases');
  assert.equal(projectSection('resources'), 'resources');
  assert.equal(projectSection('weekly'), undefined);
});

test('Work reopens the last work layout after visiting other sections', () =>
  withStorage(() => {
    assert.equal(workTab('one', 'a'), 'list');
    recordWorkLayout('one', 'a', 'board');
    // Overview, Roadmap and the rest overwrite the last visited tab but not the work layout.
    for (const tab of ['overview', 'roadmap', 'canvases', 'resources', 'overview/x'])
      recordWorkLayout('one', 'a', tab);
    saveProjectHistory('one', { recent: ['a'], views: { a: 'roadmap' } });
    assert.equal(workTab('one', 'a'), 'board');
    recordWorkLayout('one', 'a', 'gantt');
    assert.equal(workTab('one', 'a'), 'gantt');
    recordWorkLayout('one', 'a', 'list');
    assert.equal(workTab('one', 'a'), 'list');
  }));

test('work layouts are kept per profile and per project', () =>
  withStorage(() => {
    recordWorkLayout('one', 'a', 'board');
    recordWorkLayout('one', 'b', 'gantt');
    recordWorkLayout('two', 'a', 'gantt');
    assert.deepEqual(readWorkLayouts('one'), { a: 'board', b: 'gantt' });
    assert.deepEqual(readWorkLayouts('two'), { a: 'gantt' });
    assert.equal(workTab('one', 'c'), 'list');
  }));

test('falls back to the last visited tab when no layout was recorded', () =>
  withStorage(() => {
    saveProjectHistory('one', { recent: ['a', 'b'], views: { a: 'gantt', b: 'overview' } });
    assert.equal(workTab('one', 'a'), 'gantt');
    assert.equal(workTab('one', 'b'), 'list');
  }));

test('tolerates broken or blocked storage', () =>
  withStorage((values) => {
    values.set('trestl.work-layout.v1.one', JSON.stringify({ a: 'weekly', b: 'board', c: 3 }));
    assert.deepEqual(readWorkLayouts('one'), { b: 'board' });
    values.set('trestl.work-layout.v1.one', '{broken');
    assert.deepEqual(readWorkLayouts('one'), {});
    assert.equal(workTab('one', 'a'), 'list');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('Storage blocked');
      },
    });
    assert.doesNotThrow(() => recordWorkLayout('one', 'a', 'board'));
    assert.equal(workTab('one', 'a'), 'list');
  }));
