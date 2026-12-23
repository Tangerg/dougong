# @dougongjs/platform

Installs plugins in a [Dougong](https://www.npmjs.com/package/dougong) Host that are not bundled with the application. The application chooses a build of each plugin. When one is needed, the Platform authorizes it, loads it and installs it.

```ts
import { createHost } from "dougong";
import { createPlatform, importPlugin } from "@dougongjs/platform";

const host = createHost();
await host.start();

const platform = createPlatform({ id: "extensions", host, apiVersion: "1.0.0", load: importPlugin });
platform.select({
  revision: "sha256-4f1c9a",
  manifest: { name: "exporter", version: "1.0.0", activation: ["command:export"] },
  reference: "https://plugins.example/exporter-1.0.0.js",
});
await platform.deliver({ event: "command:export" });
```

[Guide](https://tangerg.github.io/dougong/en/guide/platform) · [Upgrading](https://tangerg.github.io/dougong/en/guide/upgrading)
