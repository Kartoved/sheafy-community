// Display names for statuses — the single place the UI turns a stored
// status id into words (see GLOSSARY.md → «Статус»). Ids stay English:
// they live in every synced note's properties.
export const STATUS_LABEL: Record<string, string> = {
  note:     'Заметка',
  none:     'Заметка',
  todo:     'Надо',
  doing:    'Делаю',
  done:     'Готово',
  // Not «Архив»: that word belongs to archived feeds, and users expected a
  // shif with this chip to land in the feeds archive.
  archived: 'Неактуально',
};

export const statusLabel = (status: string): string => STATUS_LABEL[status] ?? status;
