import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import {
  verifyVersion,
  assetNames,
  collectInstallers,
  checksumInstallers,
  configureUpdater,
  replaceUpdaterKey,
  verifyUpdateSignatures,
  targets,
} from '../scripts/desktop-release.mjs';
import { ensureRelease } from '../scripts/ensure-release.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'trestl-release-'));
  try {
    await mkdir(join(root, 'cli'));
    await mkdir(join(root, 'src-tauri'));
    for (const file of ['package.json', 'cli/package.json', 'src-tauri/tauri.conf.json'])
      await writeFile(join(root, file), JSON.stringify({ version: '0.4.0' }));
    await writeFile(join(root, 'src-tauri/Cargo.toml'), '[package]\nversion = "0.4.0"\n');
    await writeFile(
      join(root, 'src-tauri/Cargo.lock'),
      'name = "trestl-desktop"\nversion = "0.4.0"\n',
    );
    await fn(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
test('release tag and every app version must agree', async () => {
  await fixture(async (root) => {
    assert.equal(await verifyVersion(root, 'v0.4.0'), '0.4.0');
    await assert.rejects(verifyVersion(root, 'v0.3.0'), /Release tag/);
    await assert.rejects(verifyVersion(root, 'v0.4.0-rc.1'), /Release tag/);
    await writeFile(join(root, 'cli/package.json'), '{"version":"0.3.0"}');
    await assert.rejects(verifyVersion(root, 'v0.4.0'), /versions must match/);
  });
});
test('release version checks support Windows checkout line endings', async () => {
  await fixture(async (root) => {
    for (const file of ['src-tauri/Cargo.toml', 'src-tauri/Cargo.lock']) {
      const path = join(root, file);
      await writeFile(path, (await readFile(path, 'utf8')).replaceAll('\n', '\r\n'));
    }
    assert.equal(await verifyVersion(root, 'v0.4.0'), '0.4.0');
    await writeFile(
      join(root, 'src-tauri/Cargo.lock'),
      'name = "trestl-desktop"\r\nversion = "0.3.0"\r\n',
    );
    await assert.rejects(verifyVersion(root, 'v0.4.0'), /versions must match/);
  });
});
test('release collection rejects missing or duplicate installers and preserves bytes', async () => {
  await fixture(async (root) => {
    const target = 'x86_64-pc-windows-msvc';
    const bundle = join(root, 'src-tauri/target', target, 'release/bundle');
    await mkdir(join(bundle, 'nsis'), { recursive: true });
    await mkdir(join(bundle, 'msi'));
    const output = join(root, 'output');
    await writeFile(join(bundle, 'nsis/Trestl.exe'), 'signed exe');
    await assert.rejects(collectInstallers(root, target, output), /Expected one.*msi/);
    await writeFile(join(bundle, 'msi/Trestl.msi'), 'signed msi');
    const files = await collectInstallers(root, target, output);
    assert.equal(await readFile(join(output, files[0]), 'utf8'), 'signed exe');
    await writeFile(join(bundle, 'nsis/old.exe'), 'old');
    await assert.rejects(collectInstallers(root, target, output), /found 2/);
  });
});
test('release collection leaves out the tools that build an AppImage', async () => {
  await fixture(async (root) => {
    const target = 'x86_64-unknown-linux-gnu';
    const bundle = join(root, 'src-tauri/target', target, 'release/bundle');
    await mkdir(bundle, { recursive: true });
    for (const tool of ['linuxdeploy', 'linuxdeploy-plugin-appimage'])
      await writeFile(join(bundle, `${tool}-x86_64.AppImage`), 'tool');
    for (const extension of ['deb', 'rpm'])
      await writeFile(join(bundle, `Trestl.${extension}`), extension);
    const output = join(root, 'output');
    await assert.rejects(collectInstallers(root, target, output), /AppImage installer, found 0/);
    await writeFile(join(bundle, 'Trestl.AppImage'), 'application');
    const files = await collectInstallers(root, target, output);
    assert.equal(await readFile(join(output, files[0]), 'utf8'), 'application');
    await writeFile(join(bundle, 'Trestl_old.AppImage'), 'old');
    await assert.rejects(collectInstallers(root, target, output), /AppImage installer, found 2/);
  });
});
test('desktop checksums cover exactly all platforms without colliding with CLI checksums', async () => {
  await fixture(async (root) => {
    const output = join(root, 'output');
    await mkdir(output);
    await assert.rejects(checksumInstallers(root, output), /all seven/);
    const names = Object.keys(targets).flatMap((target) => assetNames('0.4.0', target));
    assert.equal(new Set(names).size, 7);
    for (const name of names) await writeFile(join(output, name), name);
    await checksumInstallers(root, output);
    const checksums = await readFile(join(output, 'desktop-SHA256SUMS'), 'utf8');
    for (const name of names)
      assert.ok(
        checksums.includes(`${createHash('sha256').update(name).digest('hex')}  ${name}\n`),
      );
    await writeFile(join(output, 'unexpected.exe'), 'wrong');
    await assert.rejects(checksumInstallers(root, output), /all seven/);
    await rm(join(output, 'unexpected.exe'));
    await writeFile(join(output, names[0]), '');
    await assert.rejects(checksumInstallers(root, output), /Empty installer/);
  });
});
test('the update feed can be built with or without Windows signing', async () => {
  await fixture(async (root) => {
    const read = async () =>
      JSON.parse(await readFile(join(root, 'src-tauri/updater.release.json'), 'utf8'));
    await writeFile(
      join(root, 'src-tauri/tauri.conf.json'),
      JSON.stringify({ version: '0.4.0', plugins: { updater: { pubkey: 'key' } } }),
    );
    await writeFile(join(root, 'src-tauri/updater.pub'), 'key\n');
    await configureUpdater(root);
    assert.deepEqual(await read(), { bundle: { createUpdaterArtifacts: true } });
    const windows = { signCommand: { cmd: 'pwsh' } };
    await writeFile(
      join(root, 'src-tauri/signing.release.json'),
      JSON.stringify({ bundle: { windows } }),
    );
    await configureUpdater(root);
    assert.deepEqual(await read(), { bundle: { windows, createUpdaterArtifacts: true } });
    // The app and the bundler must go on agreeing when a test build gets its own key.
    await writeFile(join(root, 'test.pub'), 'another key\n');
    await replaceUpdaterKey(root, join(root, 'test.pub'));
    await configureUpdater(root);
    assert.equal(await readFile(join(root, 'src-tauri/updater.pub'), 'utf8'), 'another key');
    await writeFile(join(root, 'src-tauri/updater.pub'), 'key');
    await assert.rejects(configureUpdater(root), /public keys must agree/);
    await assert.rejects(
      verifyUpdateSignatures(root, root, 'unknown'),
      /Unsupported desktop target/,
    );
  });
});
test('CLI and desktop release creation tolerate a concurrent creator without editing a release', () => {
  const calls = [];
  const outcomes = [1, 1, 0]; // missing, competing create won, now exists
  ensureRelease('v0.4.0', (args) => {
    calls.push(args);
    return { status: outcomes.shift() };
  });
  assert.deepEqual(
    calls.map((args) => args[1]),
    ['view', 'create', 'view'],
  );
  assert.ok(calls[1].includes('--verify-tag'));
  assert.throws(() => ensureRelease('v0.4.0', () => ({ status: 1 })), /Could not create/);
  assert.throws(() => ensureRelease('main', () => ({ status: 0 })), /version tag/);
  let called = 0;
  ensureRelease('v0.4.0', () => {
    called++;
    return { status: 0 };
  });
  assert.equal(called, 1);
});

test('updater feed preserves platform and installer type and requires all signatures', async () => {
  const { updateAssets, writeUpdateManifest } = await import('../scripts/desktop-release.mjs');
  await fixture(async (root) => {
    await mkdir(join(root, 'docs/releases'), { recursive: true });
    await writeFile(
      join(root, 'docs/releases/v0.4.0.md'),
      '# Release notes\nNew desktop features.',
    );
    const output = join(root, 'output');
    await mkdir(output);
    const assets = updateAssets('0.4.0');
    for (const { name } of assets) {
      await writeFile(join(output, name), 'signed update bytes');
      await writeFile(
        join(output, `${name}.sig`),
        Buffer.from('untrusted comment: test fixture\nsignature').toString('base64'),
      );
    }
    const feed = await writeUpdateManifest(root, output);
    assert.equal(feed.version, '0.4.0');
    assert.equal(Object.keys(feed.platforms).length, 5);
    assert.match(feed.platforms['windows-x86_64-msi'].url, /\.msi$/);
    assert.match(feed.platforms['windows-x86_64-nsis'].url, /\.exe$/);
    assert.match(feed.platforms['darwin-aarch64'].url, /aarch64-apple-darwin\.app\.tar\.gz$/);
    assert.match(feed.platforms['linux-x86_64-appimage'].url, /\.AppImage$/);
    assert.equal(feed.platforms['windows-x86_64'], undefined);
    assert.equal(feed.platforms['linux-x86_64-deb'], undefined);
    for (const name of Object.keys(targets).flatMap((target) => assetNames('0.4.0', target)))
      await writeFile(join(output, name), 'installer');
    await checksumInstallers(root, output, true);
    await rm(join(output, `${assets[0].name}.sig`));
    await assert.rejects(writeUpdateManifest(root, output), /ENOENT/);
    await assert.rejects(checksumInstallers(root, output, true), /updater artifacts/);
  });
});
