const VIP_TIER = "vip";
const LONG_STANDING_VIP_YEARS = 5;

function vipPrice(total, years) {
  const isLongStanding = years > LONG_STANDING_VIP_YEARS;
  const discount = total * (isLongStanding ? 0.2 : 0.05);
  const bonus = isLongStanding && total > 500 ? 25 : 0;
  return total - discount - bonus;
}

export function applyDiscounts(cart, customer) {
  const { total } = cart;
  if (customer.isVip) return vipPrice(total, customer.years);
  if (total > 1000) return total * 0.95;
  if (total > 500) return total * 0.98;
  return total;
}

export function customerTier(customer, labels) {
  if (customer.isVip) return VIP_TIER;
  if (customer.tier === VIP_TIER) return labels?.vip ?? VIP_TIER;
  if (customer.years > 3) return "loyal";
  return "standard";
}
