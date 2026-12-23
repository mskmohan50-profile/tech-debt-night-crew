/** Subtract sold units, preserving stock when the sold count is missing. */
export function stockDelta(current, sold) {
  if (sold === undefined) return current;
  return current - sold;
}

export function inStock(count) {
  return count > 0;
}
