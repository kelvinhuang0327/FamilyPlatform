# ADR 0020: Accounting money representation and currency mapping

- Status: accepted
- Date: 2026-12-16

## Context

ADR 0002 deferred currency precision, decimal rounding, minor-unit
conversion, and production money representation. Since then statement
reconciliation grew a strict decimal parser (integer hundredths, no
rounding) while the rest of Accounting kept three inconsistencies:

1. Manual transactions silently defaulted to `TWD`, and the import UI
   pre-filled `TWD`, so a missing currency decision looked like an
   explicit one.
2. The import plan blocked a missing per-transaction currency mapping,
   but a stale mapping entry naming a transaction outside the accepted
   preview was ignored.
3. Canonical amounts were plain JS numbers with no exactness gate outside
   bank CSV reconciliation, so a source amount such as `1.234` could be
   persisted and later rounded by display or export code.

## Decision

1. **Representation** — canonical money is integer hundredths of a
   currency unit (`amountMinor`, a safe integer) paired with an explicit
   three-letter uppercase currency code. The scale is fixed at 100 for
   every currency; it is a storage scale, not the ISO 4217 exponent, so
   zero-decimal currencies are stored as hundredths and never rounded.
   `packages/migration/src/accounting/money.ts` is the single boundary:
   strict decimal parsing, exactness checks, and same-currency
   add/subtract with overflow rejection. No floating-point arithmetic and
   no rounding occur past this boundary; a value that cannot be
   represented exactly as safe-integer hundredths (including values the
   JS-number canonical field would lose) is rejected, never rounded.
2. **No default currency** — every currency is supplied explicitly.
   Manual create/update requires a `currency` field, the import UI no
   longer pre-fills one, and the import plan blocks missing, malformed,
   or stale (unknown-transaction) mapping entries. Nothing falls back to
   `TWD` or any other default.
3. **Plan gate** — `planAccountingMigration` blocks with
   `MONEY_AMOUNT_NOT_EXACT` when an accepted transaction amount, running
   balance, or balance snapshot is not an exact hundredth, so inexact
   source data cannot enter the ledger through any import format.
4. **Compatibility** — canonical records keep their existing numeric
   fields (`sourceMagnitude`, `sourceSignedBalance`); the gate above
   guarantees those numbers are exact hundredths, and reconciliation
   arithmetic already operates on integer hundredths via the same parser
   (`statementMinorUnits` is now an alias of `moneyMinorUnits`), so
   reconciliation results do not change. Migrating the stored fields
   themselves to integer minor units is a separate schema change and is
   not required for exactness while the gate holds.

## Consequences

- Callers that relied on the implicit `TWD` manual default must now send
  an explicit currency; the form requires it and shows no pre-fill.
- Imports carrying more than two decimal places fail closed at plan time
  with a named issue instead of being rounded.
- Currency conversion remains out of scope: amounts in different
  currencies are never combined by the money boundary.
