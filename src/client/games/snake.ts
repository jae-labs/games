import { arenaUrl, isRoom, ROOMS, type RoomId } from '../../shared/snake-rooms.ts';
import { createIntentSender } from './snake-intent.ts';
import { restoreFrame } from '../../shared/snake-frames.ts';
import { suits } from '../../shared/snake-styles.ts';
import { delta, emptyTimers, POWER_SECONDS, type Snake, POWERS, TICK_MS, type GameState, type Timers } from '../../shared/snake.ts';
import { BOT_LEVELS, type BotLevel, SnakeGame } from '../../shared/snake-engine.ts';
import { validateSnakeName } from '../../shared/snake-name.ts';
import { BACKGROUNDS, DEFAULT_BACKGROUND_ID, getBackground, type BackgroundId } from './snake-backgrounds.ts';
import { effects, createRenderer } from './snake-render.ts';
import { createSnakeAudio } from './snake-audio.ts';
import { createServerPicker, type ServerEntry } from './snake-servers.ts';
import { classifyLatency, SessionLatencyGuard, type LatencyStatus } from './snake-latency.ts';
import { createLeaderboardController } from './snake-leaderboard.ts';
import { createSnakeInput } from './snake-input.ts';

const BG_STORAGE_KEY = 'snakey-bg';
const BEST_STORAGE_KEY = 'snakey-best';
const CONNECT_TIMEOUT_MS = 5000;

function readSavedBackground(): BackgroundId {
  try {
    return getBackground(localStorage.getItem(BG_STORAGE_KEY)).id;
  } catch {
    return DEFAULT_BACKGROUND_ID;
  }
}

function saveBackground(id: BackgroundId) {
  try {
    localStorage.setItem(BG_STORAGE_KEY, id);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function readBestScore(): number {
  try {
    const raw = Number(localStorage.getItem(BEST_STORAGE_KEY));
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  } catch {
    return 0;
  }
}

function saveBestScore(score: number) {
  try {
    localStorage.setItem(BEST_STORAGE_KEY, String(Math.max(0, Math.floor(score))));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function mountSnakeGame(controls: HTMLElement, output: HTMLElement): () => void {
  let selectedBg: BackgroundId = readSavedBackground();
  const initialBg = getBackground(selectedBg);
  const audio = createSnakeAudio();

  controls.innerHTML = `
    <form id="snake-join" novalidate>
      <div class="snake-stage">
        <h2>Snakey</h2>
        <p>Eat dots. Grow big. Dodge snakes!</p>
        <div id="snake-lobby-best" class="snake-best-pill" hidden></div>
        <fieldset class="snake-look">
          <legend class="sr-only">Snake style</legend>
          <button type="button" aria-label="Previous style">‹</button>
          <canvas id="snake-preview" width="720" height="240" aria-label="Style preview"></canvas>
          <button type="button" aria-label="Next style">›</button>
          <output aria-live="polite"><strong></strong><span></span></output>
        </fieldset>
        <fieldset class="snake-bg-picker">
          <legend class="sr-only">Arena background</legend>
          <span class="snake-bg-label">Background · <b>${initialBg.name}</b></span>
          <div class="snake-bg-swatches">
            ${BACKGROUNDS.map(bg => `<button type="button" class="snake-bg-swatch" data-bg="${bg.id}" aria-label="${bg.name}" aria-pressed="${bg.id === selectedBg}" title="${bg.name}" style="--swatch:${bg.swatch};--accent:${bg.accent}"></button>`).join('')}
          </div>
        </fieldset>
      </div>
      <div class="snake-ready">
        <div class="snake-controls-bar">
          <div class="snake-ctrl-steer">
            <b>Steer</b>
            <span>Drag anywhere</span>
            <kbd>Arrows / WASD</kbd>
          </div>
          <div class="snake-ctrl-boost">
            <b>Boost</b>
            <span>Double-tap &amp; hold</span>
            <kbd>Click / Space</kbd>
          </div>
        </div>
        <div class="snake-options" role="group" aria-label="Game mode">
          <button type="button" id="snake-online-mode" aria-pressed="true">Online</button>
          <button type="button" id="snake-offline-mode" aria-pressed="false">Offline</button>
        </div>
        <label for="snake-name">Player name</label>
        <input id="snake-name" maxlength="20" pattern="[A-Za-z0-9]{1,20}" autocomplete="nickname" placeholder="Pick a name (no spaces)">
        <div id="snake-online-settings">
          <span id="snake-server-label" class="snake-field-label">Arena server</span>
          <button type="button" id="snake-server-btn" aria-labelledby="snake-server-label snake-server-btn" aria-haspopup="dialog">
            <span class="snake-server-btn-code"></span>
            <span class="snake-server-btn-main">
              <strong class="snake-server-btn-name"></strong>
              <small class="snake-server-btn-players"></small>
            </span>
            <span class="snake-server-btn-ping"></span>
            <span class="snake-server-chevron" aria-hidden="true">▾</span>
          </button>
          <div id="snake-latency-banner" class="snake-latency-banner" hidden role="status">
            <span id="snake-latency-text"></span>
            <button type="button" id="snake-switch-offline" class="snake-btn snake-btn-mint snake-btn-sm">PLAY OFFLINE</button>
          </div>
        </div>
        <div id="snake-bots" hidden>
          <span class="snake-field-label" id="snake-level-label">Bot difficulty</span>
          <div class="snake-options" role="group" aria-labelledby="snake-level-label">
            ${Object.keys(BOT_LEVELS).map(level => `<button type="button" data-level="${level}" aria-pressed="${level === 'medium'}">${level}</button>`).join('')}
          </div>
        </div>
        <button type="submit" class="snake-play snake-btn snake-btn-gold">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4Q5 1 8 3L21 11Q23 12 21 14L8 22Q5 24 5 20Z" fill="currentColor"/></svg>
          Play
        </button>
        <p id="snake-status" role="status"></p>
        <section id="snake-last-run" class="snake-last-run" hidden role="status" aria-live="polite" aria-label="Last run summary">
          <div class="snake-last-run-head">
            <strong id="snake-last-run-title">LAST RUN</strong>
            <span id="snake-last-run-badge" class="snake-alltime-badge"></span>
          </div>
          <div class="snake-last-run-body">
            <div class="snake-last-run-score">
              <span>Score</span>
              <strong id="snake-last-run-score">0</strong>
            </div>
            <div class="snake-last-run-meta">
              <span id="snake-last-run-best"></span>
              <span id="snake-last-run-rank"></span>
              <span id="snake-last-run-length"></span>
            </div>
          </div>
        </section>
        <div class="snake-links">
          <button type="button" aria-expanded="false" aria-controls="snake-instructions">Instructions</button>
          <button type="button" aria-expanded="false" aria-controls="snake-alltime-details">Ranking</button>
        </div>
        <section id="snake-alltime-details" class="snake-guide" hidden>
          <strong>All-time ranking</strong>
          <div class="snake-alltime-drawer">
            <ol id="snake-lobby-ranking" class="snake-alltime-list"></ol>
            <p id="snake-lobby-ranking-note" class="snake-alltime-note">Only online matches are saved.</p>
          </div>
        </section>
        <section id="snake-instructions" class="snake-guide" hidden>
          <div class="snake-quick-rules">
            <div class="snake-quick-rule">
              <span class="snake-rule-icon is-eat" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7" fill="currentColor"/></svg></span>
              <span><b>Eat dots</b> to grow big!</span>
            </div>
            <div class="snake-quick-rule">
              <span class="snake-rule-icon is-dodge" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 21 19H3Z" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/><path d="M12 10v4m0 3h.01" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></span>
              <span><b>Don't bump</b> other snakes!</span>
            </div>
            <div class="snake-quick-rule">
              <span class="snake-rule-icon is-bonus" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2.5 14.9 8.5l6.6.9-4.8 4.6 1.2 6.5L12 17.4 6.1 20.5l1.2-6.5L2.5 9.4l6.6-.9Z" fill="currentColor"/></svg></span>
              <span><b>Glowing drops</b> give 5x points!</span>
            </div>
          </div>
          <div>
            <div class="snake-power-grid">
              ${POWERS.map(kind => {
                const { name, colour, icon } = effects[kind];
                const hint = { vision: 'See far', shield: 'No crashes', giant: 'Grow huge', magnet: 'Pull dots', turbo: 'Super fast', mini: 'Get tiny', slow: 'Turtle speed' }[kind];
                return `<div class="snake-power-item"><span class="snake-power-badge" style="--orb:${colour}" aria-hidden="true"><svg viewBox="-18 -18 36 36"><path d="${icon}" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span><div><strong style="color:${colour}">${name}</strong><span>${hint} · ${POWER_SECONDS[kind]}s</span></div></div>`;
              }).join('')}
            </div>
            <div class="snake-rules">
              <p>Boost makes you fast, using a little tail.</p>
              <p>Walls wrap around! Pick the same server &amp; room to play with friends.</p>
            </div>
          </div>
        </section>
      </div>
    </form>
    <dialog id="snake-server-dialog" aria-label="Choose server">
      <div class="snake-server-modal">
        <div class="snake-server-modal-head">
          <h3>Choose server</h3>
          <div class="snake-server-modal-actions">
            <button type="button" id="snake-server-refresh" aria-label="Refresh servers" title="Refresh servers">↻</button>
            <button type="button" id="snake-server-close" aria-label="Close server picker" title="Close">×</button>
          </div>
        </div>
        <div class="snake-room-picker">
          <strong>Room</strong>
          <div class="snake-options" role="group" aria-label="Room">
            <button type="button" data-room="0" aria-pressed="true">Auto</button>
            ${ROOMS.map(id => `<button type="button" data-room="${id}" aria-label="Room ${id}" aria-pressed="false">${id}</button>`).join('')}
          </div>
          <small>Play with friends? Pick the same server &amp; room!</small>
        </div>
        <div class="snake-server-grid" role="group" aria-label="Available servers"></div>
      </div>
    </dialog>`;
  output.innerHTML = `
    <dialog id="snake-game" aria-label="Snakey">
      <div class="snake-viewport">
      <canvas id="snake-canvas" tabindex="0" aria-label="Snakey arena"></canvas>
      <div id="snake-loading" hidden>Getting ready…</div>
      <div class="snake-hud">
        <div class="snake-hud-actions">
          <button type="button" id="snake-leave" class="snake-btn snake-btn-berry snake-btn-sm">LEAVE ARENA</button>
          <button type="button" id="snake-mute" class="snake-btn snake-btn-mint snake-btn-sm snake-mute-btn" aria-label="Mute sound" aria-pressed="false" title="Toggle sound">
            <svg class="icon-sound-on" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a3.5 3.5 0 0 0-2-3.16v6.32a3.5 3.5 0 0 0 2-3.16zm-2-7.5v2.06a6 6 0 0 1 0 10.88v2.06a8 8 0 0 0 0-15z" fill="currentColor"/></svg>
            <svg class="icon-sound-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4zm12.6 3 2.7 2.7-1.4 1.4-2.7-2.7-2.7 2.7-1.4-1.4 2.7-2.7-2.7-2.7 1.4-1.4 2.7 2.7 2.7-2.7 1.4 1.4-2.7 2.7z" fill="currentColor"/></svg>
          </button>
          <button type="button" id="snake-music" class="snake-btn snake-btn-gold snake-btn-sm snake-mute-btn" aria-label="Mute music" aria-pressed="false" title="Toggle music">
            <svg class="icon-music-on" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" fill="currentColor"/></svg>
            <svg class="icon-music-off" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z" fill="currentColor" opacity="0.45"/><path d="M4 4l16 16" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>
          </button>
        </div>
        <div id="snake-stats"></div>
        <div id="snake-effects"></div>
        <span id="snake-connection" role="status"></span>
        <span id="snake-latency-hud" class="snake-latency-hud" hidden role="status"></span>
      </div>
      <aside class="snake-ranking" aria-label="Live arena ranking">
        <strong>LIVE RANKING</strong>
        <span id="snake-count" class="block"></span>
        <ol id="snake-leaderboard" class="mt-1"></ol>
      </aside>
      <div id="snake-stick" hidden><span></span></div>
      <div id="snake-end" hidden role="dialog" aria-labelledby="snake-end-headline">
        <div class="snake-end-card">
          <span class="snake-end-eyebrow">Game over</span>
          <span id="snake-end-ribbon" class="snake-end-ribbon" hidden></span>
          <strong id="snake-end-headline" class="snake-end-headline">Nice run!</strong>
          <div class="snake-score-hero">
            <span class="snake-score-label">Final score</span>
            <p id="snake-result" class="snake-score-value">0</p>
          </div>
          <div class="snake-end-stats">
            <div id="snake-end-best-chip" class="snake-end-chip snake-chip-best">
              <span>Best</span>
              <strong id="snake-end-best">0</strong>
            </div>
            <div class="snake-end-chip snake-chip-rank">
              <span>Rank</span>
              <strong id="snake-end-rank">—</strong>
            </div>
            <div class="snake-end-chip snake-chip-length">
              <span>Length</span>
              <strong id="snake-end-length">0</strong>
            </div>
          </div>
          <p id="snake-end-motivation" class="snake-end-motivation"></p>
          <section class="snake-alltime-box" aria-label="All-time ranking">
            <div class="snake-alltime-head">
              <strong>ALL-TIME TOP</strong>
              <span id="snake-alltime-status" class="snake-alltime-badge"></span>
            </div>
            <ol id="snake-alltime-board" class="snake-alltime-list"></ol>
            <p id="snake-alltime-note" class="snake-alltime-note" hidden></p>
          </section>
          <button type="button" id="snake-respawn" class="snake-btn snake-btn-gold snake-end-cta">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4Q5 1 8 3L21 11Q23 12 21 14L8 22Q5 24 5 20Z" fill="currentColor"/></svg>
            PLAY AGAIN
          </button>
        </div>
      </div>
      <div id="snake-disconnect" hidden role="alertdialog" aria-labelledby="snake-disconnect-title">
        <div class="snake-disconnect-card">
          <strong id="snake-disconnect-title">Disconnected</strong>
          <p id="snake-disconnect-msg">Check your signal, then try reconnecting or continue offline.</p>
          <div class="snake-disconnect-actions">
            <button type="button" id="snake-retry" class="snake-btn snake-btn-gold">RETRY</button>
            <button type="button" id="snake-offline" class="snake-btn snake-btn-mint">CONTINUE OFFLINE</button>
          </div>
        </div>
      </div>
      </div>
    </dialog>`;

  const form = controls.querySelector<HTMLFormElement>('#snake-join')!;
  const picker = form.querySelector<HTMLFieldSetElement>('.snake-look')!;
  const sample = picker.querySelector('canvas')!;
  const preview = createRenderer(sample);
  preview.setBackground(selectedBg);
  const [prev, next] = picker.querySelectorAll('button');
  let selected = 0;
  function choose(step: number) {
    selected = (selected + step + suits.length) % suits.length;
    const style = suits[selected];
    picker.style.setProperty('--suit', style.colour);
    picker.querySelector('strong')!.textContent = style.name;
    picker.querySelector('span')!.textContent = String(selected + 1).padStart(2, '0') + ' / ' + suits.length;
    preview.preview(selected, performance.now());
  }
  choose(0);
  prev.onclick = () => { audio.click(); choose(-1); };
  next.onclick = () => { audio.click(); choose(1); };
  picker.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    choose(event.key === 'ArrowLeft' ? -1 : 1);
  };
  let startX = 0;
  sample.onpointerdown = e => { startX = e.clientX; sample.setPointerCapture(e.pointerId); };
  sample.onpointerup = e => {
    if (Math.abs(e.clientX - startX) > 28) choose(e.clientX < startX ? 1 : -1);
  };

  const name = controls.querySelector<HTMLInputElement>('#snake-name')!;
  const status = controls.querySelector<HTMLElement>('#snake-status')!;
  const bgLabelName = controls.querySelector<HTMLElement>('.snake-bg-label b')!;
  const bgButtons = [...controls.querySelectorAll<HTMLButtonElement>('.snake-bg-swatch')];
  const leave = output.querySelector<HTMLButtonElement>('#snake-leave')!;
  const muteBtn = output.querySelector<HTMLButtonElement>('#snake-mute')!;
  const musicBtn = output.querySelector<HTMLButtonElement>('#snake-music')!;
  const canvas = output.querySelector<HTMLCanvasElement>('#snake-canvas')!;
  const render = createRenderer(
    canvas,
    () => playMode === 'online' && alive ? input.getAngle() : undefined,
  );
  render.setBackground(selectedBg);
  const game = output.querySelector<HTMLDialogElement>('#snake-game')!;
  const viewport = game.querySelector<HTMLElement>('.snake-viewport')!;
  const board = output.querySelector<HTMLOListElement>('#snake-leaderboard')!;
  const count = output.querySelector<HTMLElement>('#snake-count')!;
  const timers = output.querySelector<HTMLElement>('#snake-effects')!;
  const badges = POWERS.map(kind => {
    const badge = document.createElement('div');
    badge.style.color = effects[kind].colour;
    badge.hidden = true;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '-17 -17 34 34');
    svg.setAttribute('aria-hidden', 'true');
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', effects[kind].icon);
    pathEl.setAttribute('fill', 'none');
    pathEl.setAttribute('stroke', 'currentColor');
    pathEl.setAttribute('stroke-width', '2.8');
    pathEl.setAttribute('stroke-linecap', 'round');
    pathEl.setAttribute('stroke-linejoin', 'round');
    svg.append(pathEl);
    const labelSpan = document.createElement('span');
    badge.append(svg, labelSpan);
    timers.append(badge);
    return { badge, labelSpan, kind };
  });
  const spawnBadge = document.createElement('div');
  spawnBadge.style.color = '#79f8ff';
  spawnBadge.hidden = true;
  timers.append(spawnBadge);
  const stats = output.querySelector<HTMLElement>('#snake-stats')!;
  const loading = output.querySelector<HTMLElement>('#snake-loading')!;
  const connection = output.querySelector<HTMLElement>('#snake-connection')!;
  const lobbyBest = controls.querySelector<HTMLElement>('#snake-lobby-best')!;
  const lastRunEl = controls.querySelector<HTMLElement>('#snake-last-run')!;
  const lastRunTitle = controls.querySelector<HTMLElement>('#snake-last-run-title')!;
  const lastRunBadge = controls.querySelector<HTMLElement>('#snake-last-run-badge')!;
  const lastRunScoreEl = controls.querySelector<HTMLElement>('#snake-last-run-score')!;
  const lastRunBestEl = controls.querySelector<HTMLElement>('#snake-last-run-best')!;
  const lastRunRankEl = controls.querySelector<HTMLElement>('#snake-last-run-rank')!;
  const lastRunLengthEl = controls.querySelector<HTMLElement>('#snake-last-run-length')!;
  const end = output.querySelector<HTMLElement>('#snake-end')!;
  const endCard = end.querySelector<HTMLElement>('.snake-end-card')!;
  const endRibbon = output.querySelector<HTMLElement>('#snake-end-ribbon')!;
  const endHeadline = output.querySelector<HTMLElement>('#snake-end-headline')!;
  const result = output.querySelector<HTMLElement>('#snake-result')!;
  const endBestChip = output.querySelector<HTMLElement>('#snake-end-best-chip')!;
  const endBest = output.querySelector<HTMLElement>('#snake-end-best')!;
  const endRank = output.querySelector<HTMLElement>('#snake-end-rank')!;
  const endLength = output.querySelector<HTMLElement>('#snake-end-length')!;
  const endMotivation = output.querySelector<HTMLElement>('#snake-end-motivation')!;
  const respawn = output.querySelector<HTMLButtonElement>('#snake-respawn')!;
  const disconnectEl = output.querySelector<HTMLElement>('#snake-disconnect')!;
  const disconnectTitle = output.querySelector<HTMLElement>('#snake-disconnect-title')!;
  const disconnectMsg = output.querySelector<HTMLElement>('#snake-disconnect-msg')!;
  const retryBtn = output.querySelector<HTMLButtonElement>('#snake-retry')!;
  const offlineBtn = output.querySelector<HTMLButtonElement>('#snake-offline')!;
  const stick = output.querySelector<HTMLElement>('#snake-stick')!;
  const knob = stick.querySelector('span')!;

  let socket: WebSocket | null = null;
  let playerId = '', nickname = '', lastRanking = '';
  let offlineTimer = 0, connectTimeout = 0;
  let alive = false;
  let prevScore = 0;
  let prevPowers: Timers = emptyTimers();
  let prevAliveIds = new Set<string>();
  let recordFanfareTimer = 0;
  let bestScore = readBestScore();
  let runScore = 0, runRank = 0, runTotal = 0, runLength = 0, bestRankInRun = Infinity;
  let hadRun = false;
  let lastRunWasNewBest = false;
  let celebratedDeath = false;
  let playMode: 'idle' | 'connecting' | 'online' | 'offline' | 'disconnected' = 'idle';
  let hasJoinedOnline = false;
  let lastOnlinePlayer: Snake | null = null;
  let offlineGame: SnakeGame | null = null;

  const syncMuteUi = () => {
    const muted = audio.isMuted();
    muteBtn.setAttribute('aria-pressed', String(muted));
    muteBtn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
  };
  const syncMusicUi = () => {
    const musicMuted = audio.isMusicMuted();
    musicBtn.setAttribute('aria-pressed', String(musicMuted));
    musicBtn.setAttribute('aria-label', musicMuted ? 'Unmute music' : 'Mute music');
  };
  syncMuteUi();
  syncMusicUi();
  muteBtn.onclick = () => {
    audio.toggleMute();
    syncMuteUi();
    if (!audio.isMuted()) audio.click();
  };
  musicBtn.onclick = () => {
    audio.toggleMusicMute();
    syncMusicUi();
    if (!audio.isMusicMuted() && !audio.isMuted()) audio.click();
  };

  function applyBackground(id: BackgroundId) {
    selectedBg = getBackground(id).id;
    const bg = getBackground(selectedBg);
    bgLabelName.textContent = bg.name;
    for (const btn of bgButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.bg === selectedBg));
    }
    preview.setBackground(selectedBg);
    render.setBackground(selectedBg);
    saveBackground(selectedBg);
    preview.preview(selected, performance.now());
  }
  for (const btn of bgButtons) {
    btn.onclick = () => { audio.click(); applyBackground(getBackground(btn.dataset.bg).id); };
  }

  const rankingPanel = controls.querySelector<HTMLElement>('#snake-alltime-details')!;
  const offlineMode = controls.querySelector<HTMLButtonElement>('#snake-offline-mode')!;
  const onlineMode = controls.querySelector<HTMLButtonElement>('#snake-online-mode')!;
  const botSettings = controls.querySelector<HTMLElement>('#snake-bots')!;
  const onlineSettings = controls.querySelector<HTMLElement>('#snake-online-settings')!;
  const latencyBanner = controls.querySelector<HTMLElement>('#snake-latency-banner')!;
  const latencyText = controls.querySelector<HTMLElement>('#snake-latency-text')!;
  const switchOfflineBtn = controls.querySelector<HTMLButtonElement>('#snake-switch-offline')!;
  const latencyHud = output.querySelector<HTMLElement>('#snake-latency-hud')!;
  const latencyGuard = new SessionLatencyGuard();
  let latencyTimer = 0;
  let difficulty: BotLevel = 'medium';
  let requestedRoom: RoomId | null = null;
  let joinedRoom: RoomId | null = null;

  function syncLatencyBanner(server: ServerEntry) {
    latencyBanner.classList.remove('is-warn', 'is-blocked');
    if (!botSettings.hidden) {
      latencyBanner.hidden = true;
      return;
    }
    const level = classifyLatency(server.latency);
    if (level === 'block') {
      latencyBanner.classList.add('is-blocked');
      latencyText.textContent = 'Wi-Fi is too slow for Online! Pick a closer server or tap Play Offline.';
      switchOfflineBtn.hidden = false;
      latencyBanner.hidden = false;
    } else if (level === 'warn') {
      latencyBanner.classList.add('is-warn');
      latencyText.textContent = 'Slow Wi-Fi! Online may feel bumpy. Offline is super smooth!';
      switchOfflineBtn.hidden = false;
      latencyBanner.hidden = false;
    } else {
      latencyBanner.hidden = true;
    }
  }

  const roomButtons = controls.querySelectorAll<HTMLButtonElement>('[data-room]');
  for (const button of roomButtons) {
    button.onclick = () => {
      const value = Number(button.dataset.room);
      requestedRoom = isRoom(value) ? value : null;
      serverPicker.render();
      for (const option of roomButtons) option.setAttribute('aria-pressed', String(option === button));
      controls.querySelector('#snake-server-label')!.textContent = requestedRoom ? `Arena server · Room ${requestedRoom}` : 'Arena server';
    };
  }
  const serverPicker = createServerPicker({
    room: () => requestedRoom,
    serverBtn: controls.querySelector<HTMLButtonElement>('#snake-server-btn')!,
    serverDialog: controls.querySelector<HTMLDialogElement>('#snake-server-dialog')!,
    serverGrid: controls.querySelector<HTMLElement>('.snake-server-grid')!,
    serverRefresh: controls.querySelector<HTMLButtonElement>('#snake-server-refresh')!,
    serverClose: controls.querySelector<HTMLButtonElement>('#snake-server-close')!,
    onServerChange: server => {
      syncLatencyBanner(server);
      if (!rankingPanel.hidden) void leaderboard.refresh();
    },
  });
  syncLatencyBanner(serverPicker.activeServer());

  const leaderboard = createLeaderboardController({
    lobbyList: controls.querySelector<HTMLOListElement>('#snake-lobby-ranking')!,
    lobbyNote: controls.querySelector<HTMLElement>('#snake-lobby-ranking-note')!,
    endList: output.querySelector<HTMLOListElement>('#snake-alltime-board')!,
    endStatus: output.querySelector<HTMLElement>('#snake-alltime-status')!,
    endNote: output.querySelector<HTMLElement>('#snake-alltime-note')!,
    getServer: () => serverPicker.activeServer(),
    getLobbyName: () => name.value,
    getActiveNickname: () => nickname,
    getPlayMode: () => playMode,
  });
  const links = controls.querySelectorAll<HTMLButtonElement>('.snake-links button');
  function showPanel(id?: string) {
    leaderboard.clearPendingRefresh();
    for (const link of links) {
      const panel = controls.querySelector<HTMLElement>('#' + link.getAttribute('aria-controls'))!;
      panel.hidden = panel.id !== id;
      link.setAttribute('aria-expanded', String(!panel.hidden));
    }
    if (!rankingPanel.hidden) {
      if (botSettings.hidden) void leaderboard.refresh();
      else leaderboard.showLocal(bestScore);
    }
  }
  for (const link of links) {
    link.onclick = () => showPanel(link.getAttribute('aria-expanded') === 'true' ? undefined : link.getAttribute('aria-controls')!);
  }
  function selectMode(offline: boolean) {
    onlineSettings.hidden = offline;
    botSettings.hidden = !offline;
    onlineMode.setAttribute('aria-pressed', String(!offline));
    offlineMode.setAttribute('aria-pressed', String(offline));
    showPanel();
    serverPicker.cancel();
    syncLatencyBanner(serverPicker.activeServer());
  }
  switchOfflineBtn.onclick = () => {
    audio.click();
    status.textContent = '';
    selectMode(true);
  };
  onlineMode.onclick = () => selectMode(false);
  offlineMode.onclick = () => selectMode(true);
  const levels = botSettings.querySelectorAll<HTMLButtonElement>('[data-level]');
  for (const button of levels) {
    button.onclick = () => {
      difficulty = button.dataset.level as BotLevel;
      for (const item of levels) item.setAttribute('aria-pressed', String(item === button));
    };
  }

  const triggerRespawn = () => {
    leaderboard.clearPendingRefresh();
    audio.unlock();
    audio.click();
    if (playMode === 'offline' && offlineGame) {
      offlineGame.respawn(playerId);
      update(offlineGame.snapshot());
      return;
    }
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'respawn' }));
  };

  const sender = createIntentSender(
    () => playMode === 'online' && alive && socket?.readyState === WebSocket.OPEN ? socket : null,
  );
  const input = createSnakeInput({
    game,
    canvas,
    stick,
    knob,
    leaveButton: leave,
    isAlive: () => alive,
    isGameOverVisible: () => !end.hidden,
    onExit: () => exit(true),
    onRespawn: triggerRespawn,
    onUserGesture: () => audio.unlock(),
    onIntent: () => sender.turn(input.getAngle(), input.isBoosting()),
  });

  // Pages embeds the entire document beneath a fixed 64px navigation bar.
  const observer = window.parent === window ? null : new IntersectionObserver(([entry]) => {
    const { top, height } = entry.intersectionRect;
    if (!height) return;
    const inset = top > 0 ? 64 : 0;
    viewport.style.top = top + inset + 'px';
    viewport.style.height = Math.max(1, height - inset) + 'px';
  }, { threshold: Array.from({ length: 101 }, (_, i) => i / 100) });
  const animation = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 :
    window.setInterval(() => { if (!game.open && !document.hidden) preview.preview(selected, performance.now()); }, 40);

  function renderLobbyBest() {
    if (bestScore > 0) {
      lobbyBest.textContent = `BEST · ${bestScore}`;
      lobbyBest.hidden = false;
    } else {
      lobbyBest.hidden = true;
    }
  }
  renderLobbyBest();

  function commitBestScore(score: number): { isNewBest: boolean; prevBest: number } {
    const prevBest = bestScore;
    const isNewBest = score > prevBest && score > 0;
    if (isNewBest) {
      bestScore = score;
      saveBestScore(bestScore);
      renderLobbyBest();
    }
    return { isNewBest, prevBest };
  }

  function renderLastRunSummary(summary: {
    score: number;
    rank: number;
    total: number;
    length: number;
    isNewBest: boolean;
    wasOnline: boolean;
  }) {
    lastRunEl.classList.toggle('is-record', summary.isNewBest);
    lastRunTitle.textContent = summary.isNewBest ? 'NEW HIGH SCORE!' : 'LAST RUN';
    lastRunScoreEl.textContent = String(summary.score);
    lastRunBestEl.textContent = `Best ${bestScore}`;
    lastRunRankEl.textContent = summary.rank > 0 ? `Rank #${summary.rank}/${summary.total}` : '';
    lastRunRankEl.hidden = summary.rank <= 0;
    lastRunLengthEl.textContent = summary.length > 0 ? `Length ${summary.length}` : '';
    lastRunLengthEl.hidden = summary.length <= 0;
    lastRunBadge.classList.remove('is-online', 'is-offline');
    if (summary.wasOnline && summary.score > 0) {
      lastRunBadge.textContent = `${serverPicker.activeServer().code} · Online`;
      lastRunBadge.classList.add('is-online');
    } else if (summary.wasOnline) {
      lastRunBadge.textContent = 'Score 0 · Not saved';
    } else {
      lastRunBadge.textContent = 'Offline · Local best';
      lastRunBadge.classList.add('is-offline');
    }
    lastRunEl.hidden = false;
  }

  function renderGameOverCelebration(me: Snake) {
    const { isNewBest, prevBest } = commitBestScore(me.score);
    lastRunWasNewBest = isNewBest;
    audio.stopMusic();
    audio.death();
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    if (isNewBest) {
      recordFanfareTimer = window.setTimeout(() => {
        recordFanfareTimer = 0;
        audio.record();
      }, 280);
    }
    result.textContent = String(me.score);
    endBest.textContent = String(bestScore);
    endRank.textContent = runRank > 0 ? `#${runRank} / ${runTotal}` : '—';
    endLength.textContent = String(runLength || me.length || me.body.length);
    endCard.classList.toggle('is-record', isNewBest);
    endBestChip.classList.toggle('is-record', isNewBest);

    if (isNewBest) {
      endRibbon.textContent = 'NEW HIGH SCORE!';
      endRibbon.hidden = false;
      endHeadline.textContent = 'AWESOME!';
      endMotivation.textContent = prevBest > 0
        ? `You beat ${prevBest}! New high score!`
        : 'First high score! Keep going!';
    } else if (bestRankInRun === 1 && me.score >= 10) {
      endRibbon.textContent = 'ARENA #1!';
      endRibbon.hidden = false;
      endHeadline.textContent = 'KING SNAKE!';
      endMotivation.textContent = 'You hit #1! Ready for round 2?';
    } else if (bestScore > 0 && me.score > 0 && me.score >= Math.ceil(bestScore * 0.75)) {
      endRibbon.hidden = true;
      endHeadline.textContent = 'SO CLOSE!';
      endMotivation.textContent = `Only ${bestScore - me.score} away from your best!`;
    } else if (me.score >= 40) {
      endRibbon.hidden = true;
      endHeadline.textContent = 'GREAT RUN!';
      endMotivation.textContent = bestScore > me.score
        ? `Awesome run! Beat ${bestScore} next!`
        : 'Huge snake! Go even bigger!';
    } else {
      endRibbon.hidden = true;
      endHeadline.textContent = 'NICE TRY!';
      endMotivation.textContent = bestScore > me.score
        ? `Beat ${bestScore} next round!`
        : 'Grab glowing drops for 5x points!';
    }
    leaderboard.showResults();
  }

  function setConnectionBadge(state: 'idle' | 'connecting' | 'retrying' | 'online' | 'offline' | 'disconnected') {
    loading.hidden = state !== 'connecting';
    connection.classList.remove('is-online', 'is-offline', 'is-disconnected');
    switch (state) {
      case 'idle': connection.textContent = ''; break;
      case 'connecting': connection.textContent = 'Connecting…'; break;
      case 'retrying': connection.textContent = 'Retrying…'; break;
      case 'online': connection.textContent = joinedRoom ? `Playing online · Room ${joinedRoom}` : 'Playing online'; connection.classList.add('is-online'); break;
      case 'offline': connection.textContent = 'Playing offline · ' + difficulty; connection.classList.add('is-offline'); break;
      case 'disconnected': connection.textContent = 'Disconnected'; connection.classList.add('is-disconnected'); break;
    }
  }

  function update(state: GameState) {
    const me = state.players.find(p => p.id === playerId);
    if (!me) return;
    hadRun = true;
    runScore = me.score;
    if (playMode === 'online' && !me.alive) lastOnlinePlayer = null;
    if (playMode === 'online' && me.alive) lastOnlinePlayer = me;
    const ranked = state.players.filter(p => p.alive).sort((a, b) => b.score - a.score);
    const wasAlive = alive;
    if (alive !== me.alive) {
      alive = false;
      sender.reset();
      input.reset();
      input.setAngle(me.angle);
      alive = me.alive;
      if (alive) {
        clearTimeout(recordFanfareTimer);
        recordFanfareTimer = 0;
        audio.startMusic();
        leaderboard.clearPendingRefresh();
        runScore = me.score;
        runRank = 0;
        runTotal = 0;
        runLength = me.length ?? me.body.length;
        bestRankInRun = Infinity;
        prevScore = me.score;
        prevPowers = { ...(me.powers ?? emptyTimers()) };
        lastRunWasNewBest = false;
        celebratedDeath = false;
        canvas.focus();
      }
    }
    if (me.alive && wasAlive) {
      if (me.score > prevScore) audio.eat(me.score - prevScore);
      const gained = POWERS.find(kind => (me.powers?.[kind] ?? 0) > (prevPowers[kind] ?? 0));
      if (gained) audio.powerup(gained);
      for (const other of state.players) {
        if (other.id === playerId || other.alive || !prevAliveIds.has(other.id)) continue;
        const oHead = other.body[0];
        const mHead = me.body[0];
        if (!oHead || !mHead) continue;
        const dist = Math.hypot(delta(oHead[0] - mHead[0]), delta(oHead[1] - mHead[1]));
        if (dist < 650) {
          audio.blast(Math.max(0.2, 0.7 * (1 - dist / 650)));
          break;
        }
      }
      prevScore = me.score;
      prevPowers = { ...(me.powers ?? emptyTimers()) };
    }
    prevAliveIds = new Set(state.players.filter(p => p.alive).map(p => p.id));
    if (me.alive) {
      runRank = ranked.indexOf(me) + 1;
      runTotal = ranked.length;
      runLength = me.length ?? me.body.length;
      if (me.score >= 10 && runRank > 0 && runRank < bestRankInRun) bestRankInRun = runRank;
      end.hidden = true;
    } else if (disconnectEl.hidden) {
      if (!celebratedDeath) {
        celebratedDeath = true;
        renderGameOverCelebration(me);
        end.hidden = false;
        respawn.focus();
      } else {
        end.hidden = false;
      }
    } else {
      end.hidden = true;
    }
    if (input.hasOrigin()) stick.classList.toggle('boosting', Boolean(me.boosting || input.isBoosting()));
    const humans = state.players.filter(p => !p.bot).length;
    const bots = state.players.length - humans;
    stats.textContent = alive ? `Score ${me.score} · Rank ${ranked.indexOf(me) + 1}/${ranked.length}\nLength ${me.length ?? me.body.length}` : `Score ${me.score}`;
    stats.style.color = me.colour;
    for (const { badge, labelSpan, kind } of badges) {
      const remaining = alive && me.powers?.[kind];
      const label = remaining ? `${effects[kind].name} ${Math.ceil(remaining * TICK_MS / 1000)}s` : '';
      if (labelSpan.textContent !== label) labelSpan.textContent = label;
      badge.hidden = !label;
    }
    const spawnRemaining = alive ? (me.spawning ?? 0) : 0;
    const spawnLabel = spawnRemaining > 0 ? `Safe ${Math.ceil(spawnRemaining * TICK_MS / 1000)}s` : '';
    if (spawnBadge.textContent !== spawnLabel) spawnBadge.textContent = spawnLabel;
    spawnBadge.hidden = !spawnLabel;
    render.update(state, playerId, playMode === 'online');
    const boardPlayers = state.players
      .filter(p => p.alive || p.id === playerId)
      .sort((a, b) => b.score - a.score || Number(b.alive) - Number(a.alive));
    const top = boardPlayers.slice(0, 5);
    if (!top.includes(me)) top.push(me);
    const ranking = JSON.stringify(top.map(p => [p.id, p.score, boardPlayers.indexOf(p), p === me]));
    count.textContent = `${humans} ${humans === 1 ? 'player' : 'players'} · ${bots} ${bots === 1 ? 'bot' : 'bots'}`;
    if (ranking === lastRanking) return;
    lastRanking = ranking;
    board.replaceChildren();
    for (const p of top) {
      const row = document.createElement('li');
      const label = document.createElement('span');
      label.className = 'truncate';
      label.textContent = p.name + (p.bot ? ' [BOT]' : p.id === playerId ? ' (you)' : '');
      label.style.color = p.colour;
      const position = document.createElement('small');
      position.textContent = String(boardPlayers.indexOf(p) + 1).padStart(2, '0');
      row.classList.toggle('self', p === me);
      row.append(position, label, String(p.score));
      board.append(row);
    }
  }

  function showDisconnect(isRetry: boolean, closeReason = '') {
    clearInterval(latencyTimer);
    latencyTimer = 0;
    latencyHud.hidden = true;
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    prevAliveIds.clear();
    audio.stopMusic();
    sender.reset();
    leaderboard.clearPendingRefresh();
    playMode = 'disconnected';
    alive = false;
    input.reset();
    end.hidden = true;
    setConnectionBadge('disconnected');
    retryBtn.disabled = false;
    retryBtn.textContent = 'RETRY';
    const lowerReason = closeReason.toLowerCase();
    if (lowerReason.includes('high latency')) {
      disconnectTitle.textContent = 'Wi-Fi Too Slow!';
      disconnectMsg.textContent = hasJoinedOnline
        ? 'Online got too bumpy. Tap Continue Offline to keep playing!'
        : 'Online is too bumpy. Tap Play Offline for smooth play!';
      offlineBtn.textContent = hasJoinedOnline ? 'CONTINUE OFFLINE' : 'PLAY OFFLINE';
    } else if (lowerReason.includes('inactivity') || lowerReason.includes('game over') || lowerReason.includes('timed out')) {
      disconnectTitle.textContent = 'Session Timed Out';
      disconnectMsg.textContent = lowerReason.includes('inactivity')
        ? 'Paused for inactivity. Tap Retry to jump back in, or play offline!'
        : 'Time ran out on the score screen. Tap Retry or play offline!';
      offlineBtn.textContent = 'PLAY OFFLINE';
    } else if (isRetry) {
      disconnectTitle.textContent = 'Still Disconnected';
      disconnectMsg.textContent = 'The server is still unreachable. Play offline for instant fun!';
      offlineBtn.textContent = 'PLAY OFFLINE';
    } else if (hasJoinedOnline) {
      disconnectTitle.textContent = 'Disconnected';
      disconnectMsg.textContent = 'Oops! Lost Wi-Fi. Check your signal, or keep playing offline!';
      offlineBtn.textContent = 'CONTINUE OFFLINE';
    } else {
      disconnectTitle.textContent = 'Disconnected';
      disconnectMsg.textContent = 'Oops! Could not connect. Check your signal, or play offline!';
      offlineBtn.textContent = 'PLAY OFFLINE';
    }
    disconnectEl.hidden = false;
  }

  function startOffline() {
    clearTimeout(connectTimeout);
    connectTimeout = 0;
    clearInterval(latencyTimer);
    latencyTimer = 0;
    latencyHud.hidden = true;
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    prevAliveIds.clear();
    latencyGuard.reset();
    sender.reset();
    clearInterval(offlineTimer);
    const current = socket;
    socket = null;
    current?.close();
    leaderboard.clearPendingRefresh();

    playMode = 'offline';
    disconnectEl.hidden = true;
    end.hidden = true;
    celebratedDeath = false;
    lastRanking = '';
    setConnectionBadge('offline');

    const localGame = new SnakeGame(Math.random, undefined, difficulty);
    offlineGame = localGame;
    playerId = 'local-player';
    const restored = lastOnlinePlayer ? localGame.continueOffline(playerId, lastOnlinePlayer) : false;
    if (!restored) localGame.join(playerId, nickname, false, selected);
    localGame.addBots();
    update(localGame.snapshot());

    offlineTimer = window.setInterval(() => {
      if (!offlineGame || playMode !== 'offline' || !alive || document.hidden) return;
      offlineGame.turn(playerId, input.getAngle(), input.isBoosting());
      offlineGame.tick();
      update(offlineGame.snapshot());
    }, TICK_MS);
  }

  function exit(showSummary = true) {
    const shouldSummarize = showSummary && hadRun;
    const wasOnline = playMode === 'online' || (playMode === 'disconnected' && hasJoinedOnline);
    const finalScore = runScore;
    const finalRank = runRank;
    const finalTotal = runTotal;
    const finalLength = runLength;
    let isNewBest = lastRunWasNewBest;
    const alreadyCelebrated = celebratedDeath;

    clearTimeout(connectTimeout);
    connectTimeout = 0;
    clearInterval(latencyTimer);
    latencyTimer = 0;
    latencyHud.hidden = true;
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    prevAliveIds.clear();
    audio.stopMusic();
    latencyGuard.reset();
    sender.reset();
    clearInterval(offlineTimer);
    offlineTimer = 0;
    const current = socket;
    socket = null;
    if (wasOnline && current?.readyState === WebSocket.OPEN && finalScore > 0) {
      try {
        current.send(JSON.stringify({ type: 'leave' }));
      } catch {
        // Ignore send failures on already-closing sockets; server close hook also persists.
      }
    }
    current?.close();
    if (shouldSummarize) {
      if (!alreadyCelebrated) {
        const { isNewBest: beatBest } = commitBestScore(finalScore);
        if (beatBest) {
          isNewBest = true;
          audio.record();
        }
      }
      renderLastRunSummary({
        score: finalScore,
        rank: finalRank,
        total: finalTotal,
        length: finalLength,
        isNewBest,
        wasOnline,
      });
    }
    offlineGame = null;
    lastOnlinePlayer = null;
    hasJoinedOnline = false;
    playMode = 'idle';
    nickname = playerId = lastRanking = '';
    alive = false;
    prevScore = 0;
    prevPowers = emptyTimers();
    runScore = runRank = runTotal = runLength = 0;
    hadRun = false;
    lastRunWasNewBest = false;
    bestRankInRun = Infinity;
    celebratedDeath = false;
    input.reset();
    render.stop();
    observer?.disconnect();
    serverPicker.close();
    game.close();
    name.disabled = form.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled = false;
    serverPicker.setDisabled(false);
    board.replaceChildren();
    for (const { badge, labelSpan } of badges) {
      labelSpan.textContent = '';
      badge.hidden = true;
    }
    spawnBadge.textContent = '';
    spawnBadge.hidden = true;
    setConnectionBadge('idle');
    renderLobbyBest();
    leaderboard.clearPendingRefresh();
    stats.textContent = count.textContent = '';
    retryBtn.disabled = false;
    retryBtn.textContent = 'RETRY';
    disconnectEl.hidden = true;
    end.hidden = true;
  }

  function connect(isRetry = false) {
    clearTimeout(connectTimeout);
    connectTimeout = 0;
    clearInterval(latencyTimer);
    latencyTimer = 0;
    latencyHud.hidden = true;
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    prevAliveIds.clear();
    latencyGuard.reset();
    clearInterval(offlineTimer);
    offlineTimer = 0;
    offlineGame = null;
    lastRanking = '';
    const previousSocket = socket;
    socket = null;
    previousSocket?.close();

    playMode = 'connecting';
    setConnectionBadge(isRetry ? 'retrying' : 'connecting');
    retryBtn.disabled = true;
    retryBtn.textContent = 'RETRYING…';

    const room = isRetry ? joinedRoom ?? requestedRoom : requestedRoom;
    if (!isRetry) joinedRoom = null;
    const url = arenaUrl(serverPicker.activeServer().url, room);
    let current: WebSocket;
    try {
      current = new WebSocket(url);
    } catch {
      showDisconnect(isRetry);
      return;
    }
    socket = current;
    let previous: GameState | undefined;
    let joinedThisSocket = false;
    let joinSentAt = 0;
    const handleLatencyStatus = (level: LatencyStatus) => {
      if (socket !== current) return;
      if (level === 'block') {
        clearInterval(latencyTimer);
        latencyTimer = 0;
        latencyHud.hidden = true;
        current.close(1000, 'High latency');
      } else if (level === 'warn') {
        latencyHud.textContent = 'Slow Wi-Fi!';
        latencyHud.hidden = false;
      } else {
        latencyHud.hidden = true;
      }
    };
    connectTimeout = window.setTimeout(() => {
      if (socket === current && !previous) current.close();
    }, CONNECT_TIMEOUT_MS);

    current.onopen = () => {
      if (socket !== current) return;
      joinSentAt = performance.now();
      current.send(JSON.stringify({ type: 'join', compact: true, name: nickname, look: selected }));
      latencyTimer = window.setInterval(() => {
        if (socket !== current || playMode !== 'online') return;
        handleLatencyStatus(latencyGuard.checkStall(performance.now()));
      }, 1000);
    };
    current.onmessage = event => {
      if (socket !== current) return;
      let data;
      try { data = JSON.parse(String(event.data)); } catch { return; }
      if (data.type === 'joined') {
        if (room !== null && data.room !== room) {
          exit(false);
          status.textContent = 'That room is busy! Try Auto or another server.';
          return;
        }
        joinedRoom = isRoom(data.room) ? data.room : null;
        joinedThisSocket = true;
        playerId = data.id;
        const now = performance.now();
        handleLatencyStatus(latencyGuard.recordJoin(now - joinSentAt, now));
      } else if (data.type === 'state' && joinedThisSocket) {
        if (!previous) {
          if (!data.food || !data.players.some((p: Snake) => p.id === playerId)) return;
          clearTimeout(connectTimeout);
          connectTimeout = 0;
          lastOnlinePlayer = null;
          hasJoinedOnline = true;
          playMode = 'online';
          disconnectEl.hidden = true;
          retryBtn.disabled = false;
          retryBtn.textContent = 'RETRY';
          setConnectionBadge('online');
        }
        handleLatencyStatus(latencyGuard.recordPacket(performance.now()));
        if (socket !== current) return;
        previous = restoreFrame(data, previous);
        update(previous);
      } else if (data.type === 'error') {
        exit(false);
        status.textContent = data.message;
      }
    };
    current.onclose = event => {
      if (socket !== current || playMode === 'offline' || playMode === 'idle') return;
      clearTimeout(connectTimeout);
      connectTimeout = 0;
      clearInterval(latencyTimer);
      latencyTimer = 0;
      latencyHud.hidden = true;
      socket = null;
      showDisconnect(isRetry, typeof event?.reason === 'string' ? event.reason : '');
    };
  }

  function handleBrowserOffline() {
    if ((playMode === 'online' || playMode === 'connecting') && socket) {
      socket.close();
    }
  }

  name.addEventListener('input', () => {
    if (status.textContent) status.textContent = '';
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (playMode !== 'idle') return;
    audio.unlock();
    audio.click();
    if (!name.value.trim()) {
      nickname = 'Guest' + Math.floor(1000 + Math.random() * 9000);
    } else {
      const validated = validateSnakeName(name.value);
      if (!validated.ok) {
        status.textContent = validated.message;
        name.focus();
        return;
      }
      nickname = validated.name;
    }
    if (botSettings.hidden) {
      const active = serverPicker.activeServer();
      if (classifyLatency(active.latency) === 'block') {
        status.textContent = 'Too slow for Online right now! Pick a closer server or tap Play Offline.';
        return;
      }
    }
    status.textContent = '';
    serverPicker.close();
    name.disabled = form.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled = true;
    serverPicker.setDisabled(true);
    game.showModal();
    observer?.observe(game);
    hasJoinedOnline = false;
    lastOnlinePlayer = null;
    runScore = 0;
    hadRun = false;
    lastRunWasNewBest = false;
    showPanel();
    serverPicker.cancel();
    if (!botSettings.hidden) {
      startOffline();
      return;
    }
    connect(false);
  });
  retryBtn.onclick = () => { audio.click(); connect(true); };
  offlineBtn.onclick = () => { audio.click(); startOffline(); };
  leave.onclick = () => { audio.click(); exit(true); };
  game.oncancel = () => exit(true);
  respawn.onclick = triggerRespawn;
  const handleVisibilityChange = () => audio.setPageHidden(document.hidden);
  window.addEventListener('offline', handleBrowserOffline);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  return () => {
    clearInterval(animation);
    clearTimeout(recordFanfareTimer);
    recordFanfareTimer = 0;
    serverPicker.destroy();
    leaderboard.destroy();
    input.destroy();
    audio.destroy();
    exit(false);
    window.removeEventListener('offline', handleBrowserOffline);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
  };
}
