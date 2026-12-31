/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { buildCity } from './src/city/city.ts';
import { buildTiles } from './src/city/tiles.ts';

// Cesium needs its Workers/Assets/Widgets/ThirdParty folders served next to the bundle.
const cesiumSource = 'node_modules/cesium/Build/Cesium';
const cesiumBaseUrl = 'cesium';
// map3d.ts sets window.CESIUM_BASE_URL = './cesium/' before loading Cesium.

/** Makes the 3D Tiles of the city of 100,000 buildings: for the dev server on demand, for a build as files in dist/city. */
function cityTiles(): Plugin {
  let files: Map<string, Uint8Array> | undefined;
  const all = () => (files ??= buildTiles(buildCity()));
  return {
    name: 'city-tiles',
    configureServer(server) {
      server.middlewares.use('/city', (req, res, next) => {
        const name = (req.url ?? '').split('?')[0].slice(1);
        const file = all().get(name);
        if (!file) return next();
        res.setHeader('Content-Type', name.endsWith('.json') ? 'application/json' : 'model/gltf-binary');
        res.end(file);
      });
    },
    generateBundle() {
      for (const [name, source] of all()) this.emitFile({ type: 'asset', fileName: `city/${name}`, source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [
    cityTiles(),
    viteStaticCopy({
      targets: ['Workers', 'ThirdParty', 'Assets', 'Widgets'].map((dir) => ({
        src: `${cesiumSource}/${dir}`,
        dest: cesiumBaseUrl,
        // Keep "Assets/...", drop the "node_modules/cesium/Build/Cesium/" prefix.
        rename: { stripBase: 4 },
      })),
    }),
  ],
  build: {
    chunkSizeWarningLimit: 6000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
