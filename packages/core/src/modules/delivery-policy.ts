export const DELIVERY_POLICIES = ['store_default', 'pickup_only', 'pickup_or_quote'] as const;
export type DeliveryPolicy = (typeof DELIVERY_POLICIES)[number];

export function deliveryPolicyFor(policies: Iterable<DeliveryPolicy | undefined>): DeliveryPolicy {
  let policy: DeliveryPolicy = 'store_default';
  for (const item of policies) {
    if (item === 'pickup_only') return item;
    if (item === 'pickup_or_quote') policy = item;
  }
  return policy;
}
