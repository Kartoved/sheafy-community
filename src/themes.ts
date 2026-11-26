export type ThemeId = 'light' | 'sheafy' | 'onyx' | 'ember' | 'holo' | 'helm-lab';

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  /** Font applied automatically when switching to this theme */
  defaultFont: string;
  /** Hardcoded colors for the mini-preview — independent of CSS vars */
  preview: {
    sidebar: string;
    bg: string;
    card: string;
    line: string;
    text: string;
    textSub: string;
  };
}

export const THEMES: ThemeMeta[] = [
  {
    id: 'light',
    label: 'Light',
    defaultFont: 'Courier Prime',
    preview: {
      sidebar:  '#f7f6f3',
      bg:       '#ffffff',
      card:     '#f7f6f3',
      line:     '#e9e9e7',
      text:     '#37352f',
      textSub:  '#b1b1ae',
    },
  },
  {
    id: 'sheafy',
    label: 'Aurum',
    defaultFont: 'Inter (Base)',
    preview: {
      sidebar:  '#11151f',
      bg:       '#161b27',
      card:     '#1e2433',
      line:     'rgba(255,255,255,0.10)',
      text:     '#e8ecf4',
      textSub:  '#b99c57',
    },
  },
  {
    // The flagship theme, so it carries the product's own name. The id stays
    // 'onyx': it is what sits in every user's localStorage('theme') and in the
    // [data-theme="onyx"] blocks in index.css — renaming it would reset
    // everyone's theme. Note the id 'sheafy' below belongs to a *different*
    // theme (label "Aurum"); ids and labels have diverged on purpose.
    id: 'onyx',
    label: 'Sheafy',
    defaultFont: 'Inter (Base)',
    preview: {
      sidebar:  '#11151f',
      bg:       '#161c28',
      card:     '#1f2636',
      line:     'rgba(255,255,255,0.10)',
      text:     '#e8ecf4',
      textSub:  '#6c9ba3',
    },
  },
  {
    id: 'ember',
    label: 'Slate',
    defaultFont: 'Inter (Base)',
    preview: {
      sidebar:  '#131926',
      bg:       '#181f30',
      card:     '#1e2840',
      line:     'rgba(255,255,255,0.07)',
      text:     '#e4eaf5',
      textSub:  '#4a7cf0',
    },
  },
  {
    // Experimental copy of Helm — free to diverge (styles in helm-lab.css).
    id: 'helm-lab',
    label: 'Helm Lab',
    defaultFont: 'Inter (Base)',
    preview: {
      sidebar:  'rgba(205, 214, 224, 0.78)',
      bg:       'linear-gradient(155deg, #d9e2ec 0%, #c4d1e0 45%, #aebccd 100%)',
      card:     'rgba(255, 255, 255, 0.68)',
      line:     'rgba(29, 39, 51, 0.10)',
      text:     '#1d2733',
      textSub:  '#b8443a',
    },
  },
  {
    id: 'holo',
    label: 'Holo',
    defaultFont: 'Inter (Base)',
    preview: {
      sidebar:  'rgba(255,255,255,0.38)',
      bg:       'linear-gradient(135deg, #f5c8d8 0%, #e8d8f0 50%, #c8d2f5 100%)',
      card:     'rgba(255,255,255,0.45)',
      line:     'rgba(255,255,255,0.65)',
      text:     '#2a2d45',
      textSub:  'rgba(60,55,90,0.6)',
    },
  },
];
