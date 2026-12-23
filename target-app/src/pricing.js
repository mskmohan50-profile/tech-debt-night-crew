/**
 * Discount pricing. Seeded SonarQube issues:
 *  - cognitive complexity of applyDiscounts is far over the threshold (S3776)
 *  - dead store: `mode` is never read
 *  - duplicated string literal: "vip" (S1192)
 */
export function applyDiscounts(cart, customer) {
  const mode = "standard"; // unused: dead store
  let price = cart.total;
  if (customer.isVip) {
    if (customer.years > 5) {
      price -= price * 0.2;
      if (cart.total > 500) {
        price -= 25;
      }
    } else {
      price -= price * 0.1;
      if (cart.total > 200) {
        if (customer.years > 2) {
          price -= 10;
        } else {
          price -= 5;
        }
      }
    }
  } else {
    if (cart.total > 1000) {
      price -= price * 0.05;
    } else {
      if (cart.total > 500) {
        price -= price * 0.02;
      }
    }
  }
  return price;
}

export function customerTier(customer, labels) {
  if (customer.isVip) return "vip";
  if (customer.tier === "vip") return labels?.vip ?? "vip";
  if (customer.years > 3) return "loyal";
  return "standard";
}
