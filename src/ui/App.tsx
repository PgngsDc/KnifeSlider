import { useCallback, useEffect, useRef, useState } from 'react';
import { Net, SERVER_URL } from '../game/Net.js';
import { P2PNet } from '../net/P2PNet.js';
import type { GameLink } from '../net/Link.js';
import { Game, type HudState } from '../game/Game.js';
import { audio } from '../game/Audio.js';
import { Menu, type Settings } from './Menu.js';
import { Hud } from './Hud.js';
import { MODE_INFO, type GameMode, type KillEvent, type KnifeId, type Profile, type RoomState } from '../../shared/protocol.js';
import { getMap } from '../../shared/maps.js';

const DEFAULT_SETTINGS: Settings = { sens: 1, fov: 95, quality: 'high', volume: 0.7, invertY: false, fpsCap: 'auto' };

const loadSettings = (): Settings => {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('edge_settings') ?? '{}') }; }
  catch { return DEFAULT_SETTINGS; }
};

const EMPTY_HUD: HudState = {
  hp: 100, knives: 1, alive: true, respawnIn: 0, speed: 0, fps: 0, fpsCap: 60, ping: 0,
  sliding: false, sprinting: false, airborne: false, hitMarker: 0, lethalMarker: false,
  damageDir: [], locked: false,
};

export function App() {
  // With VITE_SERVER_URL set there is a dedicated authoritative server to talk
  // to. Without one — the Vercel-only deployment — matches are hosted by a
  // player's browser and introduced to each other by /api/signal.
  const [net] = useState<GameLink>(() => (SERVER_URL ? new Net() : new P2PNet()));
  const [profile, setProfile] = useState<Profile | null>(null);
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState({ rooms: 0, players: 0 });
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [view, setView] = useState<'menu' | 'loading' | 'game'>('menu');
  const [room, setRoom] = useState<RoomState | null>(null);
  const [selfId, setSelfId] = useState('');
  const [hud, setHud] = useState<HudState>(EMPTY_HUD);
  const [feed, setFeed] = useState<KillEvent[]>([]);
  const [deadBy, setDeadBy] = useState<string | null>(null);
  const [showBoard, setShowBoard] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matchEnd, setMatchEnd] = useState<{ winner: string | null; room: RoomState } | null>(null);
  const [locked, setLocked] = useState(false);
  const [bootFailed, setBootFailed] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const lastJoin = useRef<any>(null);

  /* ---------------- boot ---------------- */
  useEffect(() => {
    audio.setVolume(settings.volume);
    // If the server never answers, say so instead of spinning forever.
    const bootTimeout = setTimeout(() => setBootFailed(true), 7000);
    net.auth(localStorage.getItem('edge_name') ?? '').then((p) => {
      clearTimeout(bootTimeout);
      setBootFailed(false);
      setProfile(p);
      setSettings((s) => ({ ...s, sens: p.sens ?? s.sens, fov: p.fov ?? s.fov }));
    });
    const offStatus = net.on('status', (s) => setConnected(s.connected));
    const offToast = net.on('toast', (t) => { setToast(t.text); setTimeout(() => setToast(null), 3200); });
    const offProfile = net.on('profile', (p) => setProfile(p));
    const offKill = net.on('kill', (k) => {
      setFeed((f) => [...f.slice(-5), k]);
      setTimeout(() => setFeed((f) => f.filter((x) => x !== k)), 6500);
    });
    const offRoom = net.on('roomState', (r) => setRoom(r));
    const offEnd = net.on('matchEnd', (e) => {
      setMatchEnd(e);
      gameRef.current?.input.exitLock();
      setTimeout(() => setMatchEnd(null), 9000);
    });
    const readOnline = () => {
      if (net.kind === 'server') {
        fetch(`${SERVER_URL}/api/health`).then((r) => r.json())
          .then((d) => setOnline({ rooms: d.rooms ?? 0, players: d.players ?? 0 })).catch(() => {});
      } else {
        // peer-to-peer: the lobby directory is the only global view there is
        // reaching the lobby directory is what "connected" means without a server
        net.listLobbies()
          .then((ls) => {
            setOnline({ rooms: ls.length, players: ls.reduce((n, l) => n + l.players, 0) });
            setConnected(true);
          })
          .catch(() => setConnected(false));
      }
    };
    const poll = setInterval(readOnline, 5000);
    readOnline();
    return () => {
      clearTimeout(bootTimeout);
      offStatus(); offToast(); offProfile(); offKill(); offRoom(); offEnd();
      clearInterval(poll);
    };
  }, [net, retryTick]);

  /* ---------------- settings persistence ---------------- */
  useEffect(() => {
    localStorage.setItem('edge_settings', JSON.stringify(settings));
    audio.setVolume(settings.volume);
    const g = gameRef.current;
    if (g) {
      g.setSens(settings.sens);
      g.setFov(settings.fov);
      g.setQuality(settings.quality);
      g.setFpsCap(settings.fpsCap);
      g.input.invertY = settings.invertY;
    }
  }, [settings]);

  /* ---------------- scoreboard key ---------------- */
  useEffect(() => {
    const dn = (e: KeyboardEvent) => {
      if (e.code === 'Tab') { e.preventDefault(); setShowBoard(true); }
      if (e.code === 'Escape' && view === 'game') gameRef.current?.input.exitLock();
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Tab') setShowBoard(false); };
    window.addEventListener('keydown', dn);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', dn); window.removeEventListener('keyup', up); };
  }, [view]);

  /* ---------------- enter / leave match ---------------- */
  const startGame = useCallback(() => {
    if (gameRef.current || !canvasRef.current || !profile) return;
    const g = new Game({
      canvas: canvasRef.current,
      net,
      knife: profile.knife,
      sens: settings.sens,
      fov: settings.fov,
      quality: settings.quality,
      fpsCap: settings.fpsCap,
      onHud: setHud,
      onKill: () => {},
      onRoom: (r) => setRoom(r),
      onDied: (by) => setDeadBy(by),
      onLockChange: (l) => { setLocked(l); if (l) setDeadBy(null); },
    });
    g.input.invertY = settings.invertY;
    gameRef.current = g;
    // the join event fires before this Game exists, so replay it now
    if (lastJoin.current) g.applyJoin(lastJoin.current);
    g.start();
  }, [net, profile, settings]);

  useEffect(() => {
    const off = net.on('joined', (p) => {
      lastJoin.current = p;
      gameRef.current?.applyJoin(p);
      setSelfId(p.you);
      setRoom(p.room);
      setView('game');
      setBusy(false);
      setMatchEnd(null);
      requestAnimationFrame(() => { startGame(); });
    });
    return () => { off(); };
  }, [net, startGame]);

  useEffect(() => {
    const off = net.on('respawn', () => setDeadBy(null));
    return () => { off(); };
  }, [net]);

  const leave = () => {
    net.leaveRoom();
    gameRef.current?.dispose();
    gameRef.current = null;
    setView('menu');
    setRoom(null);
    setFeed([]);
    setDeadBy(null);
    setMatchEnd(null);
    setHud(EMPTY_HUD);
  };

  const guard = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true); setError(null);
    const r = await fn();
    if (!r.ok) { setError(r.error ?? 'Could not join'); setBusy(false); }
  };

  /* ---------------- render ---------------- */
  if (!profile) {
    const target = SERVER_URL || window.location.origin;
    return (
      <div className="loading">
        <div style={{ textAlign: 'center', maxWidth: 560, padding: '0 24px' }}>
          <div className="brand" style={{ justifyContent: 'center' }}><b>EDGE</b><span>//</span></div>
          {!bootFailed ? (
            <>
              <div className="bar"><i /></div>
              <p style={{ color: 'var(--dim)', marginTop: 16, fontSize: 13 }}>Connecting to server…</p>
            </>
          ) : (
            <>
              <h3 style={{ marginTop: 26, marginBottom: 10, fontSize: 19 }}>Can't reach the game server</h3>
              <p style={{ color: 'var(--dim)', fontSize: 13.5, lineHeight: 1.75 }}>
                Tried <b className="mono" style={{ color: 'var(--accent2)' }}>{target}</b> and got no answer.
                <br /><br />
                {net.kind === 'server'
                  ? 'Matches run on a Node server hosted separately from this client. Check that it is running and that VITE_SERVER_URL points at it.'
                  : 'Matches are hosted peer-to-peer, but /api/signal did not respond, so players cannot find each other. Check the function is deployed and that KV is configured.'}
              </p>
              <button className="btn primary" style={{ marginTop: 22 }}
                      onClick={() => { setBootFailed(false); net.reconnect(); setRetryTick((t) => t + 1); }}>
                Retry
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <canvas ref={canvasRef} style={{ display: view === 'game' ? 'block' : 'none' }} />

      {view === 'game' && (
        <>
          <Hud hud={hud} room={room} selfId={selfId} feed={feed} deadBy={deadBy} showBoard={showBoard} />
          {!locked && !matchEnd && (
            <div className="lock" onClick={() => { audio.start(); gameRef.current?.requestLock(); }}>
              <div className="hint">
                <h3>{room ? getMap(room.mapId).name : 'Loading'} · {room ? MODE_INFO[room.mode].label : ''}</h3>
                <p>
                  Click to lock the mouse and play<br /><br />
                  <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move · <kbd>Shift</kbd> sprint · <kbd>Ctrl</kbd> slide<br />
                  <kbd>Space</kbd> jump · tap again for a double jump<br />
                  <kbd>LMB</kbd> slash · <kbd>RMB</kbd> throw · <kbd>R</kbd> recall · <kbd>F</kbd> inspect<br />
                  <kbd>Tab</kbd> scoreboard · <kbd>Esc</kbd> release mouse
                </p>
                <div className="row" style={{ justifyContent: 'center', marginTop: 20, gap: 10 }}>
                  {room?.isPrivate && <span className="pill">Invite code <b className="code" style={{ color: 'var(--accent2)', marginLeft: 6 }}>{room.code}</b></span>}
                  <button className="btn ghost" onClick={(e) => { e.stopPropagation(); leave(); }}>Leave match</button>
                </div>
              </div>
            </div>
          )}
          {matchEnd && (
            <div className="board">
              <div className="panel" style={{ textAlign: 'center', padding: 36 }}>
                <div className="h1" style={{ marginBottom: 4 }}>{matchEnd.winner ? `${matchEnd.winner} wins` : 'Draw'}</div>
                <p style={{ color: 'var(--dim)', marginBottom: 22 }}>Next match starts automatically</p>
                <div className="row" style={{ justifyContent: 'center', gap: 12 }}>
                  <button className="btn primary" onClick={() => { setMatchEnd(null); gameRef.current?.requestLock(); }}>Stay in lobby</button>
                  <button className="btn ghost" onClick={leave}>Back to menu</button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {view === 'menu' && (
        <Menu
          profile={profile}
          connected={connected}
          online={online}
          settings={settings}
          busy={busy}
          error={error}
          onSettings={(s) => { setSettings(s); net.setSettings({ sens: s.sens, fov: s.fov }); }}
          onName={(n) => net.auth(n).then(setProfile)}
          onKnife={(k: KnifeId) => { net.setKnife(k); setProfile({ ...profile, knife: k }); gameRef.current?.setKnife(k); }}
          onPlay={(m: GameMode) => guard(() => net.quickplay(m))}
          onCreate={(m, mapId, priv, bots, botSkill) => guard(() => net.createRoom(m, priv, mapId, bots, botSkill))}
          onJoin={(c) => guard(() => net.joinRoom(c))}
          listLobbies={() => net.listLobbies()}
        />
      )}

      {toast && <div className="toast">{toast}</div>}
    </>
  );
}
