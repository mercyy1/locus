// Records the demo in docs/: demo.gif plus three screenshots, using the built extension on a
// real Wikipedia article. Run `npm run build` first. Needs ffmpeg on your PATH.
//
//   node scripts/record-demo.mjs          (from extension/)
//   node scripts/record-demo.mjs --keep   keeps the raw videos and prints where they are
//
// Chrome won't let a script press Locus's shortcut or click its right-click menu, so the save
// step does what the shortcut handler does (saveFromTab in src/background/save.ts): run the page
// script, store the capture in the background worker, then show the saved card. Same setup as
// the browser tests: the side panel is a normal extension page, so it's opened in its own tab,
// and the two recordings are put side by side afterwards.
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const docs = resolve(root, "../docs");
const keep = process.argv.includes("--keep");

// Wikimedia turns away headless browsers unless the script says what it is and gives a contact
const userAgent = "LocusDemoRecorder/0.1 (https://github.com/mercyy1/locus; README demo recording) Playwright";

const DEMO = {
  url: "https://en.wikipedia.org/wiki/Commonplace_book",
  from: '"Commonplace" is a calque',
  to: "proverbial wisdom.",
};
// Extra saves so the screenshots show a list, not a single item
const MORE = [
  { url: "https://en.wikipedia.org/wiki/Zettelkasten", from: "In the 1980s, the card file", to: "such as NoteCards." },
  { url: "https://en.wikipedia.org/wiki/Marginalia", from: "Marginalia (or apostils)", to: "or other document." },
];

const GIF_WIDTH = 1000;
const GIF_FPS = 15;
const DIVIDER = "0xdadce0"; // the line between the page and the panel

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(options = {}) {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    userAgent,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    ...options,
  });
  // Wikipedia runs donation banners some months. Start as a reader who already closed one
  // (the cookie its close button sets), so a banner doesn't sit over the demo.
  await context.addCookies([
    {
      name: "centralnotice_hide_fundraising",
      value: encodeURIComponent(JSON.stringify({ v: 1, created: Math.floor(Date.now() / 1000), reason: "close" })),
      domain: ".wikipedia.org",
      path: "/",
    },
  ]);
  let [worker] = context.serviceWorkers();
  worker ??= await context.waitForEvent("serviceworker");
  const extensionId = worker.url().split("/")[2];
  return { context, worker, extensionId };
}

async function openPanel(panel, extensionId, size) {
  await panel.setViewportSize(size);
  await panel.goto(`chrome-extension://${extensionId}/sidepanel/index.html`);
  await panel.getByText("Nothing saved yet").waitFor();
}

async function openArticle(page, url) {
  await page.goto(url, { waitUntil: "load" });
  if ((await page.title()).includes("Wikimedia Error")) throw new Error(`Wikipedia refused ${url}`);
  await page.addScriptTag({ path: resolve(dist, "content.js") });
}

// Where the passage starts and ends on screen
function passageBox(page, from, to) {
  return page.evaluate(
    ({ from, to }) => {
      const p = [...document.querySelectorAll("#mw-content-text p")].find((el) => el.textContent.includes(from));
      if (!p) throw new Error(`Couldn't find "${from}" on the page`);
      const full = p.textContent;
      const start = full.indexOf(from);
      const end = full.indexOf(to, start) + to.length;
      if (end < start + to.length) throw new Error(`Couldn't find "${to}" after "${from}"`);
      const point = (offset) => {
        const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        let pos = 0;
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          const len = n.textContent.length;
          if (offset < pos + len) return [n, offset - pos];
          pos += len;
        }
        throw new Error("offset past the end of the paragraph");
      };
      const rectOf = (offset) => {
        const r = document.createRange();
        const [node, i] = point(offset);
        r.setStart(node, i);
        r.setEnd(node, i + 1);
        return r.getClientRects()[0];
      };
      const a = rectOf(start);
      const b = rectOf(end - 1);
      return {
        text: full.slice(start, end),
        top: a.top,
        from: { x: a.left + 1, y: a.top + a.height / 2 },
        to: { x: b.right - 1, y: b.top + b.height / 2 },
      };
    },
    { from, to },
  );
}

async function scrollTo(page, y, ms) {
  await page.evaluate(
    ({ y, ms }) =>
      new Promise((done) => {
        const y0 = scrollY;
        const t0 = performance.now();
        const step = (t) => {
          const k = ms > 0 ? Math.min(1, (t - t0) / ms) : 1;
          const ease = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
          scrollTo(0, y0 + (y - y0) * ease);
          if (k < 1) requestAnimationFrame(step);
          else done();
        };
        requestAnimationFrame(step);
      }),
    { y, ms },
  );
}

// Bring the passage into view, then select it with the mouse like a person would
async function selectPassage(page, { from, to }, { scrollMs = 0, dragMs = 0 } = {}) {
  let box = await passageBox(page, from, to);
  await scrollTo(page, (await page.evaluate(() => scrollY)) + box.top - 210, scrollMs);
  box = await passageBox(page, from, to);
  await page.mouse.move(box.from.x, box.from.y);
  await page.mouse.down();
  const steps = Math.max(1, Math.round(dragMs / 33));
  for (let i = 1; i <= steps; i++) {
    const k = i / steps;
    await page.mouse.move(box.from.x + (box.to.x - box.from.x) * k, box.from.y + (box.to.y - box.from.y) * k);
    if (dragMs) await wait(dragMs / steps);
  }
  await page.mouse.up();
  const selected = await page.evaluate(() => getSelection().toString().replace(/\s+/g, " ").trim());
  if (selected !== box.text.replace(/\s+/g, " ").trim()) {
    throw new Error(`Selected the wrong text:\n  wanted: ${box.text}\n  got:    ${selected}`);
  }
}

// What saveFromTab does once Chrome has run the shortcut (everything goes to Unsorted here)
async function save(page, worker) {
  const payload = await page.evaluate(() => window.__locus.capture("passage"));
  // locusDebug is attached to the worker's global for the browser tests
  const item = await worker.evaluate((p) => globalThis.locusDebug.storeCapture(p), payload);
  await page.evaluate((o) => window.__locus.showSaved(o), { id: item.id, collectionName: "Unsorted", limited: false, kind: "passage" });
  return item;
}

async function click(page, locator, hoverMs = 450) {
  await locator.hover();
  await wait(hoverMs);
  await locator.click();
}

function ffmpeg(args) {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: "inherit" });
}

async function recordGif(tmp) {
  // Videos all come out the page's size, so the panel's gets grey padding that's cropped off below
  const PAGE = { width: 760, height: 700 };
  const PANEL = { width: 400, height: 700 };
  const { context, worker, extensionId } = await launch({ viewport: PAGE, recordVideo: { dir: tmp, size: PAGE } });

  // Each page's video starts when the page opens, so note when that was
  const opened = {};
  const page = await context.newPage();
  opened.page = Date.now();
  const panel = await context.newPage();
  opened.panel = Date.now();

  await openPanel(panel, extensionId, PANEL);
  await openArticle(page, DEMO.url);
  await panel.locator("input[type=search]").blur();
  await wait(1000);

  const start = Date.now();
  await wait(1300);
  await selectPassage(page, DEMO, { scrollMs: 700, dragMs: 1300 });
  await wait(700);
  await save(page, worker);
  await panel.getByText(DEMO.from).waitFor();
  await wait(2600);
  await click(panel, panel.locator(".row-body").first());
  await panel.getByRole("button", { name: "Open at passage" }).waitFor();
  await wait(3300);
  await click(panel, panel.getByRole("button", { name: "Copy with sources" }));
  const toast = await panel.locator(".toast").textContent();
  if (toast !== "Copied with its source") throw new Error(`Copy didn't work: ${toast}`);
  await wait(2600);
  const end = Date.now();

  const pageVideo = await page.video().path();
  const panelVideo = await panel.video().path();
  await context.close();

  // Page and panel side by side, lossless, then the GIF from that
  const seconds = (end - start) / 1000;
  const from = (t) => ((start - t) / 1000).toFixed(3);
  const composite = join(tmp, "composite.mkv");
  ffmpeg([
    "-ss", from(opened.page), "-t", seconds.toFixed(3), "-i", pageVideo,
    "-ss", from(opened.panel), "-t", seconds.toFixed(3), "-i", panelVideo,
    "-f", "lavfi", "-t", seconds.toFixed(3), "-i", `color=c=${DIVIDER}:s=1x${PAGE.height}:r=25`,
    "-filter_complex",
    [
      `[0:v]crop=${PAGE.width}:${PAGE.height}:0:0,format=bgr0,setsar=1[page]`,
      `[1:v]crop=${PANEL.width}:${PANEL.height}:0:0,format=bgr0,setsar=1[panel]`,
      `[2:v]format=bgr0,setsar=1[line]`,
      `[page][line][panel]hstack=inputs=3`,
    ].join(";"),
    "-c:v", "ffv1", composite,
  ]);
  const gif = resolve(docs, "demo.gif");
  makeGif(composite, gif);
  return { gif, seconds };
}

// Keeping the GIF small: the recorded video is a little noisy, so smooth that out over time and
// drop frames where nothing really changed, otherwise every frame gets stored in full.
// Locus's green dot and highlight yellow are too small to make it into the palette on their own,
// so they get two of the spare palette slots.
function makeGif(input, output) {
  const color = (slot, hex) => `drawbox=x=${slot % 16}:y=${Math.floor(slot / 16)}:w=1:h=1:color=0x${hex}:t=fill`;
  ffmpeg([
    "-i", input,
    "-filter_complex",
    [
      `hqdn3d=0:0:12:12,fps=${GIF_FPS},scale=${GIF_WIDTH}:-2:flags=lanczos,mpdecimate=hi=64*24:lo=64*12:frac=0.5,split[a][b]`,
      `[a]palettegen=max_colors=250:stats_mode=diff,${color(251, "187a63")},${color(252, "ffe08a")}[pal]`,
      `[b][pal]paletteuse=dither=none:diff_mode=rectangle`,
    ].join(";"),
    "-fps_mode", "vfr",
    output,
  ]);
}

async function takeScreenshots(tmp) {
  // 1280 x 800, the size the Chrome Web Store asks for
  const PAGE = { width: 879, height: 800 };
  const PANEL = { width: 400, height: 800 };
  const { context, worker, extensionId } = await launch({ viewport: PAGE });
  const panel = await context.newPage();
  await openPanel(panel, extensionId, PANEL);
  const page = await context.newPage();

  for (const p of [...MORE, DEMO]) {
    await openArticle(page, p.url);
    await selectPassage(page, p);
    await save(page, worker);
    await panel.getByText(p.from).first().waitFor();
    await wait(300);
  }
  const shot = async (name) => {
    await wait(400);
    await page.screenshot({ path: join(tmp, `${name}-page.png`) });
    await panel.screenshot({ path: join(tmp, `${name}-panel.png`) });
    ffmpeg([
      "-i", join(tmp, `${name}-page.png`),
      "-f", "lavfi", "-i", `color=c=${DIVIDER}:s=1x${PAGE.height}`,
      "-i", join(tmp, `${name}-panel.png`),
      "-filter_complex", "[0:v][1:v][2:v]hstack=inputs=3",
      "-frames:v", "1", resolve(docs, `${name}.png`),
    ]);
  };

  await shot("screenshot-list");
  // the saved card closes by itself after a few seconds
  await page.locator("#locus-saved-card").waitFor({ state: "detached", timeout: 15_000 });

  await panel.locator(".row-body", { hasText: DEMO.from }).click();
  await panel.getByRole("button", { name: "Open at passage" }).waitFor();
  await shot("screenshot-details");

  await panel.getByRole("button", { name: "Back" }).click();
  await panel.getByRole("checkbox").nth(0).check();
  await panel.getByRole("checkbox").nth(1).check();
  await panel.getByRole("button", { name: "Copy with sources" }).click();
  await panel.getByText("Copied 2 passages with sources").waitFor();
  await shot("screenshot-copy");

  await context.close();
}

await mkdir(docs, { recursive: true });
const tmp = await mkdtemp(join(tmpdir(), "locus-demo-"));
try {
  const r = await recordGif(tmp);
  const mb = (await stat(r.gif)).size / 1e6;
  console.log(`GIF: ${r.gif} (${r.seconds.toFixed(1)} s, ${mb.toFixed(2)} MB)`);
  if (mb > 8) console.warn("That's over 8 MB, which is slow to load in the README.");
  await takeScreenshots(tmp);
  console.log(`Screenshots: ${docs}`);
} finally {
  if (keep) console.log(`Raw files kept in ${tmp}`);
  else await rm(tmp, { recursive: true, force: true });
}
