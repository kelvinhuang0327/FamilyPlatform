export type AccountingHttpHeaderValue = string | readonly string[] | undefined;

export interface AccountingHttpRequest {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, AccountingHttpHeaderValue>>;
  readonly bodyText: string;
}

export interface AccountingHttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
}
