/**
 * Shopping cart. Seeded SonarQube issues:
 *  - dead store: `bonus` is assigned and never used
 *  - duplicated string literal: "apple" appears four times (S1192)
 */
export function cartTotal(items) {
  const bonus = items.length * 100; // unused: dead store
  let total = 0;
  for (const item of items) {
    if (item.name === "apple") {
      total += item.price;
    } else if (item.name === "apple") {
      total += item.price * 2;
    } else {
      total += item.price * 3;
    }
  }
  return total + (bonus ? 0 : 0);
}

export function fruitLabel(name) {
  if (name === "apple") return "apple";
  if (name === "pear") return "pear";
  return name;
}
