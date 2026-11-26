import { useState } from 'react';
import type { Note } from '../db/hooks';
import { TiptapRender } from '../editor/TiptapViewer';
import NoteGraph from './NoteGraph';

const paragraph = (text: string, target?: string) => ({ type: 'paragraph', content: [{ type: 'text', text, ...(target ? { marks: [{ type: 'link', attrs: { href: `note://${target}` } }] } : {}) }] });
const note = (id: string, blocks: any[], parent_id: string | null = null): Note => ({
  id, parent_id, content: JSON.stringify({ type: 'doc', content: blocks }), feed_id: 'graph-demo', author_id: 'demo',
  properties: '{}', sort_key: id, created_at: 0, updated_at: 0, is_deleted: 0, is_pinned: 0, depth: 0, view_mode: 'feed',
});
const notes: Note[] = [
  note('root', [paragraph('Мысли становятся полезнее, когда к ним можно вернуться.'), paragraph('Попробуем сохранить не только записи, но и связи между ними.')]),
  note('origin', [paragraph('Как возвращаться к мыслям, которые однажды уже были важны?'), paragraph('Хочется видеть не только результат, но и ход размышлений.')], 'root'),
  note('center', [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Карта, в которой можно читать' }] },
    paragraph('У каждой мысли есть окружение: вопрос, из которого она появилась, продолжения и неожиданные связи.'),
    paragraph('Попробуем показать это карточками. Текст остаётся главным, а линии помогают найти следующий шаг.'),
    paragraph('Как сохранить спокойствие интерфейса', 'quiet'),
  ], 'origin'),
  note('quiet', [paragraph('Спокойный интерфейс оставляет место мысли.'), paragraph('Никакого постоянного движения. Лёгкая анимация только тогда, когда я выбираю другой шиф или раскрываю текст.')]),
  note('reference', [paragraph('Вернуться к идее читаемой карты', 'center'), paragraph('Особенно интересно проверить её на телефоне: получится ли разобраться в связях одним большим пальцем?')]),
  note('child-a', [paragraph('Начать с ближайшего окружения'), paragraph('Показать родителя, продолжения и прямые ссылки. Большая карта пока подождёт.')], 'center'),
  note('child-b', [paragraph('Скорость как часть дизайна'), { type: 'bulletList', content: [
    { type: 'listItem', content: [paragraph('Загружать карту только при открытии.')] },
    { type: 'listItem', content: [paragraph('Не запускать редактор в каждой карточке.')] },
    { type: 'listItem', content: [paragraph('Ограничивать число узлов на экране.')] },
  ] }], 'center'),
  note('long', [paragraph('Что делает граф полезным?'), ...Array.from({ length: 10 }, (_, i) => paragraph(`${i + 1}. Карта должна помогать находить контекст: откуда появилась идея, какие вопросы остались открытыми и к чему стоит вернуться. Полный текст доступен прямо здесь, без перехода в другой экран.`))], 'center'),
  ...Array.from({ length: 5 }, (_, i) => note(`more-${i}`, [paragraph(`Проверка ${i + 1}: ещё одно продолжение`), paragraph('Все продолжения находятся на карте сразу. Перемещайся по горизонтали, чтобы читать дальше.')], 'center')),
  note('grandchild-a', [paragraph('Проверить чтение длинного текста на телефоне'), paragraph('Продолжение идеи ближайшего окружения, на следующем уровне ветки.')], 'child-a'),
  note('grandchild-b', [paragraph('Измерить загрузку и перемещение карты'), paragraph('Большие ветки не должны блокировать ленту или редактирование.')], 'child-b'),
  note('great-grandchild', [paragraph('Повторить измерение на настоящем телефоне'), paragraph('Четвёртый уровень тоже виден без раскрытия и страниц.')], 'grandchild-b'),
];
// Optional local-only stress fixture; never affects the real graph's node count.
const stressCount = Math.min(2000, Math.max(0, Number.parseInt(new URLSearchParams(location.search).get('graph-count') || '0', 10) || 0));
for (let i = 0; i < stressCount; i++) {
  notes.push(note(`stress-${i}`, [paragraph(`Нагрузочная проверка: шиф ${i + 1}`), paragraph('Карточка уже есть на карте. Её текст отрисуется, когда она окажется в видимой области.')], 'center'));
}

/** Development-only fixture, never writes to storage or opens the real account. */
export default function GraphDemo() {
  const [open, setOpen] = useState(true);
  const [selected, setSelected] = useState('center');
  return <>
    <main style={{ padding: '32px', maxWidth: '700px', margin: 'auto', color: 'var(--text)', fontFamily: 'var(--font-body)' }}>
      <h1>Связи шифа · демо</h1>
      <p>Вымышленный поток для проверки карты. Данные профиля не используются.</p>
      <button onClick={() => setOpen(true)}>Открыть карту</button>{' '}
      <a href="/" style={{ color: 'var(--text)' }}>Вернуться в Sheafy</a>
      <hr />
      <TiptapRender astString={notes.find(n => n.id === selected)!.content} />
    </main>
    {open && <NoteGraph initialId={selected} notes={notes} feedId="graph-demo" feedName="Мысли о Sheafy"
      onClose={() => setOpen(false)} onOpenNote={id => { setSelected(id); setOpen(false); }} />}
  </>;
}
