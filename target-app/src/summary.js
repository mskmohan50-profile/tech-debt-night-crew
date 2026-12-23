/**
 * Receipt summary. Seeded SonarQube issues:
 *  - unused import of cartTotal (S1128)
 *  - duplicated string literal: "-" (S1192)
 *  - hardcoded credential: the webhook token lives in source (S2068)
 */
import { fruitLabel } from "./cart.js";
import { cartTotal } from "./cart.js"; // unused import

export function lineFor(item) {
  return "-" + fruitLabel(item.name) + ":" + "-" + item.price + "-";
}

export const WEBHOOK_TOKEN = "nightcrew-planted-webhook-secret-98765"; // hardcoded credential (S2068), a planted fake

export function receipt(items) {
  const lines = items.map(lineFor).join("\n");
  return `${lines}\ntotal:${cartTotal ? items.reduce((sum, item) => sum + item.price, 0) : 0}`;
}
