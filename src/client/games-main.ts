import './styles/main.css';
import './styles/games.css';
import { createRenderer } from './tools/snake-render.ts';
import { mountSnakeTool } from './tools/snake.ts';

const gallery = document.querySelector<HTMLElement>('#game-gallery')!;
const workspace = document.querySelector<HTMLElement>('#game-workspace')!;
const controls = document.querySelector<HTMLElement>('#game-controls')!;
const output = document.querySelector<HTMLElement>('#game-output')!;
const cardRenderer = createRenderer(document.querySelector<HTMLCanvasElement>('#game-card-preview')!);
let cardFrame = 0;
function animateCard(now: number) {
  if (!gallery.hidden) cardRenderer.preview(0, now);
  cardFrame = requestAnimationFrame(animateCard);
}
if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) cardRenderer.preview(0, 0);
else cardFrame = requestAnimationFrame(animateCard);
window.addEventListener('pagehide', () => cancelAnimationFrame(cardFrame), { once: true });
let cleanup: (() => void) | undefined;
function route() {
  const open = location.hash === '#snakey';
  gallery.hidden = open;
  workspace.hidden = !open;
  if (open && !cleanup) cleanup = mountSnakeTool(controls, output);
  else if (!open && cleanup) { cleanup(); cleanup = undefined; controls.replaceChildren(); output.replaceChildren(); }
}
document.querySelector<HTMLButtonElement>('#play-snakey')!.onclick = () => { location.hash = 'snakey'; };
document.querySelector<HTMLButtonElement>('#game-back')!.onclick = () => { location.hash = ''; };
window.addEventListener('hashchange', route);
route();
if (window.parent !== window) {
  const report = () => window.parent.postMessage({ type: 'jae-games-resize', height: document.documentElement.scrollHeight }, 'https://justanother.engineer');
  new ResizeObserver(report).observe(document.body);
  window.addEventListener('resize', report);
  report();
}
