import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const shaderDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'public/shaders');
const virtualShaderId = 'virtual:shader-sources';
const resolvedShaderId = `\0${virtualShaderId}`;
// Only shaders with a dedicated WGSL port are exposed to the renderer. The
// remaining source-named files are migration drafts and must not masquerade as
// independent scenes by falling back to the compatibility renderer.
const runnableShaders = new Set([
  'apollonian.wgsl',
  'default-grid.wgsl',
  'fibers-vortex.wgsl',
  'gyroid.wgsl',
  'kaleido-ribbons.wgsl',
  'mandelbox-cavern.wgsl',
  'mandelbox-fast.wgsl',
  'mandelbox-fold.wgsl',
  'metaballs.wgsl',
  'sdf-shapes.wgsl',
  'waves.wgsl',
]);

function inlineShaders() {
  return {
    name: 'inline-wgsl-shaders',
    resolveId(id: string) {
      return id === virtualShaderId ? resolvedShaderId : undefined;
    },
    load(id: string) {
      if (id !== resolvedShaderId) return undefined;
      const sources = Object.fromEntries(
        fs.readdirSync(shaderDirectory)
          .filter(file => runnableShaders.has(file))
          .sort()
          .map(file => [file.slice(0, -5), fs.readFileSync(path.join(shaderDirectory, file), 'utf8')]),
      );
      return `export default ${JSON.stringify(sources)};`;
    },
    handleHotUpdate(context: { file: string; server: { moduleGraph: { getModuleById(id: string): unknown; invalidateModule(module: unknown): void } } }) {
      if (!context.file.startsWith(shaderDirectory)) return;
      const module = context.server.moduleGraph.getModuleById(resolvedShaderId);
      if (module) context.server.moduleGraph.invalidateModule(module);
    },
  };
}

export default defineConfig({
  plugins: [inlineShaders()],
  server: {
    proxy: {
      '/report-error': 'http://127.0.0.1:8787',
      '/report-perf': 'http://127.0.0.1:8787',
    },
  },
});
