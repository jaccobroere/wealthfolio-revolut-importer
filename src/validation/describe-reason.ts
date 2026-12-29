/** Plain-language text for reason codes that are not clear on their own. */
const REASON_TEXT: Readonly<Record<string, string>> = {
  'total.negative':
    'Total Amount is negative, but this type adds cash. Correct the row or ignore it',
};

/** Reviewer-facing text for a reason code; codes without a text show as is. */
export function describeReason(code: string): string {
  return REASON_TEXT[code] ?? code;
}
