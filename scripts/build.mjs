import { build } from "vite";
import { readFile, writeFile } from "node:fs/promises";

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
  await build();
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

