import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getJSON } from '../api.js';
import './ManualClipPicker.css';

const MIN_LEN = 1;      // seconds: the same limits the server checks
const MAX_LEN = 180;    // Shorts can be up to 3 minutes

function clock(sec) {
  const s = Math.max(0, sec || 0);
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}.${Math.floor((s % 1) * 10)}`;
}

// Cut your own clip: play the whole original video, mark where the clip starts and ends, and the
// server makes it a vertical clip with captions and music, like the others. No AI chooses anything.
export default function ManualClipPicker({ jobId, onClose, onCreated }) {
  const videoRef = useRef(null);
  const barRef = useRef(null);
  const [length, setLength] = useState(0);          // the original video's length (seconds)
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(0);
  const [playSel, setPlaySel] = useState(false);     // playing only the chosen part
  const [title, setTitle] = useState('');
  const [tighten, setTighten] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');

  const len = Math.round((end - start) * 10) / 10;
  const problem = !length ? ''
    : len < MIN_LEN ? `Choose at least ${MIN_LEN} second.`
    : len > MAX_LEN ? 'Choose at most 3 minutes (the Shorts limit).' : '';

  function seek(t) {
    const v = videoRef.current;
    const clamped = Math.max(0, Math.min(length || 0, t));
    if (v) v.currentTime = clamped;
    setNow(clamped);
  }

  function togglePlay() {
    const v = videoRef.current;
    if (!v) return;
    setPlaySel(false);
    if (v.paused) v.play(); else v.pause();
  }

  function playSelection() {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = start;
    setPlaySel(true);
    v.play();
  }

  const markStart = () => { const t = Math.round(now * 10) / 10; setStart(t); if (end <= t) setEnd(Math.min(length, t + 30)); };
  const markEnd = () => { const t = Math.round(now * 10) / 10; setEnd(t); if (start >= t) setStart(Math.max(0, t - 30)); };

  // drag a handle (or click the bar to move the playhead)
  function timeAt(clientX) {
    const rect = barRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(length, ((clientX - rect.left) / rect.width) * length));
  }

  function dragHandle(e, which) {
    e.preventDefault();
    e.stopPropagation();
    const move = (ev) => {
      const t = Math.round(timeAt(ev.clientX) * 10) / 10;
      if (which === 'start') { const v = Math.min(t, end - MIN_LEN); setStart(Math.max(0, v)); seek(Math.max(0, v)); }
      else { const v = Math.max(t, start + MIN_LEN); setEnd(Math.min(length, v)); seek(Math.min(length, v)); }
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  async function make() {
    setBusy(true);
    setError('');
    videoRef.current?.pause();
    try {
      const clip = await getJSON(`/api/jobs/${jobId}/clips/manual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ start, end, remove_pauses: tighten, title: title.trim() || null }),
      });
      onCreated(clip);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  // Esc closes; Space plays; I / O mark the start / end (not while typing the title)
  useEffect(() => {
    const onKey = (e) => {
      if (busy) return;
      if (e.key === 'Escape') { onClose(); return; }
      if (e.target?.tagName === 'INPUT' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === ' ') { e.preventDefault(); togglePlay(); }
      if (e.key === 'i' || e.key === 'I') markStart();
      if (e.key === 'o' || e.key === 'O') markEnd();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const pct = (t) => (length ? `${(t / length) * 100}%` : '0%');

  // drawn on the page itself, so the app's sidebar can never cover it
  return createPortal(
    <div className="cg-mcp-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <section className="cg-mcp-dialog" role="dialog" aria-modal="true" aria-labelledby="mcp-title">
        <header className="cg-mcp-head">
          <div>
            <h2 id="mcp-title" className="cg-heading-md">Cut your own clip</h2>
            <p className="cg-text-sm cg-text-secondary">
              Play your video and mark where the clip starts and ends. CocoGenie makes it vertical, with
              captions and music, and adds it to your videos.
            </p>
          </div>
          <button type="button" className="cg-btn cg-btn--ghost cg-btn--sm" onClick={onClose} disabled={busy}
            aria-label="Close">✕</button>
        </header>

        <div className="cg-mcp-stage">
          {loadError
            ? <p className="cg-alert cg-alert--error" role="alert">{loadError}</p>
            : (
              <video
                ref={videoRef}
                className="cg-mcp-video"
                src={`/api/jobs/${jobId}/source.mp4`}
                preload="metadata"
                playsInline
                onClick={togglePlay}
                onLoadedMetadata={(e) => {
                  const d = e.target.duration || 0;
                  setLength(d);
                  setEnd(Math.round(Math.min(d, 30) * 10) / 10);
                }}
                onError={() => setLoadError('The original video could not be played here. It may no longer be on this computer.')}
                onTimeUpdate={(e) => {
                  const t = e.target.currentTime;
                  setNow(t);
                  if (playSel && t >= end) { e.target.pause(); setPlaySel(false); }
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
              />
            )}
        </div>

        <div className="cg-mcp-transport">
          <button type="button" className="cg-btn cg-btn--ghost cg-btn--sm" onClick={() => seek(now - 1)} title="Back 1 second">⏪</button>
          <button type="button" className="cg-btn cg-btn--secondary cg-btn--sm cg-mcp-play" onClick={togglePlay}
            disabled={!length} title="Play or pause (Space)">{playing ? '⏸' : '▶'}</button>
          <button type="button" className="cg-btn cg-btn--ghost cg-btn--sm" onClick={() => seek(now + 1)} title="Forward 1 second">⏩</button>
          <span className="cg-mcp-clock">{clock(now)} / {clock(length)}</span>
        </div>

        <div className="cg-mcp-bar" ref={barRef}
          onPointerDown={(e) => { if (length) { setPlaySel(false); seek(timeAt(e.clientX)); } }}>
          <div className="cg-mcp-bar-track" />
          <div className="cg-mcp-bar-sel" style={{ left: pct(start), width: pct(end - start) }} />
          <div className="cg-mcp-bar-now" style={{ left: pct(now) }} />
          <div className="cg-mcp-handle" role="slider" tabIndex={0} aria-label="Clip start"
            aria-valuemin={0} aria-valuemax={length} aria-valuenow={start} style={{ left: pct(start) }}
            onPointerDown={(e) => dragHandle(e, 'start')} />
          <div className="cg-mcp-handle cg-mcp-handle--end" role="slider" tabIndex={0} aria-label="Clip end"
            aria-valuemin={0} aria-valuemax={length} aria-valuenow={end} style={{ left: pct(end) }}
            onPointerDown={(e) => dragHandle(e, 'end')} />
        </div>

        <div className="cg-mcp-marks">
          <button type="button" className="cg-btn cg-btn--secondary cg-btn--sm" onClick={markStart} disabled={!length || busy}
            title="Keyboard: I">[ Start here</button>
          <div className="cg-mcp-readout" aria-live="polite">
            <span>Start <strong>{clock(start)}</strong></span>
            <span>End <strong>{clock(end)}</strong></span>
            <span>Length <strong>{len.toFixed(1)} s</strong></span>
          </div>
          <button type="button" className="cg-btn cg-btn--secondary cg-btn--sm" onClick={markEnd} disabled={!length || busy}
            title="Keyboard: O">End here ]</button>
        </div>
        <div className="cg-mcp-marks cg-mcp-marks--center">
          <button type="button" className="cg-btn cg-btn--ghost cg-btn--sm" onClick={playSelection} disabled={!length || !!problem}>
            ▶ Play my selection
          </button>
        </div>

        <div className="cg-mcp-options">
          <label className="cg-field cg-mcp-title">
            <span className="cg-text-sm">Name (optional)</span>
            <input className="cg-input" value={title} maxLength={80} disabled={busy}
              placeholder="My clip" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="cg-toggle">
            <input type="checkbox" checked={tighten} disabled={busy} onChange={(e) => setTighten(e.target.checked)} />
            <span className="cg-toggle-track" />
            <span className="cg-toggle-label">Tighten long pauses</span>
          </label>
        </div>

        {(problem || error) && <p className="cg-text-sm cg-text-error" role="alert">{error || problem}</p>}

        <footer className="cg-mcp-foot">
          <span className="cg-text-xs cg-text-muted">
            {busy ? 'Making your clip. This can take a minute on a long part.' : 'Keys: Space play · I start · O end'}
          </span>
          <div className="cg-mcp-foot-buttons">
            <button type="button" className="cg-btn cg-btn--secondary" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="button" className="cg-btn cg-btn--primary" onClick={make} disabled={busy || !length || !!problem}>
              {busy ? <><span className="cg-spinner" aria-hidden="true" /> Making your clip…</> : '✂ Make my clip'}
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
