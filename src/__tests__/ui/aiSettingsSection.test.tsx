// @vitest-environment happy-dom

/**
 * Settings → AI-чат: the model list is a convenience, not a dependency.
 * When openrouter.ai is unreachable the user must still be able to pick a
 * model by typing its id — that dead end was the first thing a tester hit.
 */

import '@testing-library/jest-dom';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

const setModel = vi.fn().mockResolvedValue(undefined);
const retry = vi.fn();
vi.mock('../../ai/aiSettings', () => ({
  useAiSettings: () => ({ apiKey: 'sk-x', model: '', loaded: true, setApiKey: vi.fn(), setModel }),
}));
vi.mock('../../ai/useModels', () => ({
  useModels: () => ({ models: [], loading: false, error: 'Нет связи с openrouter.ai — проверь сеть или VPN.', retry }),
}));
vi.mock('../../components/Toast', () => ({ showToast: vi.fn() }));

import { AiSettingsSection } from '../../ai/AiSettingsSection';

describe('AiSettingsSection without the model list', () => {
  it('shows the error with a retry', () => {
    render(<AiSettingsSection />);
    expect(screen.getByText(/Список моделей не загрузился/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Повторить'));
    expect(retry).toHaveBeenCalled();
  });

  it('accepts a typed model id', async () => {
    render(<AiSettingsSection />);
    fireEvent.change(screen.getByPlaceholderText(/ID модели/), { target: { value: 'deepseek/deepseek-chat' } });
    await act(async () => { fireEvent.click(screen.getByText('Использовать «deepseek/deepseek-chat»')); });
    expect(setModel).toHaveBeenCalledWith('deepseek/deepseek-chat');
  });

  it('does not offer a bare word as an id', () => {
    render(<AiSettingsSection />);
    fireEvent.change(screen.getByPlaceholderText(/ID модели/), { target: { value: 'deepseek' } });
    expect(screen.queryByText(/Использовать/)).not.toBeInTheDocument();
    expect(screen.getByText(/впиши ID целиком/)).toBeInTheDocument();
  });
});
