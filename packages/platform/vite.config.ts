import { mergeConfig } from 'vite';
import { libraryBuild } from '../../tooling/library-build.mjs';
import manifest from './package.json' with { type: 'json' };

// semver is CommonJS, which a browser cannot load, so the build includes it.
export default mergeConfig(libraryBuild(manifest), {
  build: { license: { fileName: 'THIRD-PARTY-LICENSES.md' } },
});
