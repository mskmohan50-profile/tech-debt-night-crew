# Seeded SonarQube findings

This fixture keeps intentional code-quality findings for the night crew to
triage. Their exact count can vary by Sonar analyzer version because one
source pattern can produce multiple findings.

| File | Seed | Typical rule |
| --- | --- | --- |
| `src/cart.js` | Dead store (`bonus`) | Dead store |
| `src/cart.js` | Repeated `"apple"` literals | S1192 |
| `src/db.js` | Concatenated SQL in both query helpers | S2077 |
| `src/db.js` | Debug `console.log` | S106 |
| `src/config.js` | Planted fake `API_TOKEN` | S2068 |
| `src/summary.js` | Repeated `"-"` delimiter | S1192 |
| `src/summary.js` | Planted fake `WEBHOOK_TOKEN` | S2068 |
| `src/logger.js` | Debug `console.log` calls | S106 |
| `src/logger.js` | Empty catch block | S108 |

`src/inventory.js` and `src/pricing.js` previously contained malformed
fallback and discount behavior that caused tests to fail. Those behaviors are
corrected; they are deliberately not listed as active seed issues.

The credentials above are nonfunctional demo strings. Never use real
credentials in the fixture or commit `.env` files.
