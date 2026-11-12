// Exit codes (design/specs/cli/commands.md § Exit codes).
export const EXIT = { ok: 0, error: 1, usage: 2, review: 3, name: 4, unavailable: 5 } as const;

/** An expected failure: printed as one line on stderr, then exit with `code`. */
export class CliError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
  }
}

export const usage = (message: string) => new CliError(EXIT.usage, message);
