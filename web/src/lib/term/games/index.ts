/** The terminal mode's games (`game <name>`). Each has its pure rules in this folder and a window in components/term. */
export const GAME_NAMES = ['lang', 'mine', 'snake', 'spider', 'merge', 'block', 'puzzle'] as const;
export type GameName = (typeof GAME_NAMES)[number];
