// Settings → "AI-чат": the OpenRouter key and the model.

import React, { useMemo, useState } from 'react';
import { useAiSettings } from './aiSettings';
import { useModels } from './useModels';
import { showToast } from '../components/Toast';

const perMillion = (usdPerToken: number) =>
  usdPerToken ? `$${(usdPerToken * 1_000_000).toFixed(usdPerToken * 1_000_000 < 1 ? 2 : 1)}/M` : 'бесплатно';

export const AiSettingsSection: React.FC = () => {
  const { apiKey, model, setApiKey, setModel } = useAiSettings();
  const { models, loading, error, retry } = useModels(true);
  const [draftKey, setDraftKey] = useState('');
  const [query, setQuery] = useState('');

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return models
      .filter(m => !q || m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
      .slice(0, 40);
  }, [models, query]);

  const current = models.find(m => m.id === model);
  // OpenRouter ids are `vendor/model[:variant]`. Offer a typed one as-is, so a
  // model can be picked even when the list can't be loaded.
  const typedId = query.trim();
  const canUseTyped = /^[\w.-]+\/[\w.:-]+$/.test(typedId) && !matches.some(m => m.id === typedId);

  const pick = async (id: string) => { await setModel(id); setQuery(''); };

  const saveKey = async () => {
    const k = draftKey.trim();
    if (!k) return;
    try {
      await setApiKey(k);
      setDraftKey('');
      showToast('Ключ сохранён (зашифрован)', 'success');
    } catch {
      showToast('Не удалось сохранить ключ', 'error');
    }
  };

  return (
    <div className="ai-settings">
      <p className="ai-settings-note">
        Чат по текущему потоку через вашу модель на OpenRouter. Отправляется только содержимое
        открытого потока и только когда вы задаёте вопрос. Общие потоки не отправляются никогда.
        Запросы идут к провайдерам, которые не хранят данные.
      </p>

      <label className="ai-settings-label">Ключ OpenRouter</label>
      {apiKey ? (
        <div className="ai-settings-row">
          <code className="ai-settings-key">sk-…{apiKey.slice(-4)}</code>
          <button className="ai-chat-btn" onClick={async () => { await setApiKey(''); showToast('Ключ удалён на всех устройствах', 'info'); }}>
            Удалить
          </button>
        </div>
      ) : (
        <div className="ai-settings-row">
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="ai-settings-input"
            placeholder="sk-or-v1-…"
            value={draftKey}
            onChange={e => setDraftKey(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') void saveKey(); }}
          />
          <button className="ai-chat-btn primary" onClick={saveKey} disabled={!draftKey.trim()}>Сохранить</button>
        </div>
      )}
      <div className="ai-settings-hint">
        Ключ шифруется вашим мастер-ключом и синхронизируется между устройствами.
        Получить: <a href="https://openrouter.ai/keys" target="_blank" rel="noopener noreferrer">openrouter.ai/keys</a>
      </div>

      <label className="ai-settings-label" style={{ marginTop: 16 }}>Модель</label>
      <div className="ai-settings-hint" style={{ marginTop: 0, marginBottom: 6 }}>
        {model
          ? <>Выбрана: <b>{current?.name ?? model}</b>{current && !current.supportsTools ? ' — без инструментов, большие потоки не потянет' : ''}</>
          : 'Не выбрана'}
      </div>
      <input
        className="ai-settings-input"
        placeholder={error ? 'ID модели, например deepseek/deepseek-chat' : 'Поиск: claude, gpt, hermes, deepseek…'}
        value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && canUseTyped) void pick(typedId); }}
      />
      {error && (
        <div className="ai-settings-row ai-settings-error">
          <span>Список моделей не загрузился: {error} Можно вписать ID модели вручную.</span>
          <button className="ai-chat-btn" onClick={retry} disabled={loading}>Повторить</button>
        </div>
      )}
      {loading && !error && <div className="ai-settings-hint">Загружаю список моделей…</div>}
      {query.trim() && (
        <div className="ai-settings-models">
          {canUseTyped && (
            <button className="ai-settings-model" onClick={() => pick(typedId)}>
              <span className="ai-settings-model-name">Использовать «{typedId}»</span>
              <span className="ai-settings-model-meta">ID модели как есть, с openrouter.ai/models</span>
            </button>
          )}
          {matches.length === 0 && !canUseTyped && (
            <div className="ai-settings-hint" style={{ padding: '8px 10px', marginTop: 0 }}>
              {models.length === 0
                ? 'Список пуст — впиши ID целиком, например deepseek/deepseek-chat'
                : 'Ничего не найдено'}
            </div>
          )}
          {matches.map(m => (
            <button
              key={m.id}
              className={`ai-settings-model${m.id === model ? ' active' : ''}`}
              onClick={() => pick(m.id)}
            >
              <span className="ai-settings-model-name">{m.name}</span>
              <span className="ai-settings-model-meta">
                {m.id} · {Math.round(m.contextLength / 1000)}k · {perMillion(m.promptPrice)}
                {m.supportsTools ? '' : ' · без инструментов'}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

export default AiSettingsSection;
