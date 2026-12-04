import React, { useRef, useState, useEffect } from 'react';
import './Timeline.css';

const MIN_KEEP = 1;          // a video keeps at least 1 second
const MIN_PIECE = 0.2;       // a split this close to another edge makes no piece worth having

// A timeline of what is really on the clip. Click or drag to move the playhead.
// Caption blocks can be fixed here: double-click one, correct its words, press Enter.
// The video can be cut by hand here:
//   * drag the left or right edge of the video inward to trim it, or outward to bring footage back
//     (up to the start and end of the original video);
//   * Split at the playhead (S), click a piece, Delete part (Delete key);
//   * Undo takes back the last cut made here.
// Every cut is sent to the server, which remakes the video.
export default function Timeline({ duration = 45, currentTime = 0, onSeek, tracks = [], isPlaying, onTogglePlay,
  onEditCaption, onResizeHook, trim, onTrim, onCutOut, onUndo, canUndo }) {
  const laneRef = useRef(null);
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState(null);   // { id, value, error, busy } of the block being fixed
  const [edgeDrag, setEdgeDrag] = useState(null); // { edge: 'start' | 'end', dx } while a video edge is dragged
  const [hookLen, setHookLen] = useState(null);   // the hook's length while its end is being dragged
  const [splits, setSplits] = useState([]);       // split points (finished-video seconds), not sent anywhere
  const [selected, setSelected] = useState(null); // { start, end } of the chosen piece
  const [working, setWorking] = useState(false);  // a cut is being made on the server
  const [notice, setNotice] = useState('');

  const pxPerSec = 28 * zoom;
  const canCut = Boolean(onTrim && trim?.enabled);

  // a remade video has new times: old split points and the selection no longer mean anything
  useEffect(() => { setSplits([]); setSelected(null); }, [duration]);

  // Follow the mouse while an edge is dragged. onMove gets the distance moved so far (seconds);
  // onUp gets the final distance once the mouse is let go.
  function trackDrag(e, onMove, onUp) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const move = (ev) => onMove((ev.clientX - startX) / pxPerSec);
    const up = (ev) => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      onUp((ev.clientX - startX) / pxPerSec);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  // Run one cut on the server, with a line saying what is happening (or what went wrong).
  async function run(message, action) {
    setWorking(true);
    setNotice(message);
    try {
      await action();
      setNotice('');
    } catch (err) {
      setNotice(err.message);
    } finally {
      setWorking(false);
    }
  }

  // How far an edge may move: inward until 1 s is left, outward until the original video ends.
  function edgeLimit(edge, dx) {
    const r1 = (n) => Math.round(n * 10) / 10;
    if (edge === 'start') return r1(Math.max(-(trim?.growStart || 0), Math.min(duration - MIN_KEEP, dx)));
    return r1(Math.max(-(duration - MIN_KEEP), Math.min(trim?.growEnd || 0, dx)));
  }

  function startEdgeDrag(e, edge) {
    if (working) return;
    setNotice('');
    trackDrag(e,
      (dx) => setEdgeDrag({ edge, dx: edgeLimit(edge, dx) }),
      (dx) => {
        const by = edgeLimit(edge, dx);
        setEdgeDrag(null);
        if (Math.abs(by) < 0.1) return;
        const what = (edge === 'start') === (by > 0) ? `Trimming ${Math.abs(by)} s` : `Bringing back ${Math.abs(by)} s`;
        run(`${what}… making the video again`, () => onTrim(edge === 'start' ? { start: by, end: 0 } : { start: 0, end: by }));
      });
  }

  // Drag the end of the hook to change how long it stays. Released: the server draws the hook again.
  function startHookResize(e, block) {
    setNotice('');
    const base = block.duration;
    trackDrag(e,
      (dx) => setHookLen(Math.max(1, Math.min(duration, base + dx))),
      async (dx) => {
        const len = Math.round(Math.max(1, Math.min(duration, base + dx)) * 10) / 10;
        setHookLen(null);
        if (Math.abs(len - base) < 0.3 || !onResizeHook) return;
        setNotice(`Hook stays for ${len} s…`);
        try {
          // a hook as long as the whole clip is saved as 0 ("whole clip"), like the editor's choice
          await onResizeHook(len >= duration - 0.05 ? 0 : len);
          setNotice('');
        } catch (err) {
          setNotice(err.message);
        }
      });
  }

  // ── pieces of the video: the kept parts, divided further by the split points ──────────────────
  const videoTrack = tracks.find((t) => t.key === 'video');
  const edges = [0, duration, ...splits];
  (videoTrack?.blocks || []).forEach((b) => edges.push(b.start, b.start + b.duration));
  const points = [...new Set(edges.map((t) => Math.round(t * 100) / 100))]
    .filter((t) => t >= 0 && t <= duration).sort((a, b) => a - b);
  const pieceAt = (t) => {
    for (let i = 0; i < points.length - 1; i++) {
      if (t >= points[i] && t <= points[i + 1]) return { start: points[i], end: points[i + 1] };
    }
    return null;
  };

  const splitHere = currentTime;
  const canSplit = canCut && !working
    && points.every((p) => Math.abs(p - splitHere) >= MIN_PIECE);

  function split() {
    if (!canSplit) return;
    setSplits((s) => [...s, Math.round(splitHere * 100) / 100]);
    setSelected(null);
    setNotice('Split. Click a piece of the video, then Delete part.');
  }

  function deleteSelected() {
    if (!selected || working || !onCutOut) return;
    if (duration - (selected.end - selected.start) < MIN_KEEP) {
      setNotice('A video must keep at least 1 second.');
      return;
    }
    const { start, end } = selected;
    setSelected(null);
    run(`Removing ${(end - start).toFixed(1)} s… making the video again`, () => onCutOut(start, end));
  }

  function undo() {
    if (!canUndo || working) return;
    run('Undoing the last cut… making the video again', onUndo);
  }

  // S splits, Delete / Backspace removes the chosen piece (not while typing in a box)
  useEffect(() => {
    if (!canCut) return undefined;
    const onKey = (e) => {
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 's' || e.key === 'S') { e.preventDefault(); split(); }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected) { e.preventDefault(); deleteSelected(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const saving = useRef(false);    // a save is already on its way (Enter, then the box closing, must not save twice)
  const cancelled = useRef(false); // Escape was pressed: the box closing must not save

  async function saveEdit(block, value) {
    if (saving.current || cancelled.current) return;
    const clean = value.trim();
    if (clean === block.title) { setEditing(null); return; }
    saving.current = true;
    setEditing((cur) => (cur ? { ...cur, busy: true, error: '' } : cur));
    try {
      await onEditCaption(block, clean);
      setEditing(null);
    } catch (e) {
      setEditing((cur) => (cur ? { ...cur, busy: false, error: e.message } : cur));
    } finally {
      saving.current = false;
    }
  }

  const totalWidth = Math.max(800, duration * pxPerSec);

  const formatTime = (sec) => {
    const mins = Math.floor(sec / 60);
    const secs = Math.floor(sec % 60);
    const tenths = Math.floor((sec % 1) * 10);
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  };

  const step = zoom >= 1.8 ? 1 : zoom >= 1 ? 2 : 5;
  const markers = [];
  for (let s = 0; s <= duration; s += step) markers.push(s);

  const timeFromEvent = (e) => {
    if (!laneRef.current) return 0;
    const rect = laneRef.current.getBoundingClientRect();
    return Math.max(0, Math.min(duration, (e.clientX - rect.left) / pxPerSec));
  };
  const seekFromEvent = (e) => { if (onSeek) onSeek(timeFromEvent(e)); };

  useEffect(() => {
    if (!dragging) return undefined;
    const move = (e) => seekFromEvent(e);
    const up = () => setDragging(false);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [dragging, duration, pxPerSec]); // eslint-disable-line react-hooks/exhaustive-deps

  // what the dragged edge would do, drawn over the video lane
  function edgeGhost() {
    if (!edgeDrag || !edgeDrag.dx) return null;
    const { edge, dx } = edgeDrag;
    const trims = (edge === 'start') === (dx > 0);
    const len = Math.abs(dx);
    // the start's ghost sits at the left edge either way (footage before 0:00 has no place on the lane)
    const left = edge === 'start' ? 0 : (trims ? duration - len : duration);
    return (
      <div className={`cg-timeline-extend-ghost${trims ? ' cg-timeline-trim-ghost' : ''}`}
        style={{ left: left * pxPerSec, width: Math.max(len * pxPerSec, 2) }}>
        {trims ? `−${len.toFixed(1)} s` : `+${len.toFixed(1)} s ${edge === 'start' ? 'earlier' : 'later'}`}
      </div>
    );
  }

  return (
    <div className="cg-timeline-dock">
      <div className="cg-timeline-toolbar">
        <div className="cg-timeline-tools-left">
          <button type="button" className="cg-btn cg-btn--sm cg-btn--secondary" onClick={onTogglePlay}
            title={isPlaying ? 'Pause' : 'Play'}>
            {isPlaying ? '⏸ Pause' : '▶ Play'}
          </button>
          <div className="cg-timeline-time-badge">
            <span className="cg-time-current">{formatTime(currentTime)}</span>
            <span className="cg-time-sep">/</span>
            <span className="cg-time-total">{formatTime(duration)}</span>
          </div>
          {onTrim && (
            <div className="cg-timeline-cut-tools" role="group" aria-label="Cut the video">
              <button type="button" className="cg-btn cg-btn--sm cg-btn--ghost" onClick={split} disabled={!canSplit}
                title={canCut ? 'Split the video at the playhead (S)' : trim?.reason}>✂ Split</button>
              <button type="button" className="cg-btn cg-btn--sm cg-btn--ghost" onClick={deleteSelected}
                disabled={!selected || working} title="Remove the chosen piece (Delete)">🗑 Delete part</button>
              <button type="button" className="cg-btn cg-btn--sm cg-btn--ghost" onClick={undo}
                disabled={!canUndo || working} title="Take back the last cut made on the timeline">↶ Undo</button>
            </div>
          )}
        </div>
        <div className="cg-timeline-tools-right">
          {notice
            ? <span className="cg-text-xs cg-timeline-notice" role="status">{working && <span className="cg-spinner" aria-hidden="true" />} {notice}</span>
            : canCut && <span className="cg-text-xs cg-text-muted cg-timeline-notice">Drag the video's edges to trim</span>}
          {onTrim && !canCut && trim?.reason && <span className="cg-text-xs cg-text-muted cg-timeline-notice">{trim.reason}</span>}
          <span className="cg-text-xs cg-text-muted">Zoom</span>
          <input type="range" min="0.6" max="2.5" step="0.1" value={zoom} className="cg-range"
            onChange={(e) => setZoom(parseFloat(e.target.value))} style={{ width: 100 }} title="Timeline zoom" />
          <span className="cg-text-xs cg-text-secondary">{Math.round(zoom * 100)}%</span>
        </div>
      </div>

      <div className="cg-timeline-scroll-container">
        <div className="cg-timeline-headers-col">
          <div className="cg-track-header-top">Tracks</div>
          {tracks.map((t) => (
            <div className="cg-track-header" key={t.key}>
              <span className={`cg-track-dot cg-track-dot--${t.key}`} />
              <span>{t.label}</span>
            </div>
          ))}
        </div>

        <div className="cg-timeline-canvas-scroll" onMouseDown={(e) => { setDragging(true); seekFromEvent(e); }}>
          <div className="cg-timeline-ruler" style={{ width: totalWidth }}>
            {markers.map((s) => (
              <div key={s} className="cg-ruler-tick" style={{ left: s * pxPerSec }}>
                <div className="cg-ruler-line" />
                <span className="cg-ruler-label">{formatTime(s)}</span>
              </div>
            ))}
          </div>

          <div className="cg-timeline-lanes-area" ref={laneRef} style={{ width: totalWidth }}>
            <div className="cg-timeline-playhead" style={{ left: currentTime * pxPerSec }}>
              <div className="cg-playhead-cap" />
              <div className="cg-playhead-line" />
            </div>
            {tracks.map((t) => (
              <div className={`cg-timeline-lane${t.key === 'video' && canCut ? ' cg-timeline-lane--cuttable' : ''}`}
                key={t.key}
                onMouseDown={t.key === 'video' && canCut ? (e) => setSelected(pieceAt(timeFromEvent(e))) : undefined}>
                {canCut && t.key === 'video' && t.blocks.length > 0 && (
                  <>
                    {selected && (
                      <div className="cg-timeline-selected" aria-hidden="true"
                        style={{ left: selected.start * pxPerSec, width: (selected.end - selected.start) * pxPerSec }} />
                    )}
                    {splits.map((s) => (
                      <div key={s} className="cg-timeline-split" style={{ left: s * pxPerSec }} aria-hidden="true" />
                    ))}
                    <div className="cg-timeline-extend-handle cg-timeline-edge-handle" role="slider"
                      aria-label="Start of the video: drag right to trim, left to bring footage back"
                      aria-valuenow={0} title="Drag right to trim the start, left to bring footage back"
                      style={{ left: (edgeDrag?.edge === 'start' ? Math.max(0, edgeDrag.dx) : 0) * pxPerSec }}
                      onMouseDown={(e) => startEdgeDrag(e, 'start')} />
                    <div className="cg-timeline-extend-handle cg-timeline-edge-handle" role="slider"
                      aria-label="End of the video: drag left to trim, right to bring footage back"
                      aria-valuenow={duration} title="Drag left to trim the end, right to make it longer"
                      style={{ left: (duration + (edgeDrag?.edge === 'end' ? edgeDrag.dx : 0)) * pxPerSec - 8 }}
                      onMouseDown={(e) => startEdgeDrag(e, 'end')} />
                    {edgeGhost()}
                  </>
                )}
                {t.blocks.map((b) => {
                  const editable = b.editable && onEditCaption;
                  const isEditing = editing?.id === b.id;
                  const len = b.id === 'hook' && hookLen !== null ? hookLen : b.duration;
                  const resizable = b.resizable && onResizeHook;
                  return (
                    <React.Fragment key={b.id}>
                    <div
                      className={`cg-timeline-block cg-timeline-block--${t.key}${editable ? ' cg-timeline-block--editable' : ''}`}
                      style={{ left: b.start * pxPerSec, width: len * pxPerSec }}
                      title={editable ? `${b.title}\nDouble-click to fix the words` : b.title}
                      onDoubleClick={editable ? (e) => {
                        e.stopPropagation();
                        cancelled.current = false;
                        setEditing({ id: b.id, value: b.title, error: '', busy: false });
                      } : undefined}
                      onMouseDown={isEditing ? (e) => e.stopPropagation() : undefined}>
                      <span className="cg-block-label">{b.title}</span>
                    </div>
                    {resizable && (
                      <div className="cg-timeline-extend-handle cg-timeline-resize-handle"
                        title="Drag to change how long the hook stays"
                        style={{ left: (b.start + len) * pxPerSec - 4 }}
                        onMouseDown={(e) => startHookResize(e, b)} />
                    )}
                    {isEditing && (
                      <form className="cg-block-edit" style={{ left: b.start * pxPerSec }}
                        onMouseDown={(e) => e.stopPropagation()}
                        onSubmit={(e) => { e.preventDefault(); saveEdit(b, editing.value); }}>
                        <input
                          className="cg-block-edit-input"
                          autoFocus
                          value={editing.value}
                          disabled={editing.busy}
                          aria-label="Caption words"
                          onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') { cancelled.current = true; setEditing(null); }
                          }}
                          onBlur={() => saveEdit(b, editing.value)}
                        />
                        {editing.error
                          ? <span className="cg-block-edit-error" role="alert">{editing.error}</span>
                          : <span className="cg-block-edit-hint">Enter to save · Esc to cancel</span>}
                      </form>
                    )}
                    </React.Fragment>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
