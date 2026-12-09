import { useEffect, useState } from 'react';
import { BOT_SKILLS, type BotSkillName } from '../../shared/Bot.js';
import { KNIVES, MODE_INFO, type GameMode, type KnifeId, type LobbyInfo, type Profile } from '../../shared/protocol.js';
import { MAP_LIST } from '../../shared/maps.js';
import { KnifePreview } from './KnifePreview.js';
import { SERVER_URL } from '../game/Net.js';
import { audio } from '../game/Audio.js';

export type FpsCap = 'auto' | '30' | '60' | 'off';
export type Settings = { sens: number; fov: number; quality: 'low' | 'medium' | 'high'; volume: number; invertY: boolean; fpsCap: FpsCap };

type Props = {
  profile: Profile;
  connected: boolean;
  online: { rooms: number; players: number };
  settings: Settings;
  onSettings: (s: Settings) => void;
  onName: (n: string) => void;
  onKnife: (k: KnifeId) => void;
  onPlay: (mode: GameMode) => void;
  onCreate: (mode: GameMode, mapId: string | undefined, isPrivate: boolean, bots: number, botSkill: number) => void;
  onJoin: (code: string) => void;
  listLobbies: () => Promise<LobbyInfo[]>;
  error: string | null;
  busy: boolean;
};

const rarityClass: Record<string, string> = { common: '', rare: 'cyan', elite: 'red', mythic: 'violet' };

export function Menu(p: Props) {
  const [tab, setTab] = useState<'play' | 'loadout' | 'stats' | 'settings'>('play');
  const click = () => audio.uiClick();
  return (
    <div className="shell">
      <div className="topbar">
        <div className="brand">
          <b>EDGE</b><span>//</span><small>knife combat</small>
        </div>
        <div className="spacer" />
        <div className="pill"><i className={`dot${p.connected ? '' : ' off'}`} />{p.connected ? 'Online' : 'Offline'}</div>
        <div className="pill">{p.online.players} in matches · {p.online.rooms} lobbies</div>
        <div className="pill">{p.profile.name}</div>
      </div>

      <div className="nav">
        {(['play', 'loadout', 'stats', 'settings'] as const).map((t) => (
          <button key={t} className={tab === t ? 'on' : ''} onClick={() => { click(); setTab(t); }}>{t}</button>
        ))}
      </div>

      <div className="body" key={tab}>
        <div className="wrap">
          {tab === 'play' && <PlayTab {...p} />}
          {tab === 'loadout' && <LoadoutTab {...p} />}
          {tab === 'stats' && <StatsTab profile={p.profile} />}
          {tab === 'settings' && <SettingsTab {...p} />}
        </div>
      </div>
    </div>
  );
}

function PlayTab(p: Props) {
  const [mode, setMode] = useState<GameMode>('ffa');
  const [code, setCode] = useState('');
  const [lobbies, setLobbies] = useState<LobbyInfo[]>([]);
  const [mapId, setMapId] = useState<string>('');
  const [bots, setBots] = useState(3);
  const [botSkill, setBotSkill] = useState<BotSkillName>('normal');

  useEffect(() => {
    let alive = true;
    const poll = async () => { const l = await p.listLobbies(); if (alive) setLobbies(l); };
    poll();
    const t = setInterval(poll, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [p.connected]);

  return (
    <>
      <div className="h1">Play</div>
      <div className="sub">Server-authoritative matches. Invite friends with a private code.</div>

      <div className="grid g4" style={{ marginBottom: 26 }}>
        {(Object.keys(MODE_INFO) as GameMode[]).map((m) => (
          <div key={m} className={`card click${mode === m ? ' sel' : ''}`} onClick={() => { audio.uiClick(); setMode(m); }}>
            <div className="row" style={{ marginBottom: 8 }}>
              <h3>{MODE_INFO[m].label}</h3>
              <div className="spacer" />
              <span className="tag">{MODE_INFO[m].players}p</span>
            </div>
            <p>{MODE_INFO[m].desc}</p>
          </div>
        ))}
      </div>

      <div className="row" style={{ gap: 14, marginBottom: 10, flexWrap: 'wrap' }}>
        {mode === 'practice' ? (
          <button className="btn primary big" disabled={!p.connected || p.busy}
                  onClick={() => { audio.start(); p.onCreate('practice', mapId || undefined, true, bots, BOT_SKILLS[botSkill]); }}>
            {p.busy ? 'Starting…' : bots > 0 ? `Play offline · ${bots} bot${bots > 1 ? 's' : ''}` : 'Play offline · solo'}
          </button>
        ) : (
          <button className="btn primary big" disabled={!p.connected || p.busy} onClick={() => { audio.start(); p.onPlay(mode); }}>
            {p.busy ? 'Connecting…' : `Find match · ${MODE_INFO[mode].label}`}
          </button>
        )}
        <button className="btn ghost" disabled={!p.connected || p.busy}
                onClick={() => { audio.start(); p.onCreate(mode, mapId || undefined, true, bots, BOT_SKILLS[botSkill]); }}>
          Create private lobby
        </button>
        <select value={botSkill} onChange={(e) => setBotSkill(e.target.value as BotSkillName)}
                disabled={bots === 0} title="Bot difficulty"
                style={{ background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 7, padding: '12px 14px', opacity: bots === 0 ? 0.45 : 1 }}>
          {(Object.keys(BOT_SKILLS) as BotSkillName[]).map((k) => (
            <option key={k} value={k}>{k[0].toUpperCase() + k.slice(1)}</option>
          ))}
        </select>
        <select value={bots} onChange={(e) => setBots(Number(e.target.value))}
                title="AI opponents — offline practice and private lobbies only"
                style={{ background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 7, padding: '12px 14px' }}>
          {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
            <option key={n} value={n}>{n === 0 ? 'No bots' : `${n} bot${n > 1 ? 's' : ''}`}</option>
          ))}
        </select>
        <select value={mapId} onChange={(e) => setMapId(e.target.value)}
                style={{ background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 7, padding: '12px 14px' }}>
          <option value="">Map: auto</option>
          {MAP_LIST.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select>
      </div>
      {p.error && <div className="err">{p.error}</div>}

      <div className="sep" />

      <div className="grid g2">
        <div>
          <h3 style={{ marginBottom: 12 }}>Join with a code</h3>
          <div className="row">
            <input className="code" type="text" placeholder="ABCDE" maxLength={5} value={code}
                   onChange={(e) => setCode(e.target.value.toUpperCase())}
                   style={{ background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 7, padding: '13px 16px', width: 160, fontSize: 18 }} />
            <button className="btn ghost" disabled={code.length < 4 || p.busy} onClick={() => { audio.start(); p.onJoin(code); }}>Join</button>
          </div>
        </div>
        <div>
          <h3 style={{ marginBottom: 12 }}>Open lobbies</h3>
          <div className="lobbylist">
            {lobbies.length === 0 && <p style={{ color: 'var(--dim)', fontSize: 13 }}>No public lobbies right now — start one and the next player will be matched into it.</p>}
            {lobbies.map((l) => (
              <div key={l.code} className="lobbyrow">
                <span className="code">{l.code}</span>
                <span className="tag">{MODE_INFO[l.mode].label}</span>
                <span className="tag cyan">{MAP_LIST.find((m) => m.id === l.mapId)?.name ?? l.mapId}</span>
                <div className="spacer" />
                <span className="mono" style={{ color: 'var(--dim)' }}>{l.players}/{l.max}</span>
                <button className="btn ghost" style={{ padding: '8px 16px' }} disabled={l.players >= l.max || p.busy}
                        onClick={() => { audio.start(); p.onJoin(l.code); }}>Join</button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="sep" />
      <h3 style={{ marginBottom: 12 }}>Maps</h3>
      <div className="grid g3">
        {MAP_LIST.map((m) => (
          <div key={m.id} className="card">
            <div className="row" style={{ marginBottom: 6 }}>
              <h3>{m.name}</h3><div className="spacer" />
              <span className="tag">{m.id === 'dune' ? 'outdoor' : 'indoor'}</span>
            </div>
            <p>{m.blurb}</p>
          </div>
        ))}
      </div>
    </>
  );
}

function LoadoutTab(p: Props) {
  return (
    <>
      <div className="h1">Loadout</div>
      <div className="sub">Unlock knives by getting eliminations. Each one changes swing speed and throw power.</div>
      <div className="grid g3">
        {KNIVES.map((k) => {
          const unlocked = p.profile.unlocked.includes(k.id);
          const sel = p.profile.knife === k.id;
          return (
            <div key={k.id} className={`card click${sel ? ' sel' : ''}`}
                 style={{ opacity: unlocked ? 1 : 0.5 }}
                 onClick={() => { if (unlocked) { audio.uiClick(); p.onKnife(k.id); } }}>
              <div className="knifeview"><KnifePreview id={k.id} /></div>
              <div className="row" style={{ marginBottom: 6 }}>
                <h3>{k.name}</h3><div className="spacer" />
                <span className={`tag ${rarityClass[k.rarity]}`}>{k.rarity}</span>
              </div>
              <p>{k.desc}</p>
              <div className="row" style={{ marginTop: 12, gap: 16, fontSize: 12, color: 'var(--dim)' }}>
                <span>SWING <b className="mono" style={{ color: 'var(--text)' }}>{k.speedMult.toFixed(2)}×</b></span>
                <span>THROW <b className="mono" style={{ color: 'var(--text)' }}>{k.throwMult.toFixed(2)}×</b></span>
              </div>
              {!unlocked && <div className="err" style={{ fontSize: 12 }}>
                Locked — {k.id === 'cleaver' ? '10' : k.id === 'karambit' ? '25' : '60'} career eliminations
              </div>}
              {sel && <div style={{ marginTop: 12 }}><span className="tag red">equipped</span></div>}
            </div>
          );
        })}
      </div>
    </>
  );
}

function StatsTab({ profile }: { profile: Profile }) {
  const [board, setBoard] = useState<any[]>([]);
  useEffect(() => { fetch(`${SERVER_URL}/api/leaderboard`).then((r) => r.json()).then(setBoard).catch(() => {}); }, []);
  const kd = (profile.kills / Math.max(1, profile.deaths)).toFixed(2);
  const hrs = (profile.timePlayed / 3600).toFixed(1);
  return (
    <>
      <div className="h1">{profile.name}</div>
      <div className="sub">Career statistics. Your profile persists on the server across sessions.</div>
      <div className="grid g4" style={{ marginBottom: 26 }}>
        {[['Eliminations', profile.kills], ['Deaths', profile.deaths], ['K/D', kd], ['Best streak', profile.bestStreak],
          ['Matches', profile.matches], ['Wins', profile.wins],
          ['Win rate', `${profile.matches ? Math.round((profile.wins / profile.matches) * 100) : 0}%`],
          ['Hours', hrs]].map(([l, v]) => (
          <div className="card stat" key={l as string}><b>{v as any}</b><span>{l as string}</span></div>
        ))}
      </div>
      <h3 style={{ marginBottom: 12 }}>Server leaderboard</h3>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <table>
          <thead><tr><th>#</th><th>Player</th><th className="num">Kills</th><th className="num">K/D</th><th className="num">Wins</th></tr></thead>
          <tbody>
            {board.length === 0 && <tr><td colSpan={5} style={{ color: 'var(--dim)' }}>No completed matches yet.</td></tr>}
            {board.map((r, i) => (
              <tr key={i} className={r.name === profile.name ? 'me' : ''}>
                <td className="mono">{i + 1}</td><td>{r.name}</td>
                <td className="num">{r.kills}</td>
                <td className="num">{(r.kills / Math.max(1, r.deaths)).toFixed(2)}</td>
                <td className="num">{r.wins}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function SettingsTab(p: Props) {
  const s = p.settings;
  const [name, setName] = useState(p.profile.name);
  return (
    <>
      <div className="h1">Settings</div>
      <div className="sub">Saved to your profile on the server.</div>
      <div className="grid g2">
        <div className="card">
          <h3 style={{ marginBottom: 16 }}>Controls</h3>
          <div className="field">
            <label>Mouse sensitivity · {s.sens.toFixed(2)}</label>
            <input type="range" min={0.2} max={3} step={0.05} value={s.sens}
                   onChange={(e) => p.onSettings({ ...s, sens: +e.target.value })} />
          </div>
          <div className="field">
            <label>Field of view · {s.fov}°</label>
            <input type="range" min={70} max={115} step={1} value={s.fov}
                   onChange={(e) => p.onSettings({ ...s, fov: +e.target.value })} />
          </div>
          <div className="field">
            <label><input type="checkbox" checked={s.invertY} style={{ marginRight: 8 }}
                          onChange={(e) => p.onSettings({ ...s, invertY: e.target.checked })} />Invert Y axis</label>
          </div>
          <div className="sep" />
          <h3 style={{ marginBottom: 12 }}>Keybinds</h3>
          <p style={{ color: 'var(--dim)', fontSize: 13, lineHeight: 1.9 }}>
            <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> move · <kbd>Shift</kbd> sprint · <kbd>Ctrl</kbd> slide / crouch<br />
            <kbd>Space</kbd> jump (tap again mid-air to double jump)<br />
            <kbd>LMB</kbd> slash · <kbd>RMB</kbd>/<kbd>Q</kbd> throw · <kbd>R</kbd> recall · <kbd>F</kbd> inspect · <kbd>Tab</kbd> scoreboard
          </p>
        </div>
        <div className="card">
          <h3 style={{ marginBottom: 16 }}>Video &amp; audio</h3>
          <div className="field">
            <label>Quality</label>
            <select value={s.quality} onChange={(e) => p.onSettings({ ...s, quality: e.target.value as any })}>
              <option value="low">Low — no shadows, 1× pixel ratio</option>
              <option value="medium">Medium</option>
              <option value="high">High — shadows, AO, bloom</option>
            </select>
          </div>
          <div className="field">
            <label>Frame rate</label>
            <select value={s.fpsCap} onChange={(e) => p.onSettings({ ...s, fpsCap: e.target.value as FpsCap })}>
              <option value="auto">Auto — 60, drops to 30 on slower machines</option>
              <option value="60">Locked 60</option>
              <option value="30">Locked 30</option>
              <option value="off">Uncapped</option>
            </select>
          </div>
          <div className="field">
            <label>Master volume · {Math.round(s.volume * 100)}%</label>
            <input type="range" min={0} max={1} step={0.05} value={s.volume}
                   onChange={(e) => p.onSettings({ ...s, volume: +e.target.value })} />
          </div>
          <div className="sep" />
          <h3 style={{ marginBottom: 12 }}>Profile</h3>
          <div className="field">
            <label>Display name</label>
            <input type="text" maxLength={16} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <button className="btn ghost" onClick={() => p.onName(name)}>Save name</button>
        </div>
      </div>
    </>
  );
}
