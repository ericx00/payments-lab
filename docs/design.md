# Design notes

The interface follows a written UI rulebook: one spacing scale, one type scale, WCAG 2.2 AA contrast, 44 px touch targets, visible focus, and no meaning carried by colour alone.

## Tokens

All tokens live at the top of `app/globals.css`.

- **Spacing:** 4, 8, 12, 16, 24, 32, 48 and 64 px (`--s-1` to `--s-8`).
- **Type:** system font stack, 16 px base, ratio 1.25 (`--t-sm` to `--t-2xl`), all in rem so the visitor's own text size applies.
- **Colour:** one accent, three status colours (success, error, warning), each with a soft tint for panels. Light and dark themes follow the visitor's system setting.

## Contrast

Every colour pair the interface uses, measured with the WCAG 2.2 relative luminance formula. Text needs 4.5:1. Borders and focus rings need 3:1.

| Pair | Light | Dark | Needed |
| --- | --- | --- | --- |
| Text on page | 16.61:1 | 16.94:1 | 4.5:1 |
| Text on card | 17.84:1 | 15.43:1 | 4.5:1 |
| Text on panel | 15.87:1 | 13.97:1 | 4.5:1 |
| Text on accent tint | 15.61:1 | 12.50:1 | 4.5:1 |
| Text on warning tint | 16.21:1 | 12.87:1 | 4.5:1 |
| Text on error tint | 15.60:1 | 14.10:1 | 4.5:1 |
| Text on success tint | 15.71:1 | 12.62:1 | 4.5:1 |
| Muted text on page | 7.29:1 | 8.74:1 | 4.5:1 |
| Muted text on card | 7.83:1 | 7.96:1 | 4.5:1 |
| Muted text on panel | 6.96:1 | 7.21:1 | 4.5:1 |
| Accent (links, secondary buttons) on card | 6.38:1 | 9.23:1 | 4.5:1 |
| Accent (links, secondary buttons) on page | 5.94:1 | 10.13:1 | 4.5:1 |
| Accent (links, secondary buttons) on accent tint | 5.58:1 | 7.47:1 | 4.5:1 |
| Accent, hover on card | 8.80:1 | 11.10:1 | 4.5:1 |
| Accent, hover on accent tint | 7.70:1 | 8.99:1 | 4.5:1 |
| Primary button text on accent | 6.38:1 | 8.03:1 | 4.5:1 |
| Primary button text on accent hover | 8.80:1 | 9.67:1 | 4.5:1 |
| Success on success tint | 5.74:1 | 7.71:1 | 4.5:1 |
| Success on card | 6.51:1 | 9.44:1 | 4.5:1 |
| Error on error tint | 5.75:1 | 7.01:1 | 4.5:1 |
| Error on card | 6.57:1 | 7.67:1 | 4.5:1 |
| Warning on warning tint | 5.75:1 | 8.66:1 | 4.5:1 |
| Warning on card | 6.33:1 | 10.38:1 | 4.5:1 |
| Warning on panel | 5.63:1 | 9.40:1 | 4.5:1 |
| Disabled border on card | 3.81:1 | 4.46:1 | 3:1 |
| Disabled border on panel | 3.39:1 | 4.04:1 | 3:1 |
| Focus ring on page | 6.24:1 | 10.66:1 | 3:1 |
| Focus ring on card | 6.70:1 | 9.71:1 | 3:1 |

## States

- Buttons have distinct hover, pressed, busy and disabled looks. A submitted form shows a spinner and a busy label at once, and the idempotency key makes a second click harmless anyway.
- Status is always written as a word (Paid, Pending, Stopped, Got through). The coloured badge only supports it.
- When the deployment has no database key, checkout and the chaos lab show a paused state that explains why and links to the test runs, instead of a dead button.
- Motion is limited to a 150 ms button press and the busy spinner, and both stop under `prefers-reduced-motion`.

