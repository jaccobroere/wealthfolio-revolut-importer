/** Plain-language text for reason and note codes that are not clear on their own. */
const REASON_TEXT: Readonly<Record<string, string>> = {
  'total.negative':
    'Negative amount on a type that adds cash, so the direction is unclear. Check this row in Revolut. If money left your account, keep the minus sign and change Type, for example to CASH WITHDRAWAL. Otherwise ignore the row',
  'charge.negative-total': 'Recorded as a charge because the amount is negative',
  'line.missing-fields':
    'This line has fewer fields than the header, so values may be in the wrong column. Open the row to check and correct it, or ignore it',
  'line.extra-fields':
    'This line has more fields than the header, so values may be in the wrong column. Open the row to check and correct it, or ignore it',
  'line.quotes':
    'This line has a misplaced quote, so values may be in the wrong column. Open the row to check and correct it, or ignore it',
};

/** Reviewer-facing text for a code; codes without a text show as is. */
export function describeReason(code: string): string {
  return REASON_TEXT[code] ?? code;
}
