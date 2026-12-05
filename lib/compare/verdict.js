export const VERDICTS = ['incomparable', 'expected-difference-missing', 'differs', 'differs-as-allowed', 'match'];

export function worst(verdicts) {
  let rank = VERDICTS.length - 1;
  for (const verdict of verdicts) rank = Math.min(rank, VERDICTS.indexOf(verdict));
  return VERDICTS[rank];
}

export function pairVerdict(items, expected, reason) {
  let verdict = reason !== null && reason !== undefined ? 'incomparable' : worst(items.map((item) => item.verdict));
  if (expected === 'differ' && (verdict === 'match' || verdict === 'differs-as-allowed')) verdict = 'expected-difference-missing';
  const ok = expected === 'match' ? verdict === 'match' || verdict === 'differs-as-allowed'
    : expected === 'differ' ? verdict === 'differs'
      : verdict !== 'incomparable' && verdict !== 'expected-difference-missing';
  return { verdict, ok };
}
