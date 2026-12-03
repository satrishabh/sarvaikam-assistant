Third-party code bundled here so the site does not load it from a CDN at runtime.

- `codemirror.js`: CodeMirror 6 (MIT) with its language packages and the one-dark theme, bundled with esbuild (`--bundle --format=esm --minify`).
- `anthropic.js`: `@anthropic-ai/sdk` 1.16.0 (MIT), bundled with esbuild for the browser.
- `sqlite/`: sqlite-wasm 3.54.1 (public domain).

To rebuild, run `npm i codemirror @codemirror/... @anthropic-ai/sdk esbuild`, then `npx esbuild <entry> --bundle --format=esm --minify --outfile=vendor/<name>.js`.
