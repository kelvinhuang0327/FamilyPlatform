export interface AccountingRollbackSuccessView {
  readonly status: 'rolled_back' | 'existing';
  readonly migrationRunId: string;
  readonly removedTransactionCount: number;
  readonly removedBalanceCount: number;
}

export interface AccountingRollbackNotFoundView {
  readonly status: 'not_found';
}

export type AccountingRollbackView =
  | AccountingRollbackSuccessView
  | AccountingRollbackNotFoundView;
