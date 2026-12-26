import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Native Asciinema v2 (.cast) recorder!
 * Produces 100% spec-compliant Asciinema v2 NDJSON files playable with:
 *   - `asciinema play file.cast`
 *   - `agg file.cast file.gif`
 *   - Our built-in standalone HTML player (`generateHtmlPlayer`)
 */
export class AsciinemaRecorder {
  private readonly width: number;
  private readonly height: number;
  private readonly title: string;
  private readonly events: [number, "o", string][] = [];
  private cursorSec = 0;

  constructor(options: { width?: number; height?: number; title?: string } = {}) {
    this.width = options.width ?? 108;
    this.height = options.height ?? 32;
    this.title = options.title ?? "Eryod Soft Card Engine CLI";
  }

  /** Appends output frame with virtual delay (normalized CRLF for terminal players) */
  emit(text: string, delaySec = 0): void {
    this.cursorSec += delaySec;
    const normalized = text.replace(/\r?\n/g, "\r\n");
    this.events.push([Number(this.cursorSec.toFixed(4)), "o", normalized]);
  }

  /** Clears screen and renders a full dashboard frame */
  frame(screenText: string, delaySec = 0.08): void {
    this.emit(`\x1b[2J\x1b[H${screenText}\n`, delaySec);
  }

  /** Pauses for readability */
  pause(seconds: number): void {
    this.cursorSec += seconds;
  }

  getDurationSeconds(): number {
    return this.cursorSec;
  }

  toCastString(): string {
    const header = {
      version: 2,
      width: this.width,
      height: this.height,
      timestamp: Math.floor(Date.now() / 1000),
      title: this.title,
      env: { SHELL: "/bin/zsh", TERM: "xterm-256color" },
    };
    const lines = [JSON.stringify(header), ...this.events.map((e) => JSON.stringify(e))];
    return lines.join("\n") + "\n";
  }

  save(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, this.toCastString(), "utf8");
  }

  /**
   * Generates a 100% self-contained, zero-dependency HTML terminal player that replays
   * the recorded `.cast` frames with full ANSI color support, play/pause, speed control, and scrubber!
   */
  saveHtmlPlayer(htmlPath: string): void {
    mkdirSync(dirname(htmlPath), { recursive: true });
    const castJson = JSON.stringify({
      title: this.title,
      width: this.width,
      height: this.height,
      duration: this.cursorSec,
      events: this.events,
    });

    const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${this.title}</title>
<style>
  :root { color-scheme: dark; }
  body {
    margin: 0; padding: 20px; background: #0d1117; color: #e6edf3;
    font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
    display: flex; flex-direction: column; align-items: center; gap: 14px;
  }
  h1 { margin: 0; font-size: 18px; color: #79c0ff; }
  .terminal {
    background: #161b22; border: 1px solid #30363d; border-radius: 10px;
    padding: 16px 20px; box-shadow: 0 12px 40px rgba(0,0,0,.55);
    width: min(96vw, 1020px); min-height: 540px; overflow: auto;
    font-family: "JetBrains Mono", "Fira Code", Menlo, Monaco, Consolas, monospace;
    font-size: 13.5px; line-height: 1.42; white-space: pre;
  }
  .controls {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    width: min(96vw, 1020px); background: #161b22; border: 1px solid #30363d;
    border-radius: 10px; padding: 10px 14px; box-sizing: border-box;
  }
  button {
    background: #238636; color: #fff; border: none; border-radius: 6px;
    padding: 6px 14px; cursor: pointer; font-weight: 600; font-size: 13px;
  }
  button.sec { background: #30363d; }
  button:hover { filter: brightness(1.12); }
  input[type=range] { flex: 1; min-width: 180px; accent-color: #58a6ff; }
  .meta { font-family: monospace; font-size: 12px; color: #8b949e; }
  .c30{color:#484f58}.c31{color:#ff7b72}.c32{color:#3fb950}.c33{color:#d29922}
  .c34{color:#58a6ff}.c35{color:#bc8cff}.c36{color:#39c5cf}.c37{color:#c9d1d9}
  .c90{color:#6e7681}.c91{color:#ffa198}.c92{color:#56d364}.c93{color:#e3b341}
  .c94{color:#79c0ff}.c95{color:#d2a8ff}.c96{color:#56d4dd}.c97{color:#f0f6fc}
  .bold{font-weight:700}.dim{opacity:.65}
</style>
</head>
<body>
  <h1>${this.title}</h1>
  <div class="terminal" id="term"></div>
  <div class="controls">
    <button id="playBtn">Pause</button>
    <button class="sec" id="restartBtn">Recommencer</button>
    <button class="sec" id="speedBtn">Vitesse: 1x</button>
    <input type="range" id="seek" min="0" max="100" value="0" />
    <span class="meta" id="timeLabel">0.0s / 0.0s</span>
  </div>
<script>
const CAST = ${castJson};
const term = document.getElementById("term");
const playBtn = document.getElementById("playBtn");
const restartBtn = document.getElementById("restartBtn");
const speedBtn = document.getElementById("speedBtn");
const seek = document.getElementById("seek");
const timeLabel = document.getElementById("timeLabel");

const speeds = [0.5, 1, 2, 4, 8];
let speedIdx = 1;
let playing = true;
let curTime = 0;
let lastTs = performance.now();

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function ansiToHtml(raw) {
  // Handle clear screen: keep content after last clear-screen escape
  const clsIdx = raw.lastIndexOf("\\x1b[2J\\x1b[H");
  const text = clsIdx >= 0 ? raw.slice(clsIdx + 7) : raw;
  const parts = text.split(/(\\x1b\\[[0-9;]*m)/g);
  let bold = false, dim = false, color = "";
  let out = "";
  for (const p of parts) {
    if (p.startsWith("\\x1b[")) {
      const codes = p.slice(2, -1).split(";").filter(Boolean);
      if (codes.length === 0 || codes.includes("0")) { bold = false; dim = false; color = ""; }
      for (const c of codes) {
        if (c === "1") bold = true;
        else if (c === "2") dim = true;
        else if ((+c >= 30 && +c <= 37) || (+c >= 90 && +c <= 97)) color = "c" + c;
      }
    } else if (p.length > 0) {
      const cls = [bold ? "bold" : "", dim ? "dim" : "", color].filter(Boolean).join(" ");
      out += cls ? '<span class="' + cls + '">' + escapeHtml(p) + "</span>" : escapeHtml(p);
    }
  }
  return out;
}

function renderAt(t) {
  let buf = "";
  for (let i = 0; i < CAST.events.length; i++) {
    const ev = CAST.events[i];
    if (ev[0] > t) break;
    if (ev[2].includes("\\x1b[2J\\x1b[H")) buf = ev[2];
    else buf += ev[2];
  }
  term.innerHTML = ansiToHtml(buf.replace(/\\r\\n/g, "\\n"));
  const pct = CAST.duration > 0 ? Math.min(100, (t / CAST.duration) * 100) : 100;
  seek.value = pct;
  timeLabel.textContent = t.toFixed(1) + "s / " + CAST.duration.toFixed(1) + "s";
}

function tick(now) {
  const dt = (now - lastTs) / 1000;
  lastTs = now;
  if (playing) {
    curTime += dt * speeds[speedIdx];
    if (curTime >= CAST.duration) {
      curTime = CAST.duration;
      playing = false;
      playBtn.textContent = "Rejouer";
    }
    renderAt(curTime);
  }
  requestAnimationFrame(tick);
}

playBtn.onclick = () => {
  if (curTime >= CAST.duration) curTime = 0;
  playing = !playing;
  playBtn.textContent = playing ? "Pause" : "Lecture";
};
restartBtn.onclick = () => { curTime = 0; playing = true; playBtn.textContent = "Pause"; renderAt(0); };
speedBtn.onclick = () => { speedIdx = (speedIdx + 1) % speeds.length; speedBtn.textContent = "Vitesse: " + speeds[speedIdx] + "x"; };
seek.oninput = () => { curTime = (seek.value / 100) * CAST.duration; renderAt(curTime); };

renderAt(0);
requestAnimationFrame(tick);
</script>
</body>
</html>`;

    writeFileSync(htmlPath, html, "utf8");
  }
}
