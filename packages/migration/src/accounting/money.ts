/**
 * Canonical money boundary (ADR-0020).
 *
 * Amounts are integer hundredths of a currency unit ("minor units" at a
 * fixed scale of 100 for every currency; this is a storage scale, not the
 * ISO 4217 exponent, so zero-decimal currencies such as JPY are stored as
 * hundredths too and never rounded). No floating-point arithmetic, no
 * rounding, and no default currency anywhere past this boundary: a value
 * that cannot be represented exactly as safe-integer hundredths is
 * rejected, and a currency must always be supplied explicitly.
 */

export interface Money {
  readonly currency: string;
  /** Safe-integer hundredths of one currency unit. */
  readonly amountMinor: number;
}

const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** Explicit three-letter uppercase code only; never defaulted or coerced. */
export const isCurrencyCode = (value: unknown): value is string =>
  typeof value === 'string' && CURRENCY_PATTERN.test(value);

/**
 * Strict decimal money, bounded to safe integer hundredths.
 * No rounding or partial parse; grouped thousands are accepted.
 */
export function moneyMinorUnits(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).trim();
  if (text.length > 64) return undefined;
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(text)) return undefined;
  const normalized = text.replaceAll(',', '');
  const [whole = '', fraction = ''] = normalized.replace(/^-/, '').split('.');
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  const signed = normalized.startsWith('-') ? -minor : minor;
  const number = Number(signed);
  if (!Number.isSafeInteger(number)) return undefined;
  // Canonical records still carry a JS number, so also reject hundredths
  // that representation would lose on the way back out.
  const roundTrip = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(number / 100));
  if (!roundTrip) return undefined;
  const roundTripMinor = (BigInt(roundTrip[2]!) * 100n + BigInt((roundTrip[3] ?? '').padEnd(2, '0')))
    * (roundTrip[1] ? -1n : 1n);
  return roundTripMinor === signed ? number : undefined;
}

/** Exactness check for an already-numeric canonical amount. */
export const isExactMoneyAmount = (value: unknown): value is number =>
  typeof value === 'number' && moneyMinorUnits(value) !== undefined;

export const moneyFromDecimal = (currency: unknown, value: unknown): Money | undefined => {
  if (!isCurrencyCode(currency)) return undefined;
  const amountMinor = moneyMinorUnits(value);
  return amountMinor === undefined ? undefined : { currency, amountMinor };
};

/** Decimal view of canonical money; exact by construction of moneyMinorUnits. */
export const moneyToDecimal = (money: Money): number => money.amountMinor / 100;

const combine = (a: Money, b: Money, sign: 1 | -1): Money | undefined => {
  if (a.currency !== b.currency) return undefined;
  const amountMinor = a.amountMinor + sign * b.amountMinor;
  if (!Number.isSafeInteger(amountMinor) || moneyMinorUnits(amountMinor / 100) !== amountMinor) {
    return undefined;
  }
  return { currency: a.currency, amountMinor };
};

export const addMoney = (a: Money, b: Money): Money | undefined => combine(a, b, 1);
export const subtractMoney = (a: Money, b: Money): Money | undefined => combine(a, b, -1);

export interface CurrencyMappingIssue {
  readonly legacyId: string;
  readonly code: 'missing' | 'invalid' | 'unknown_transaction';
}

/**
 * Resolve an explicit per-transaction currency mapping. Every accepted
 * transaction must map to a valid code, and every mapping entry must name
 * an accepted transaction: missing, malformed, or stale entries all block
 * the commit. There is deliberately no default or fallback currency.
 */
export function resolveCurrencyMapping(
  legacyIds: readonly string[],
  mapping: Readonly<Record<string, string | undefined>>,
): { readonly resolved: ReadonlyMap<string, string>; readonly issues: readonly CurrencyMappingIssue[] } {
  const issues: CurrencyMappingIssue[] = [];
  const resolved = new Map<string, string>();
  const known = new Set(legacyIds);
  for (const legacyId of legacyIds) {
    const currency = mapping[legacyId];
    if (currency === undefined) issues.push({ legacyId, code: 'missing' });
    else if (!isCurrencyCode(currency)) issues.push({ legacyId, code: 'invalid' });
    else resolved.set(legacyId, currency);
  }
  for (const legacyId of Object.keys(mapping)) {
    if (!known.has(legacyId)) issues.push({ legacyId, code: 'unknown_transaction' });
  }
  return { resolved, issues };
}
