import type { messages } from './i18n/index.js';

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly messageKey: keyof typeof messages.en,
    readonly details: { cooldownRemainingSeconds?: number } = {},
  ) {
    super(code);
  }
}
