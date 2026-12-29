/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ImporterPage } from '../../src/pages/importer-page';
import { createFakeHost } from '../wealthfolio/fake-host';
import {
  DEFAULT_SEARCH_RESULTS,
  MALFORMED_LINE_CSV,
  NEGATIVE_CREDIT_CSV,
  NEGATIVE_TOPUP_CSV,
  UNKNOWN_CSV,
  createAddonContext,
  installFileReaderMock,
} from './helpers';

/** Drive the wizard to the review step with a statement containing a blocker. */
async function renderPageToReview(csv = UNKNOWN_CSV) {
  const host = createFakeHost({ searchResults: DEFAULT_SEARCH_RESULTS });
  const ctx = createAddonContext(host.api);
  const fileReader = installFileReaderMock(csv);

  const view = render(
    <ImporterPage
      ctx={ctx}
      location={{ pathname: '/addons/revolut-importer', search: '', hash: '', params: {} }}
    />,
  );

  const fileInput = await screen.findByLabelText('Revolut CSV file');
  fireEvent.change(fileInput, {
    target: { files: [new File([csv], 'revolut.csv', { type: 'text/csv' })] },
  });

  await screen.findByTestId('mapping-continue');
  const accountSelect = await screen.findByLabelText('Destination account');
  await waitFor(() => {
    if ((accountSelect as HTMLSelectElement).disabled) {
      throw new Error('Destination account select is still loading');
    }
  });
  fireEvent.change(accountSelect, { target: { value: 'acct-1' } });

  await waitFor(() => {
    const button = screen.getByTestId('mapping-continue') as HTMLButtonElement;
    if (button.disabled) throw new Error('Mapping continue still disabled');
  });
  fireEvent.click(screen.getByTestId('mapping-continue'));
  await screen.findByTestId('review-continue');

  return { ...view, host, restoreFileReader: fileReader.restore };
}

describe('review step — in-place row fixes', () => {
  afterEach(() => {
    cleanup();
  });

  it('lets the reviewer exclude a blocking row without touching the CSV', async () => {
    const { restoreFileReader } = await renderPageToReview();
    try {
      expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);

      fireEvent.click(screen.getByTestId('review-expand-2'));
      // The raw source values are only revealed for the row the reviewer opened.
      expect(screen.getByTestId('row-preview-2').textContent).toContain('Unsupported Type');

      fireEvent.click(screen.getByTestId('row-ignore-2'));

      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });
      expect(screen.getByTestId('override-summary').textContent).toContain('1 row changed by you');
    } finally {
      restoreFileReader();
    }
  });

  it('re-validates a row live when the reviewer corrects its Type', async () => {
    const { restoreFileReader } = await renderPageToReview();
    try {
      fireEvent.click(screen.getByTestId('review-expand-2'));
      fireEvent.click(screen.getByTestId('row-edit-2'));

      const typeField = screen.getByTestId('row-field-2-type');
      fireEvent.change(typeField, { target: { value: 'DIVIDEND' } });

      // The preview updates before anything is applied.
      await waitFor(() => {
        expect(screen.getByTestId('row-preview-2').textContent).toContain('imports as DIVIDEND');
      });

      fireEvent.click(screen.getByTestId('row-apply-2'));

      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });
      // Edited rows stay flagged rather than silently passing.
      expect(screen.getByTestId('review-edited-2')).toBeTruthy();
    } finally {
      restoreFileReader();
    }
  });

  it('shows that a negative refund is recorded as a charge, without blocking', async () => {
    const { restoreFileReader } = await renderPageToReview(NEGATIVE_CREDIT_CSV);
    try {
      expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      // Visible in the table itself, before any row is opened.
      expect(screen.getByText('Recorded as a charge because the amount is negative')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Credits & charges (1)' })).toBeTruthy();

      fireEvent.click(screen.getByTestId('review-expand-2'));
      expect(screen.getByTestId('row-preview-2').textContent).toBe(
        'Valid — imports as FEE. Recorded as a charge because the amount is negative',
      );

      fireEvent.click(screen.getByTestId('review-continue'));
      expect(await screen.findByText('Charges per currency')).toBeTruthy();
    } finally {
      restoreFileReader();
    }
  });

  it('resolves a negative top-up by changing its Type and keeping the minus sign', async () => {
    const { restoreFileReader } = await renderPageToReview(NEGATIVE_TOPUP_CSV);
    try {
      expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/the direction is unclear.*keep the minus sign/)).toBeTruthy();

      fireEvent.click(screen.getByTestId('review-expand-2'));
      fireEvent.click(screen.getByTestId('row-edit-2'));
      fireEvent.change(screen.getByTestId('row-field-2-type'), {
        target: { value: 'CASH WITHDRAWAL' },
      });
      expect(screen.getByTestId('row-preview-2').textContent).toContain('imports as WITHDRAWAL');
      fireEvent.click(screen.getByTestId('row-apply-2'));

      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });
    } finally {
      restoreFileReader();
    }
  });

  it('shows a malformed line and lets the reviewer correct or ignore it', async () => {
    const { restoreFileReader } = await renderPageToReview(MALFORMED_LINE_CSV);
    try {
      expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByText(/This line has more fields than the header/)).toBeTruthy();
      expect(screen.getByText('Line 3')).toBeTruthy();
      // The raw line only appears once the reviewer opens the row.
      expect(screen.queryByTestId('malformed-text-3')).toBeNull();

      fireEvent.click(screen.getByTestId('review-expand-2'));
      expect(screen.getByTestId('malformed-text-3').textContent).toContain('EUR 1,200.00,EUR');

      fireEvent.click(screen.getByTestId('row-ignore-2'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });
      fireEvent.click(screen.getByTestId('row-restore-2'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);
      });

      fireEvent.click(screen.getByTestId('row-edit-2'));
      for (const [field, value] of [
        ['totalAmount', 'EUR 1200.00'],
        ['currency', 'EUR'],
        ['fxRate', '1.0000'],
      ]) {
        fireEvent.change(screen.getByTestId(`row-field-2-${field}`), { target: { value } });
      }
      fireEvent.click(screen.getByTestId('row-apply-2'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });
      expect(screen.getByTestId('review-edited-2')).toBeTruthy();
    } finally {
      restoreFileReader();
    }
  });

  it('restores an ignored row and re-blocks the import', async () => {
    const { restoreFileReader } = await renderPageToReview();
    try {
      fireEvent.click(screen.getByTestId('review-expand-2'));
      fireEvent.click(screen.getByTestId('row-ignore-2'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(false);
      });

      fireEvent.click(screen.getByTestId('row-restore-2'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);
      });
      expect(screen.queryByTestId('override-summary')).toBeNull();
    } finally {
      restoreFileReader();
    }
  });

  it('resets every decision at once', async () => {
    const { restoreFileReader } = await renderPageToReview();
    try {
      fireEvent.click(screen.getByTestId('review-expand-2'));
      fireEvent.click(screen.getByTestId('row-ignore-2'));
      await waitFor(() => {
        expect(screen.getByTestId('override-summary')).toBeTruthy();
      });

      fireEvent.click(screen.getByTestId('clear-overrides'));
      await waitFor(() => {
        expect((screen.getByTestId('review-continue') as HTMLButtonElement).disabled).toBe(true);
      });
      expect(screen.queryByTestId('override-summary')).toBeNull();
    } finally {
      restoreFileReader();
    }
  });
});
