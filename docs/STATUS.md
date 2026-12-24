# Status

Commands (inside the flake's devShell, after `npm ci`; they work on Linux and macOS):

- types: `npm run typecheck`
- all tests: `npm test`; one file: `node --test test/core.test.ts`
- build: `npx vite build`
- `public/icon-180.png` is rendered from `public/icon.svg`; after changing the SVG run
  `nix shell nixpkgs#librsvg -c rsvg-convert -w 180 -h 180 public/icon.svg -o public/icon-180.png`

There is no single check command yet (`nix flake check` runs no tests). The S3 sync tests skip
themselves when no S3 server binary (versitygw or minio) is available.
