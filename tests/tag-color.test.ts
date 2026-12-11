import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TAG_COLOR_COUNT, tagColor, tagColorIndex } from '../src/lib/model';

test('tag colours are stable, case-insensitive and in range', () => {
  for (const name of ['reliability', 'networking', 'developer-experience', 'a', '标签', '']) {
    const index = tagColorIndex(name);
    assert.ok(index >= 1 && index <= TAG_COLOR_COUNT, `${name} -> ${index}`);
    assert.equal(tagColorIndex(name), index);
    assert.equal(tagColorIndex(` ${name.toUpperCase()} `), index);
    assert.equal(tagColor(name), `var(--tag-${index})`);
  }
});

test('tag colours spread over the palette', () => {
  const names = Array.from({ length: 400 }, (_, i) => `tag-${i}`);
  const counts = new Map<number, number>();
  for (const name of names)
    counts.set(tagColorIndex(name), (counts.get(tagColorIndex(name)) ?? 0) + 1);
  assert.equal(counts.size, TAG_COLOR_COUNT);
  for (const count of counts.values()) assert.ok(count > 25, `uneven spread: ${[...counts]}`);
});
