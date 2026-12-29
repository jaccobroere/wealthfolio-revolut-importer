/**
 * Review table — normalized row outcomes with source row number/type.
 *
 * Privacy: shows the source row number, source type, normalized activity
 * type, and normalized values (quantity, total amount currency, date). Raw
 * balances and order ids are NOT displayed by default. The displayed unit
 * price is shown only for trades as a diagnostic (it is not authoritative).
 *
 * Each row expands into per-source-row reviewer controls (`RowEditor`), which
 * is the one place raw source values are shown — only for a row the reviewer
 * chose to open.
 */
import { useState } from 'react';
import { Button } from '@wealthfolio/ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@wealthfolio/ui';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { isAssetBackedActivityType } from '../domain/activity-draft';
import type { RowOutcome } from '../domain/import-outcome';
import { sourceRowLabel, type RevolutSourceRow } from '../domain/revolut-row';
import type { RowOverride, RowOverrides } from '../domain/row-override';
import { describeReason } from '../validation/describe-reason';
import { RowEditor } from './row-editor';
import type { ResolvedSecurity } from '../state/import-state';
import type { ExistingMatch } from '../duplicates/existing-match';

export interface ReviewTableProps {
  outcomes: readonly RowOutcome[];
  /** Pristine parsed source rows, in source order. */
  sourceRows: readonly RevolutSourceRow[];
  /** Active reviewer decisions. */
  overrides: RowOverrides;
  /** Set (or clear, with `null`) the decision for one source row. */
  onOverrideChange: (rowIndex: number, override: RowOverride | null) => void;
  /** Reviewed Wealthfolio security for a Revolut ticker, once resolved. */
  securityFor?: (ticker: string) => ResolvedSecurity | undefined;
  /** Rows already on the destination account, keyed by source row. */
  inAccount?: ReadonlyMap<number, ExistingMatch>;
}

const COLUMN_COUNT = 10;

const KIND_LABEL: Record<RowOutcome['kind'], string> = {
  imported: 'Valid',
  unknown: 'Unknown type',
  invalid: 'Invalid',
  ignored: 'Ignored',
};

const KIND_CLASS: Record<RowOutcome['kind'], string> = {
  imported: 'bg-emerald-100 text-emerald-800',
  unknown: 'bg-red-100 text-red-800',
  invalid: 'bg-red-100 text-red-800',
  ignored: 'bg-muted text-muted-foreground',
};

export function ReviewTable({
  outcomes,
  sourceRows,
  overrides,
  onOverrideChange,
  securityFor,
  inAccount,
}: ReviewTableProps) {
  const [expanded, setExpanded] = useState<number | null>(null);

  if (outcomes.length === 0) {
    return <p className="text-muted-foreground text-sm">No rows in this category.</p>;
  }
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-10" />
          <TableHead className="w-16">Row</TableHead>
          <TableHead className="w-32">Source type</TableHead>
          <TableHead className="w-24">Activity</TableHead>
          <TableHead className="w-24">Status</TableHead>
          <TableHead>Security</TableHead>
          <TableHead>Date</TableHead>
          <TableHead className="w-24">Quantity</TableHead>
          <TableHead>Amount</TableHead>
          <TableHead className="min-w-56">Reasons and notes</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {outcomes.map((o) => {
          const isOpen = expanded === o.rowIndex;
          const source = sourceRows[o.rowIndex - 1];
          const label = sourceRowLabel(source, o.rowIndex);
          return [
            <TableRow key={o.rowIndex} className={o.kind === 'ignored' ? 'opacity-60' : undefined}>
              <TableCell className="p-0">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0"
                  onClick={() => setExpanded(isOpen ? null : o.rowIndex)}
                  aria-expanded={isOpen}
                  aria-label={`Reviewer actions for source ${label.toLowerCase()}`}
                  data-testid={`review-expand-${o.rowIndex}`}
                >
                  {isOpen ? (
                    <ChevronDown className="h-4 w-4" />
                  ) : (
                    <ChevronRight className="h-4 w-4" />
                  )}
                </Button>
              </TableCell>
              <TableCell className="font-mono text-xs">
                {source?.lineIssue ? label : o.rowIndex}
              </TableCell>
              <TableCell className="text-xs">{o.sourceType}</TableCell>
              <TableCell className="text-xs">{o.draft?.activityType ?? '—'}</TableCell>
              <TableCell>
                <span className={`rounded px-2 py-0.5 text-xs font-medium ${KIND_CLASS[o.kind]}`}>
                  {KIND_LABEL[o.kind]}
                </span>
                {o.edited ? (
                  <span
                    className="ml-1 rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
                    data-testid={`review-edited-${o.rowIndex}`}
                  >
                    Edited
                  </span>
                ) : null}
                {inAccount?.get(o.rowIndex)?.kind === 'existing' ? (
                  <span
                    className="ml-1 rounded bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                    data-testid={`review-in-account-${o.rowIndex}`}
                  >
                    Already imported
                  </span>
                ) : inAccount?.get(o.rowIndex)?.kind === 'existing-unlinked' ? (
                  <span
                    className="ml-1 rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800"
                    title="The copy in Wealthfolio has no security linked"
                    data-testid={`review-in-account-${o.rowIndex}`}
                  >
                    Imported, no security
                  </span>
                ) : null}
              </TableCell>
              <TableCell className="text-xs">
                <SecurityCell
                  ticker={
                    o.draft && isAssetBackedActivityType(o.draft.activityType) ? o.draft.ticker : ''
                  }
                  securityFor={securityFor}
                />
              </TableCell>
              <TableCell className="text-xs">{o.draft?.date.slice(0, 10) ?? '—'}</TableCell>
              <TableCell className="font-mono text-xs">{o.draft?.quantity ?? '—'}</TableCell>
              <TableCell className="font-mono text-xs">
                {o.draft ? `${o.draft.totalAmount.amount} ${o.draft.currency}` : '—'}
              </TableCell>
              <TableCell className="text-xs">
                {[...o.reasons, ...(o.notes ?? [])].map(describeReason).join(', ') || '—'}
              </TableCell>
            </TableRow>,
            isOpen && source ? (
              <TableRow key={`${o.rowIndex}-detail`} data-testid={`review-detail-${o.rowIndex}`}>
                <TableCell colSpan={COLUMN_COUNT} className="bg-muted/20">
                  <RowEditor
                    row={source}
                    rowIndex={o.rowIndex}
                    override={overrides[o.rowIndex]}
                    onChange={onOverrideChange}
                  />
                </TableCell>
              </TableRow>
            ) : null,
          ];
        })}
      </TableBody>
    </Table>
  );
}

/** Mapped Wealthfolio ticker · exchange, with the Revolut ticker underneath. */
function SecurityCell({
  ticker,
  securityFor,
}: {
  ticker: string;
  securityFor?: (ticker: string) => ResolvedSecurity | undefined;
}) {
  if (!ticker) return <span className="text-muted-foreground">Cash</span>;
  const resolved = securityFor?.(ticker);
  if (!resolved) return <span className="font-mono">{ticker}</span>;
  return (
    <span className="inline-flex flex-col" data-testid="security-label">
      <span className="font-mono">
        <span className="font-semibold">{resolved.symbol}</span>
        {resolved.exchangeMic ? (
          <span className="text-muted-foreground"> · {resolved.exchangeMic}</span>
        ) : null}
      </span>
      {resolved.symbol !== ticker ? (
        <span className="text-muted-foreground">Revolut: {ticker}</span>
      ) : null}
    </span>
  );
}

export default ReviewTable;
