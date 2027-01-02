import { build } from "vite";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Keep the source artwork untouched. Vite must hash the resized bytes and
// retain normal asset URLs so portraits are fetched only when displayed.
async function buildWithPortraits() {
  let directory;
  const alias = [];
  try {
    const { default: sharp } = await import('sharp');
    directory = await mkdtemp(join(tmpdir(), 'watheq-portraits-'));
    for (const character of ['female', 'male']) {
      for (const tier of [1, 2, 3]) {
        const name = `${character}-tier-${tier}.webp`;
        const source = await readFile(`src/assets/character/${name}`);
        // Allow 4x for the largest 88 CSS pixel slot.
        const portrait = await sharp(source).autoOrient()
          .resize(352, 352, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 90 }).toBuffer();
        if (portrait.length >= source.length) continue;
        const replacement = join(directory, name);
        await writeFile(replacement, portrait);
        alias.push({ find: `@/assets/character/${name}`, replacement });
      }
    }
  } catch {
    alias.length = 0;
    console.warn('[Build] Could not optimize portraits, keeping original files.');
  }
  try {
    await build({ resolve: { alias } });
  } finally {
    if (directory) {
      try {
        await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch {
        console.warn('[Build] Could not remove temporary portrait files.');
      }
    }
  }
}

// Vite copies the full-resolution brand originals. Only shrink the published
// copies. Sharp ships with Netlify's dev tooling and may be absent in CI.
async function optimizeIcons() {
  const renditions = [];
  try {
    const { default: sharp } = await import('sharp');
    // Allow 4x for the 16px tab icon and 3x for the largest 56px header slot.
    for (const [path, size] of [['dist/favicon-circle.png', 64], ['dist/logo-circle.png', 168]]) {
      const original = await readFile(path);
      const png = await sharp(original).autoOrient()
        .resize(size, size, { fit: 'inside', withoutEnlargement: true })
        .png().toBuffer();
      if (png.length < original.length) renditions.push({ path, png });
    }
  } catch {
    console.warn('[Build] Could not optimize icons, keeping original files.');
    return;
  }
  // Only write after both conversions succeed. A failed write must stop publication.
  for (const { path, png } of renditions) await writeFile(path, png);
}

process.env.VITE_BUILD_ID = Date.now().toString();
process.env.VITE_DEPLOY_CONTEXT = process.env.CONTEXT || 'development';
process.env.VITE_SENTRY_RELEASE ||= process.env.COMMIT_REF || process.env.VITE_BUILD_ID;

try {
  await buildWithPortraits();
  await optimizeIcons();
  if (process.env.CONTEXT && /^[0-9a-f]{40}$/.test(process.env.COMMIT_REF || '')) {
    // Netlify bundles functions after the build. Build-only variables may be absent at invocation.
    await writeFile('netlify/lib/deploy-context.json', JSON.stringify({ context: process.env.CONTEXT, commit: process.env.COMMIT_REF }));
  }
  if (process.env.CONTEXT === 'production' && /^[0-9a-f]{40}$/.test(process.env.COMMIT_REF || '')) {
    await writeFile('dist/autofix-release.json', JSON.stringify({ commit: process.env.COMMIT_REF }));
  }
} catch (error) {
  console.error(error);
  process.exit(1);
}

