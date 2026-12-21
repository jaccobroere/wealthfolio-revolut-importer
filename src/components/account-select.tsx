/**
 * Account select — presentational destination account dropdown.
 *
 * Accounts are loaded by the page; this component only renders the current
 * accounts/selection/loading/error state. Each usage supplies a unique `id`
 * and `ariaLabel` so the wizard and the settings panel are distinct controls.
 */
import { Button, Card, CardContent, CardHeader, CardTitle, Label } from '@wealthfolio/ui';
import type { Account } from '@wealthfolio/addon-sdk';

export interface AccountSelectProps {
  /** Accounts currently loaded from the host. */
  accounts: readonly Account[];
  /** Currently selected account id, if any. */
  accountId: string | null;
  /** Called when the user selects an account. */
  onChange: (accountId: string) => void;
  /** True while accounts are loading. */
  loading: boolean;
  /** Disable selection (e.g. while a bulk mutation/import is in flight). */
  disabled?: boolean;
  /** Safe load error message, if any. */
  error: string | null;
  /** Optional retry action rendered with the error. */
  onRetry?: () => void;
  /** Unique element id (required for distinct select instances). */
  id: string;
  /** Unique accessible name for this select. */
  ariaLabel: string;
  /** Visible label text. */
  label?: string;
  /** Card title. */
  title?: string;
  /** Message shown when no accounts exist. */
  emptyMessage?: string;
}

export function AccountSelect({
  accounts,
  accountId,
  onChange,
  loading,
  disabled = false,
  error,
  onRetry,
  id,
  ariaLabel,
  label,
  title = 'Destination account',
  emptyMessage = 'No accounts found. Create an account in Wealthfolio first.',
}: AccountSelectProps) {
  const labelId = `${id}-label`;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        <Label htmlFor={id} id={labelId} className="text-sm">
          {label ?? 'Select the Wealthfolio account to import into'}
        </Label>
        <select
          id={id}
          aria-label={ariaLabel}
          className="w-full rounded-md border bg-background px-3 py-2 text-sm"
          value={accountId ?? ''}
          disabled={loading || disabled}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="" disabled>
            {loading ? 'Loading accounts…' : 'Select an account'}
          </option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.currency})
            </option>
          ))}
        </select>
        {loading && (
          <p className="text-muted-foreground text-sm" role="status" aria-live="polite">
            Loading accounts…
          </p>
        )}
        {error && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive text-sm" role="alert">
              Failed to load accounts: {error}
            </p>
            {onRetry && (
              <Button variant="outline" size="sm" onClick={onRetry} data-testid={`${id}-retry`}>
                Retry
              </Button>
            )}
          </div>
        )}
        {!loading && accounts.length === 0 && !error && (
          <p className="text-muted-foreground text-sm">{emptyMessage}</p>
        )}
      </CardContent>
    </Card>
  );
}

export default AccountSelect;
