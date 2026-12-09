import { useEffect, useMemo, useRef, useState } from 'react';
import type { HudState } from '../game/Game.js';
import type { KillEvent, RoomState } from '../../shared/protocol.js';
import { MODE_INFO } from '../../shared/protocol.js';
import { getMap } from '../../shared/maps.js';

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function Crosshair({ hud }: { hud: HudState }) {
  const spread = 4 + Math.min(10, hud.speed * 0.42) + (hud.airborne ? 4 : 0);
  return (
    <>
      <div className="cross" style={{ width: 12 + spread * 2, height: 12 + spread * 2 }}>
        <i /><i /><i /><i /><i />
      </div>
      {hud.hitMarker > 0 && (
        <div className={`hitmark${hud.lethalMarker ? ' lethal' : ''}`}
             style={{ opacity: hud.hitMarker, transform: `translate(-50%,-50%) rotate(45deg) scale(${1.3 - hud.hitMarker * 0.3})` }}>
          <i /><i /><i /><i />
        </div>
      )}
    </>
  );
}

export function KillFeed({ feed, selfId }: { feed: KillEvent[]; selfId: string }) {
  const icon = (m: KillEvent['method']) => (m === 'throw' ? '🗡' : m === 'backstab' ? '⚡' : '🔪');
  return (
    <div className="feed">
      {feed.map((k, i) => (
        <div key={`${k.t}-${i}`} className={`feedrow${k.killer === selfId ? ' me' : ''}${k.victim === selfId ? ' vic' : ''}`}>
          <span className="k">{k.killerName}</span>
          <span className="ico">{icon(k.method)}</span>
          {k.headshot && <span className="tag gold">{k.method === 'backstab' ? 'BACK' : 'HEAD'}</span>}
          <span className="v">{k.victimName}</span>
        </div>
      ))}
    </div>
  );
}

export function Scoreboard({ room, selfId }: { room: RoomState; selfId: string }) {
  const teams = MODE_INFO[room.mode].teams;
  const sorted = [...room.players].sort((a, b) =>
    teams ? a.team - b.team || b.kills - a.kills : b.kills - a.kills || a.deaths - b.deaths);
  return (
    <div className="board">
      <div className="panel">
        <div className="head">
          <b style={{ fontSize: 18 }}>{MODE_INFO[room.mode].label}</b>
          <span className="tag">{getMap(room.mapId).name}</span>
          <span className="tag cyan">{room.code}</span>
          <div className="spacer" />
          {teams
            ? <span className="mono" style={{ fontSize: 18 }}>
                <span className="scoreA">{room.teamScore[0]}</span> — <span className="scoreB">{room.teamScore[1]}</span>
              </span>
            : <span className="mono" style={{ fontSize: 15, color: 'var(--dim)' }}>First to {room.scoreLimit}</span>}
        </div>
        <table>
          <thead>
            <tr>
              <th>Player</th><th className="num">K</th><th className="num">D</th>
              <th className="num">K/D</th><th className="num">Streak</th><th className="num">Ping</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((p) => (
              <tr key={p.id} className={p.id === selfId ? 'me' : ''}>
                <td>
                  {teams && <span className="teamdot" style={{ background: p.team === 0 ? 'var(--accent2)' : 'var(--accent)' }} />}
                  {p.name}{p.bot && <span className="tag" style={{ marginLeft: 8 }}>BOT</span>}{!p.connected && !p.bot && <span className="tag" style={{ marginLeft: 8 }}>DC</span>}
                </td>
                <td className="num">{p.kills}</td>
                <td className="num">{p.deaths}</td>
                <td className="num">{(p.kills / Math.max(1, p.deaths)).toFixed(2)}</td>
                <td className="num">{p.streak}</td>
                <td className="num">{p.ping}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function Hud({
  hud, room, selfId, feed, deadBy, showBoard,
}: {
  hud: HudState; room: RoomState | null; selfId: string;
  feed: KillEvent[]; deadBy: string | null; showBoard: boolean;
}) {
  const [flash, setFlash] = useState(false);
  const lastHp = useRef(hud.hp);
  useEffect(() => {
    if (hud.hp < lastHp.current) { setFlash(true); const t = setTimeout(() => setFlash(false), 220); return () => clearTimeout(t); }
    lastHp.current = hud.hp;
  }, [hud.hp]);

  const me = room?.players.find((p) => p.id === selfId);
  const teams = room ? MODE_INFO[room.mode].teams : false;
  const now = performance.now();

  const dirs = useMemo(
    () => hud.damageDir.map((d) => ({ a: Math.atan2(d.x, -d.z), o: 1 - (now - d.t) / 1200 })),
    [hud.damageDir, now],
  );

  return (
    <div className="hud">
      <div className="vignette" />
      <div className={`hurtflash${flash || hud.hp < 35 ? ' on' : ''}`}
           style={{ opacity: flash ? 1 : hud.hp < 35 ? (35 - hud.hp) / 70 : 0 }} />

      {hud.alive && <Crosshair hud={hud} />}

      <div className="dmgdir">
        {dirs.map((d, i) => (
          <i key={i} style={{ transform: `rotate(${d.a}rad)`, opacity: Math.max(0, d.o) }} />
        ))}
      </div>

      {room && (
        <div className="hud-top">
          <span className="modechip">{MODE_INFO[room.mode].label}</span>
          {teams ? (
            <>
              <span className="scoreA">{room.teamScore[0]}</span>
              <span className="timer">{room.phase === 'warmup' ? 'WARMUP' : fmt(room.timeLeft)}</span>
              <span className="scoreB">{room.teamScore[1]}</span>
            </>
          ) : (
            <>
              <span className="timer">{room.phase === 'warmup' ? 'WARMUP' : fmt(room.timeLeft)}</span>
              <span className="modechip">{me?.kills ?? 0} / {room.scoreLimit}</span>
            </>
          )}
          <span className="modechip">{room.players.filter((p) => p.connected).length === 1 ? '1 player' : `${room.players.filter((p) => p.connected).length} players`}</span>
        </div>
      )}

      <KillFeed feed={feed} selfId={selfId} />

      <div className={`statechip${hud.sliding ? ' on' : ''}`}>SLIDING</div>

      <div className="hud-bl">
        <div className="hpwrap">
          <div className="hpnum" style={{ color: hud.hp < 35 ? 'var(--accent)' : undefined }}>
            {Math.max(0, Math.round(hud.hp))}
          </div>
          <div className={`hpbar${hud.hp < 35 ? ' low' : ''}`}>
            <i style={{ width: `${Math.max(0, hud.hp)}%` }} />
          </div>
        </div>
      </div>

      <div className="hud-br">
        <div className="speedo">
          <b>{hud.speed.toFixed(1)}</b>
          <span>m/s</span>
        </div>
        <div className="knives">
          <i className={hud.knives > 0 ? '' : 'empty'} />
        </div>
      </div>

      <div style={{ position: 'absolute', left: 34, top: 24, display: 'flex', gap: 10 }}>
        <span className="pill"><i className="dot" style={{ background: hud.ping < 80 ? 'var(--good)' : hud.ping < 160 ? 'var(--warn)' : 'var(--accent)' }} />{Math.round(hud.ping)} ms</span>
        <span className="pill">{Math.round(hud.fps)} fps{hud.fpsCap ? ` · cap ${hud.fpsCap}` : ''}</span>
      </div>

      {!hud.alive && deadBy && (
        <div className="deathscreen">
          <div style={{ textAlign: 'center' }}>
            <h2>ELIMINATED</h2>
            <p>by <b style={{ color: 'var(--accent)' }}>{deadBy}</b></p>
            <div className="count">{Math.ceil(hud.respawnIn)}</div>
            <p style={{ marginTop: 10 }}>Respawning…</p>
          </div>
        </div>
      )}

      {showBoard && room && <Scoreboard room={room} selfId={selfId} />}
    </div>
  );
}
