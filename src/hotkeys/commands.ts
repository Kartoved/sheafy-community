// Central command registry for global hotkeys.
//
// A command is just metadata: an id, a human label, a category (for grouping in
// the settings UI), and a default key binding. The actual behaviour is supplied
// at runtime by whichever component owns the relevant state — see runtime.ts
// (`useCommand`). This split is what lets Feed own its feed-scoped commands
// (j/k, collapse, kanban) while App owns the global ones, without lifting state.
//
// Bindings are canonical strings produced by keymap.ts: lowercase, modifiers in
// the order mod → ctrl → alt → shift, then the key, joined by '+'. "mod" is ⌘ on
// macOS and Ctrl elsewhere.

import { AI_CHAT_ENABLED } from '../featureFlags';

export type CommandCategory = 'Шифы' | 'Навигация' | 'Вид' | 'Фильтры' | 'Прочее';

export interface CommandMeta {
  id: string;
  label: string;
  category: CommandCategory;
  defaultBinding: string;
}

export const COMMANDS: CommandMeta[] = [
  // Заметки
  { id: 'note.new',         label: 'Новый шиф',                     category: 'Шифы',       defaultBinding: 'n' },
  { id: 'note.openEdit',    label: 'Редактировать выбранный',        category: 'Шифы',       defaultBinding: 'e' },
  { id: 'note.collapseAll', label: 'Свернуть / развернуть всё',       category: 'Шифы',       defaultBinding: 'shift+c' },
  // Навигация
  { id: 'nav.down',         label: 'Следующий шиф',                  category: 'Навигация',  defaultBinding: 'j' },
  { id: 'nav.up',           label: 'Предыдущий шиф',                 category: 'Навигация',  defaultBinding: 'k' },
  { id: 'feed.next',        label: 'Следующий поток',                category: 'Навигация',  defaultBinding: 'mod+]' },
  { id: 'feed.prev',        label: 'Предыдущий поток',               category: 'Навигация',  defaultBinding: 'mod+[' },
  { id: 'search.focus',     label: 'Фокус в поиск',                  category: 'Навигация',  defaultBinding: '/' },
  // Вид
  { id: 'view.toggleKanban', label: 'Лента / Канбан',                category: 'Вид',        defaultBinding: 'shift+v' },
  // Фильтры
  { id: 'filters.reset',    label: 'Сбросить фильтры',               category: 'Фильтры',    defaultBinding: 'shift+x' },
  // Прочее
  { id: 'pomodoro.startPause', label: 'Помодоро: старт / пауза',     category: 'Прочее',     defaultBinding: 'shift+p' },
  ...(AI_CHAT_ENABLED
    ? [{ id: 'ai.toggle', label: 'Разговор с потоком (AI)', category: 'Прочее' as const, defaultBinding: 'shift+a' }]
    : []),
  { id: 'settings.open',    label: 'Открыть настройки',              category: 'Прочее',     defaultBinding: 'mod+,' },
];

export const COMMAND_IDS = COMMANDS.map(c => c.id);

export const CATEGORY_ORDER: CommandCategory[] = ['Шифы', 'Навигация', 'Вид', 'Фильтры', 'Прочее'];
