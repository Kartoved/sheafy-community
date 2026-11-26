import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useSkillStats, PERSONAL_FEED_KEY } from '../db/useSkillStats';
import { useInbox, type InboxItem } from '../db/useInbox';
import { useDecryptedNotes } from '../db/useDecryptedNotes';
import { useStreak } from '../hooks/useStreak';
import { useRpgMode } from '../hooks/useRpgMode';
import { useCrypto } from '../crypto/CryptoContext';
import { MAX_FREEZES, MULTIPLIER_CAP } from '../utils/streak';
import { computeProfileStats } from '../utils/profileStats';
import { formatShortDate } from '../utils/calendar';
import { pluralRu } from '../utils/pluralRu';
import { IconArrowLeft, StreakFlame, FreezeCrystal, XpBolt } from '../components/icons';
import { WeekTiles, ActivityHeatmap, FlowChart, AllTime } from './ProfileStats';

interface Feed {
  id: string;
  name: string;
  color?: string | null;
}

interface OverviewScreenProps {
  feeds: Feed[];
  onBack: () => void;
  onNavigateToNote: (noteId: string, feedId: string | null) => void;
}

// XP → level. Each level costs 100 * level XP.
function levelFor(xp: number): { level: number; intoLevel: number; nextCost: number } {
  let level = 1;
  let remaining = xp;
  while (true) {
    const cost = 100 * level;
    if (remaining < cost) return { level, intoLevel: remaining, nextCost: cost };
    remaining -= cost;
    level += 1;
  }
}

const FILTER_KEY = 'sn_overview_feed_filter';

const sectionTitle: React.CSSProperties = {
  margin: 0, fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--text-faint)',
};

// The profile answers «what am I growing» — Дела answer «what to do today».
// So quests live inside their skill here, not as a second to-do list by date.
export const OverviewScreen: React.FC<OverviewScreenProps> = ({ feeds, onBack, onNavigateToNote }) => {
  const { totals, grandTotalXp, feedIds: skillFeedIds } = useSkillStats();
  const inbox = useInbox();
  const notes = useDecryptedNotes();
  const streak = useStreak();
  const [rpg] = useRpgMode();
  const { nickname, setNickname, nostrPubKey } = useCrypto();

  const [editingName, setEditingName] = useState(false);
  const [nameInput, setNameInput] = useState(nickname);
  const nameRef = useRef<HTMLInputElement>(null);

  // Persisted feed filter for skills section ('' = all feeds aggregated).
  const [feedFilter, setFeedFilter] = useState<string>(() => localStorage.getItem(FILTER_KEY) || '');
  useEffect(() => { localStorage.setItem(FILTER_KEY, feedFilter); }, [feedFilter]);

  useEffect(() => {
    if (editingName) nameRef.current?.focus();
  }, [editingName]);

  const stats = useMemo(
    () => computeProfileStats(notes, nostrPubKey, streak.days),
    [notes, nostrPubKey, streak.days],
  );

  // Compute hero stats. When a feed filter is active, recalculate LVL from
  // filtered skill XP. With no filter — global aggregate.
  const filteredTotals = feedFilter
    ? totals
        .map(t => {
          const key = feedFilter === PERSONAL_FEED_KEY ? PERSONAL_FEED_KEY : feedFilter;
          const xp = t.byFeed[key] || 0;
          if (xp === 0) return null;
          return { ...t, totalXp: xp };
        })
        .filter(Boolean) as typeof totals
    : totals;
  const filteredXp = filteredTotals.reduce((s, t) => s + t.totalXp, 0);
  const { level: userLevel, intoLevel: userInto, nextCost: userNext } =
    feedFilter ? levelFor(filteredXp) : levelFor(grandTotalXp);
  const userPct = Math.min(100, (userInto / userNext) * 100);

  // Quests (active tasks with a skill) grouped by skill, soonest first — the
  // inbox groups already run overdue → today → … → no date.
  const questsBySkill = useMemo(() => {
    const m = new Map<string, InboxItem[]>();
    for (const g of inbox.groups) for (const it of g.items) {
      if (!it.skill) continue;
      if (feedFilter && (it.feedId ?? PERSONAL_FEED_KEY) !== feedFilter) continue;
      const list = m.get(it.skill);
      if (list) list.push(it); else m.set(it.skill, [it]);
    }
    return m;
  }, [inbox, feedFilter]);

  // Skills with XP, plus skills that only have quests so far (no XP yet).
  const skillRows = useMemo(() => {
    const rows = filteredTotals.map(t => ({ name: t.name, totalXp: t.totalXp, doneCount: t.doneCount }));
    for (const name of questsBySkill.keys()) {
      if (!rows.some(r => r.name === name)) rows.push({ name, totalXp: 0, doneCount: 0 });
    }
    return rows;
  }, [filteredTotals, questsBySkill]);

  const submitName = () => {
    const v = nameInput.trim();
    if (v) setNickname(v);
    setEditingName(false);
  };

  const feedById = new Map(feeds.map(f => [f.id, f]));
  const availableFeedFilters = [
    { key: '',                  label: 'Все потоки' },
    { key: PERSONAL_FEED_KEY,   label: 'Личный' },
    ...skillFeedIds
      .filter(fid => feedById.has(fid))
      .map(fid => ({ key: fid, label: feedById.get(fid)!.name })),
  ];

  const mono: React.CSSProperties = { fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--text)' };

  return (
    <div className="overview-screen" style={{
      position: 'fixed',
      top: 0, left: 0, right: 0, bottom: 0,
      zIndex: 1500,
      background: 'var(--bg)',
      color: 'var(--text)',
      fontFamily: 'var(--font-body)',
      display: 'flex',
      flexDirection: 'column',
      overflow: 'hidden',
    }}>
      {/* ── Header ── */}
      <div className="ov-header" style={{
        flexShrink: 0,
        display: 'flex', alignItems: 'center', gap: '10px',
        padding: '14px 18px',
        borderBottom: '1px solid var(--line)',
        background: 'var(--bg)',
      }}>
        <button
          className="overview-back-btn"
          title="Назад"
          aria-label="Назад"
          onClick={onBack}
          style={{
            background: 'none', border: 'none', cursor: 'pointer',
            padding: '2px 4px', margin: '-2px -4px',
            color: 'var(--text-muted)', display: 'flex', alignItems: 'center',
          }}
        >
          <IconArrowLeft size={16} />
        </button>
        <span style={{ fontSize: '0.92rem', fontWeight: 600, letterSpacing: '-0.01em' }}>
          Профиль
        </span>
      </div>

      {/* ── Body ── */}
      <div style={{
        flex: 1, overflowY: 'auto',
        padding: '20px 18px 40px',
        maxWidth: '720px', margin: '0 auto', width: '100%',
        display: 'flex', flexDirection: 'column', gap: '28px',
      }}>

        {/* ── Hero: who I am, level, streak in one row ── */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
          <div className="ov-hero-avatar" style={{
            width: '52px', height: '52px', borderRadius: '50%', flexShrink: 0,
            background: 'var(--accent-bg)', border: '1px solid var(--line-strong)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            fontSize: '1.1rem', fontWeight: 700, color: 'var(--accent)',
            fontFamily: 'var(--font-mono)',
          }}>
            {nickname.slice(0, 2).toUpperCase()}
          </div>

          <div style={{ flex: 1, minWidth: 0 }}>
            {editingName ? (
              <input
                ref={nameRef}
                value={nameInput}
                onChange={e => setNameInput(e.target.value)}
                onBlur={submitName}
                onKeyDown={e => { if (e.key === 'Enter') submitName(); if (e.key === 'Escape') { setNameInput(nickname); setEditingName(false); } }}
                style={{
                  fontSize: '1.05rem', fontWeight: 600, fontFamily: 'var(--font-body)',
                  background: 'var(--bg-hover)', border: '1px solid var(--accent)',
                  borderRadius: '6px', color: 'var(--text)', padding: '3px 8px',
                  outline: 'none', width: '100%', maxWidth: '240px',
                }}
              />
            ) : (
              <div
                onClick={() => { setNameInput(nickname); setEditingName(true); }}
                title="Нажми чтобы изменить"
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'text', fontSize: '1.05rem', fontWeight: 600 }}
              >
                {nickname}
                <span style={{ fontSize: '0.65rem', color: 'var(--text-faint)' }}>✎</span>
              </div>
            )}

            {rpg && (
              <>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: '10px', marginTop: '4px' }}>
                  <span style={{ fontSize: '1.4rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--accent)', lineHeight: 1 }}>
                    LVL {userLevel}
                  </span>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-faint)' }}>
                    {feedFilter ? filteredXp : grandTotalXp} XP
                  </span>
                </div>
                <div className="ov-xp-bar" style={{ height: '4px', borderRadius: '2px', background: 'var(--line)', overflow: 'hidden', marginTop: '6px', maxWidth: '240px' }}>
                  <div className="ov-xp-bar-fill" style={{ height: '100%', width: `${userPct}%`, background: 'var(--accent)', transition: 'width 0.5s ease' }} />
                </div>
                <div style={{ fontSize: '0.6rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)', marginTop: '4px' }}>
                  {userInto} / {userNext} XP до LVL {userLevel + 1}
                </div>

                {/* Streak, folded into the hero: three numbers don't need three cards */}
                <div className="ov-streak-row" style={{ display: 'flex', alignItems: 'center', gap: '14px', marginTop: '10px', fontSize: '0.72rem', color: 'var(--text-faint)', flexWrap: 'wrap' }}>
                  <span title={`Стрик · рекорд ${streak.state.longest}`} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <StreakFlame size={14} active={streak.state.current > 0} />
                    <span style={mono}>{streak.state.current}</span> {pluralRu(streak.state.current, ['день', 'дня', 'дней'])} подряд
                  </span>
                  <span title={`Заморозки: макс ${MAX_FREEZES}, +1 за каждые 7 дней стрика`} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <FreezeCrystal size={13} active={streak.state.freezes > 0} />
                    <span style={mono}>{streak.state.freezes}</span>/{MAX_FREEZES}
                  </span>
                  <span title={`Бонус к XP за задачи, до +${MULTIPLIER_CAP}%`} style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                    <XpBolt size={13} active={streak.multiplier > 0} />
                    <span style={{ ...mono, color: streak.multiplier > 0 ? 'var(--sn-success, #4ade80)' : 'var(--text-faint)' }}>+{streak.multiplier}%</span>
                  </span>
                  <span style={{ fontFamily: 'var(--font-mono)' }}>рекорд {streak.state.longest}</span>
                </div>
              </>
            )}
          </div>
        </div>

        <WeekTiles week={stats.week} rpg={rpg} />
        <ActivityHeatmap heatmap={stats.heatmap} />
        <FlowChart flow={stats.flow} />

        {/* ── Skills, with their quests inside ── */}
        {rpg && (
          <section>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: '10px' }}>
              <h2 style={sectionTitle}>Скиллы</h2>
              <span style={{ fontSize: '0.7rem', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>
                {skillRows.length}
              </span>
            </div>

            {availableFeedFilters.length > 2 && (
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
                {availableFeedFilters.map(f => {
                  const active = feedFilter === f.key;
                  return (
                    <button
                      key={f.key}
                      className="ov-feed-filter-btn"
                      data-active={active ? '1' : '0'}
                      onClick={() => setFeedFilter(f.key)}
                      style={{
                        background: active ? 'var(--text)' : 'transparent',
                        color: active ? 'var(--bg)' : 'var(--text-sub)',
                        border: '1px solid ' + (active ? 'var(--text)' : 'var(--line)'),
                        borderRadius: '12px', padding: '3px 10px', fontSize: '0.7rem',
                        cursor: 'pointer', fontFamily: 'var(--font-body)', transition: 'all 0.12s',
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            )}

            {skillRows.length === 0 ? (
              <div style={{
                padding: '24px 16px', border: '1px dashed var(--line)', borderRadius: '8px',
                textAlign: 'center', fontSize: '0.82rem', color: 'var(--text-faint)', lineHeight: 1.5,
              }}>
                Привяжи скилл к задаче через 🎯 — она станет квестом, а за «Готово» начнёт капать XP.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {skillRows.map(t => {
                  const { level, intoLevel, nextCost } = levelFor(t.totalXp);
                  const pct = Math.min(100, (intoLevel / nextCost) * 100);
                  const weekXp = feedFilter ? null : stats.skillXpThisWeek.get(t.name) ?? 0;
                  const quests = questsBySkill.get(t.name) ?? [];
                  const next = quests[0];
                  return (
                    <div key={t.name} className="ov-skill-card" style={{ padding: '10px 12px', border: '1px solid var(--line)', borderRadius: '8px', background: 'var(--bg)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '5px', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', flex: 1, minWidth: 0 }}>
                          <span style={{ fontSize: '0.92rem', fontWeight: 600, fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {t.name}
                          </span>
                          <span style={{ fontSize: '0.65rem', color: 'var(--text-faint)', flexShrink: 0 }}>lvl {level}</span>
                        </div>
                        {weekXp !== null && (
                          <span style={{ fontSize: '0.66rem', fontFamily: 'var(--font-mono)', color: weekXp > 0 ? 'var(--sn-success, #60b888)' : 'var(--text-faint)', flexShrink: 0 }}>
                            {weekXp > 0 ? `+${weekXp} за неделю` : 'на неделе —'}
                          </span>
                        )}
                        <span style={{ fontSize: '0.78rem', fontFamily: 'var(--font-mono)', color: 'var(--accent)', fontWeight: 600, flexShrink: 0 }}>
                          {t.totalXp} XP
                        </span>
                      </div>
                      <div className="ov-xp-bar" style={{ height: '4px', background: 'var(--line)', borderRadius: '2px', overflow: 'hidden' }}>
                        <div className="ov-xp-bar-fill" style={{ height: '100%', width: `${pct}%`, background: 'var(--accent)', transition: 'width 0.3s ease' }} />
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.64rem', color: 'var(--text-faint)', marginTop: '6px', alignItems: 'baseline' }}>
                        {next ? (
                          <button
                            className="ov-quest-item"
                            onClick={() => onNavigateToNote(next.id, next.feedId)}
                            title="Открыть квест"
                            style={{
                              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                              color: 'var(--text-sub)', fontSize: 'inherit', fontFamily: 'inherit',
                              textAlign: 'left', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                            }}
                          >
                            {quests.length} {pluralRu(quests.length, ['квест', 'квеста', 'квестов'])} · ближайший: {next.text}
                            {next.date ? ` — ${formatShortDate(next.date)}` : ''}
                          </button>
                        ) : (
                          <span>нет активных квестов</span>
                        )}
                        <span style={{ fontFamily: 'var(--font-mono)', flexShrink: 0 }}>{intoLevel} / {nextCost}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <AllTime allTime={stats.allTime} />
      </div>
    </div>
  );
};
