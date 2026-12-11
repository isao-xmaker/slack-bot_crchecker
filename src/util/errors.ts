/** 利用者に見せてよいエラー（Slackにそのまま返す） */
export class UserFacingError extends Error {
  /** ログにだけ残す詳細（API のエラー本文など） */
  readonly detail: string | undefined;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = 'UserFacingError';
    this.detail = detail;
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
