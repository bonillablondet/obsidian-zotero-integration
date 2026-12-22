import { mkdtemp, mkdir, realpath, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';

// Bounded synthetic feasibility experiment. Creates only a disposable tree in
// the OS temp directory; no canonical or production path is opened for write.
const root = await mkdtemp(join(tmpdir(), 'om6-n44-i00-scope-'));
try {
  const vault = join(root, 'vault');
  const cfg = join(vault, '.obsidian');
  const plugin = join(cfg, 'plugins', 'zotero-integration');
  const papers = join(vault, 'References');
  const assets = join(vault, 'Media', 'Zotero');
  await mkdir(plugin, { recursive: true });
  await mkdir(papers, { recursive: true });
  await mkdir(assets, { recursive: true });
  const inside = (a, b) => { const r = relative(a, b); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !r.startsWith(sep)); };
  const overlap = (a, b) => inside(a, b) || inside(b, a);
  const statIdentity = async (path) => { const s = await lstat(path); return { dev: String(s.dev), ino: String(s.ino), mode: s.mode.toString(8), symlink: s.isSymbolicLink() }; };
  const aliasPath = join(vault, 'Media', '.', 'Zotero');
  const real = await realpath(assets);
  const aliasReal = await realpath(aliasPath);
  const report = {
    canonicalRoot: relative(vault, real),
    lexicalAliasResolvesSame: real === aliasReal,
    physicalIdentity: await statIdentity(assets),
    aliasIdentity: await statIdentity(aliasPath),
    overlap: {
      assetsVsPaper: overlap(assets, papers),
      assetsVsPluginStorage: overlap(assets, plugin),
      vaultRootVsAssets: overlap(vault, assets),
      nestedAssetVsMedia: overlap(assets, join(vault, 'Media')),
    },
  };
  const link = join(vault, 'AliasMedia');
  await (await import('node:fs/promises')).symlink(join(vault, 'Media'), link, 'dir');
  report.symlinkRoot = { lstat: await statIdentity(link), realpath: await realpath(link), proposedDisposition: 'refuse symlink root even though realpath resolves inside vault' };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
