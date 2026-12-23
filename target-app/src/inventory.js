/**
 * Stock handling. Seeded SonarQube issues:
 *  - empty catch block (S108)
 *  - dead store: `reserve` is never used
 */
export function stockDelta(current, sold) {
  let reserve = 0; // unused: dead store
  try {
    return current - sold - (reserve + 0);
  } catch (error) {
  }
  return current;
}

export function inStock(count) {
  return count > 0;
}
