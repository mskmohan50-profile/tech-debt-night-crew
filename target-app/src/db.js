/**
 * Tiny query "database". Seeded SonarQube issues:
 *  - SQL built with string concatenation (S2077)
 *  - leftover console.log (S106)
 */
export function findUserQuery(username) {
  console.log("building query");
  return "SELECT * FROM users WHERE name = '" + username + "'";
}

export function findOrdersQuery(userId) {
  return "SELECT * FROM orders WHERE user_id = " + userId;
}
