import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const { version } = JSON.parse(await read('package.json'));

test('Compose pulls the image of this release and builds only when asked to', async () => {
  const compose = await read('compose.yaml');
  assert.ok(
    compose.includes(`image: \${TRESTL_IMAGE:-ghcr.io/saynain/trestl:v${version}}`),
    `compose.yaml must name ghcr.io/saynain/trestl:v${version}`,
  );
  assert.doesNotMatch(compose, /^\s*build:/m);
  // The image has another name, so a local build is never mistaken for the published one.
  const build = await read('compose.build.yaml');
  assert.match(build, /^\s*build: \.$/m);
  assert.match(build, /^\s*image: trestl:local$/m);
});

test('installation guides name the image of this release', async () => {
  for (const path of ['README.md', 'deploy/README.md'])
    for (const [, tag] of (await read(path)).matchAll(/ghcr\.io\/saynain\/trestl:v([\w.-]+)/g))
      assert.equal(tag, version, `${path} names v${tag}`);
});
