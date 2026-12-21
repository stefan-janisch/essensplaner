/**
 * OpenAI models used by the server — the single place to change them.
 * Check https://developers.openai.com/api/docs/deprecations before a model's shutdown date
 * (gpt-5-mini was switched off on 2026-12-11 and broke unit conversions until replaced).
 */

/**
 * Recipe chat (questions + edit proposals): the user picks model and reasoning effort in the chat,
 * like Claude Code's /model and /effort. Keys are what the client sends; both models accept all
 * five efforts in the Responses API (neither accepts 'none'/'minimal').
 */
export const CHAT_MODELS = { sol: 'gpt-6.2-sol', astra: 'gpt-6.3-astra' };
export const CHAT_DEFAULT_MODEL = 'sol';
export const CHAT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CHAT_DEFAULT_EFFORT = 'medium';

/**
 * Everything else that needs judgement: recipe import/generation, ingredient parsing,
 * nutrition estimates, wok planner, canteen estimates, protein upgrade.
 * OpenAI's recommended default for most API work.
 */
export const DEFAULT_MODEL = 'gpt-6.2-sol';

/** Small bounded tasks: JSON-LD category/tag classification, unit conversion factors. */
export const SMALL_MODEL = 'gpt-6.1-terra';
