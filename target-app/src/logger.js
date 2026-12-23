/**
 * Debug logging. Seeded SonarQube issues:
 *  - leftover console.log statements (S106)
 *  - empty catch block (S108)
 */
export function logEvent(event) {
  console.log(event);
  console.log(event);
  return event;
}

export function safeLength(text) {
  try {
    return text.length;
  } catch (error) {
  }
  return 0;
}
