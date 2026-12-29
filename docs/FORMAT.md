# Revolut input format

The importer accepts the documented Revolut investment CSV schema. Other
Revolut exports are not interchangeable with this file.

## Columns

The file must contain these eight columns exactly once. They may appear in a
different order, but names may not be renamed, added, or omitted:

```text
Date,Ticker,Type,Quantity,Price per share,Total Amount,Currency,FX Rate
```

Cash movements and credits leave security-specific fields empty where the
source format does so.

## Supported source types

| Revolut type        | Wealthfolio activity  |
| ------------------- | --------------------- |
| `BUY - MARKET`      | `BUY`                 |
| `SELL - MARKET`     | `SELL`                |
| `CASH TOP-UP`       | `DEPOSIT`             |
| `CASH WITHDRAWAL`   | `WITHDRAWAL`          |
| `DIVIDEND`          | `DIVIDEND`            |
| `COMMISSION REFUND` | `CREDIT` / fee refund |
| `REWARD`            | `CREDIT` / bonus      |

Any other type is reported as unsupported and blocks the import.

## Validation

Dates must be valid ISO timestamps. Currency fields must use strict uppercase
three-letter codes. Money values must include a valid currency prefix, and
quantities, prices, and FX rates must be valid positive decimal values where
the activity requires them.

### Sign of Total Amount

Revolut puts a minus sign on cash leaving the account, for example
`USD -20` for a withdrawal. Wealthfolio stores amounts without a sign, so the
importer uses the sign to choose the activity:

| Revolut type                              | Positive or zero | Negative                                           |
| ----------------------------------------- | ---------------- | -------------------------------------------------- |
| `DIVIDEND`, `COMMISSION REFUND`, `REWARD` | imported         | imported as a charge (`FEE`), with a note          |
| `SELL - MARKET`, `CASH TOP-UP`            | imported         | blocks the import until you correct or ignore it   |
| `BUY - MARKET`, `CASH WITHDRAWAL`         | imported         | imported; the minus sign matches the cash movement |

A charge has no security, so your cash is right but the dividend income of that
security stays gross. `-0.00` counts as zero.

For a negative sale or top-up the importer cannot tell what happened. Check the
row in Revolut. If money left your account, keep the minus sign and change
**Type** in the review step, for example to `CASH WITHDRAWAL`.

### Malformed lines

A data line is listed in the review as **Line N**, its line number in the file,
when it has fewer than eight fields, has a value beyond the eighth field, or has
a misplaced quote. It counts as an invalid row and blocks the import until you
correct or ignore it there; you do not need to edit the CSV. Total Amount is left
empty when it may be split or cut off, so you enter it from the line shown.

Blank lines, lines with only separators, and extra empty fields at the end of a
line are ignored. A header that does not match the schema rejects the whole file.

### Displayed prices

The importer reports the difference between displayed unit-price arithmetic and
the source total as a rounding diagnostic. It preserves the source total rather
than silently replacing it with a recalculated float.
