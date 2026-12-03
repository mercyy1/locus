# Contributing

Thanks for taking a look. Bug reports, ideas and pull requests are all welcome.

## Bugs and ideas

Open an issue. There's a template for a bug report and one for a feature idea. For bugs, the page you were on and the steps you took help the most.

## Building and testing

You'll need Node.js 20 or newer and Chrome 116 or newer.

```bash
npm install
npm run build        # builds the extension into extension/dist
npm run typecheck
npm test             # unit tests (Vitest)
```

The browser tests load the built extension in Chromium with Playwright:

```bash
cd extension
npx playwright install chromium       # first time only
npm run build && npm run test:e2e
```

To try your changes in Chrome, load `extension/dist` with **Load unpacked** in `chrome://extensions`. `npm run dev` rebuilds on every change. Click the reload arrow on the Locus card to pick up the new build, and refresh the page you're testing on.

## Branches

- `main` has the released versions. `dev` is where work comes together.
- Branch off `dev` (`feature/...`, `fix/...`, `docs/...`, `test/...`) and open your pull request into `dev`.
- I merge `dev` into `main` when it's ready for a release.

## Pull requests

- Keep each one small and about one thing. For anything bigger, open an issue first so we can agree on the approach.
- Run the typecheck, unit tests and browser tests before you open it, and add tests for what you change.
- Locus only reads a page when you save from it (`activeTab`), and nothing leaves your computer. Changes that need more permissions or send data somewhere probably won't go in.

Issues labelled **good first issue** are a good place to start.

## Re-recording the demo

The GIF and screenshots in `docs/` come from `extension/scripts/record-demo.mjs`. Build first, then run `node scripts/record-demo.mjs` from `extension/`. It needs ffmpeg on your PATH.
