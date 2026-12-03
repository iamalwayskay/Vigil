import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const root = new URL('../', import.meta.url);
const read = async (name) => JSON.parse(await readFile(new URL(`manifests/${name}.json`, root), 'utf8'));
const base = await read('base');
for (const engine of ['chromium', 'firefox', 'safari']) {
  const dest = new URL(`dist/${engine}/`, root);
  await rm(dest, { recursive: true, force: true });
  await mkdir(dest, { recursive: true });
  await cp(new URL('src/', root), dest, { recursive: true });
  await cp(new URL('assets/', root), new URL('assets/', dest), { recursive: true });
  // Engine overrides own top-level keys; shared nested objects are never partially overridden.
  await writeFile(new URL('manifest.json', dest), JSON.stringify({ ...base, ...await read(engine) }, null, 2) + '\n');
  await writeFile(new URL('shared/engine.mjs', dest), `export const ENGINE = ${JSON.stringify(engine)};\n`);
  console.log(`Built ${fileURLToPath(dest)}`);
}
