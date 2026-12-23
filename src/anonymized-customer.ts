export const ANONYMIZED_AT_KEY = 'anonymized_at';

type CustomerLike = { metadata?: Record<string, unknown> | null };

export const isAnonymizedCustomer = (customer?: CustomerLike | null): boolean =>
  Boolean(customer?.metadata?.[ANONYMIZED_AT_KEY]);
