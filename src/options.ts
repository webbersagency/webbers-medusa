import { WebbersFeatureKey } from './feature-flags';

// Host-provided plugin options. Kept fully generic so the plugin has no knowledge of any specific
// domain module (e.g. subscriptions). A host that owns extra customer-scoped tables declares them
// here (via medusa-config.ts plugin options) and the customer anonymize / edit-email routines
// include them inside the same transaction.
//
//   plugins: [
//     {
//       resolve: '@webbers/webbers-medusa',
//       options: {
//         anonymize: {
//           emailDomain: 'example.com',
//           customerScopedTables: [{ table: 'subscription', emailColumns: ['email'], nullColumns: ['payment_config'] }],
//           addressTables: [{ addressTable: 'subscription_address', parentTable: 'subscription' }],
//         },
//         editEmail: {
//           emailSyncTables: [{ table: 'subscription' }],
//         },
//       },
//     },
//   ]

/** A table with a `customer_id`-style column, scrubbed directly during anonymize. */
export type AnonymizeCustomerScopedTable = {
  table: string;
  /** Column that scopes rows to the customer. Default `customer_id`. */
  customerIdColumn?: string;
  /** Columns set to the generated anonymized email. */
  emailColumns?: string[];
  /** Columns set to NULL. */
  nullColumns?: string[];
};

/** An address table reached via a parent table's billing/shipping FK, scrubbed to NULL. */
export type AnonymizeAddressTable = {
  addressTable: string;
  parentTable: string;
  /** Column on the parent table that scopes rows to the customer. Default `customer_id`. */
  customerIdColumn?: string;
  /** FK column on the parent pointing at the billing address. Default `billing_address_id`. */
  billingColumn?: string;
  /** FK column on the parent pointing at the shipping address. Default `shipping_address_id`. */
  shippingColumn?: string;
  /** Email columns on the parent. Default: the `emailColumns` of the parent in `customerScopedTables`. */
  parentEmailColumns?: string[];
  /** Columns to NULL out. Default `DEFAULT_ADDRESS_NULL_COLUMNS`. */
  nullColumns?: string[];
};

export type AnonymizeBlockingTable = {
  table: string;
  /** Column that scopes rows to the customer. Default `customer_id`. */
  customerIdColumn?: string;
  /** Default `status`. */
  statusColumn?: string;
  closedStatuses: string[];
  /** Default `id`. */
  displayColumn?: string;
  /** Default: the table name. */
  label?: string;
  adminPath?: string;
};

/** A table whose email column should follow the customer email on edit-email. */
export type EmailSyncTable = {
  table: string;
  /** Column holding the email. Default `email`. */
  emailColumn?: string;
  /** Column that scopes rows to the customer. Default `customer_id`. */
  customerIdColumn?: string;
};

export type WebbersMedusaOptions = {
  /** Default state per feature, used until it is changed on the settings page. Default: everything on. */
  features?: Partial<Record<WebbersFeatureKey, boolean>>;
  anonymize?: {
    /** Domain used for the generated anonymized email (`anon+<customer id>@<domain>`). Default `anonymized.invalid`. */
    emailDomain?: string;
    customerScopedTables?: AnonymizeCustomerScopedTable[];
    addressTables?: AnonymizeAddressTable[];
    blockingTables?: AnonymizeBlockingTable[];
    /** Default `false`. */
    keepOrderData?: boolean;
    preserveCustomerMetadata?: string[];
    /** Checks `metadata.superadmin` of the admin user. Default `true`. */
    requireSuperadmin?: boolean;
  };
  editEmail?: {
    emailSyncTables?: EmailSyncTable[];
  };
};

type AnonymizeConfig = NonNullable<WebbersMedusaOptions['anonymize']>;

export const DEFAULT_ADDRESS_NULL_COLUMNS = [
  'first_name',
  'last_name',
  'company',
  'phone',
  'address_1',
  'address_2',
  'city',
  'country_code',
  'province',
  'postal_code',
  'metadata',
];

const DEFAULT_ANON_EMAIL_DOMAIN = 'anonymized.invalid';

type Statement = { sql: string; params: unknown[] };

const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

// Table/column names cannot be parameterized, so they are interpolated. They come from trusted
// developer config (medusa-config.ts), but we still validate to be safe against typos/injection.
function ident(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`[@webbers/webbers-medusa] invalid SQL identifier in plugin options: "${name}"`);
  }
  return name;
}

/** The person behind a customer: every customer record on the same email address, guests included. */
export type AnonymizeSubject = {
  customerIds: string[];
  email: string | null;
};

/** Build the anonymized email address for a customer. */
export function buildAnonEmail(domain: string | undefined, customerId: string): string {
  return `anon+${customerId.toLowerCase()}@${domain ?? DEFAULT_ANON_EMAIL_DOMAIN}`;
}

export function buildSubjectCondition(
  { customerIds, email }: AnonymizeSubject,
  customerIdColumn = 'customer_id',
  emailColumns: string[] = []
): Statement {
  const conditions = [`"${ident(customerIdColumn)}" IN (${customerIds.map(() => '?').join(', ')})`];
  const params: unknown[] = [...customerIds];

  if (email) {
    for (const column of emailColumns) {
      conditions.push(`lower("${ident(column)}") = ?`);
      params.push(email);
    }
  }

  return { sql: `(${conditions.join(' OR ')})`, params };
}

const emailColumnsOf = (config: AnonymizeConfig, table: string) =>
  config.customerScopedTables?.find(t => t.table === table)?.emailColumns;

/** `UPDATE <table> SET <emailCols>=?, <nullCols>=NULL` for the rows of a person, per configured table. */
export function buildCustomerScopedAnonymizeStatements(
  tables: AnonymizeCustomerScopedTable[] | undefined,
  subject: AnonymizeSubject,
  anonEmail: string
): Statement[] {
  const statements: Statement[] = [];

  for (const t of tables ?? []) {
    const sets: string[] = [];
    const params: unknown[] = [];

    for (const col of t.emailColumns ?? []) {
      sets.push(`${ident(col)} = ?`);
      params.push(anonEmail);
    }
    for (const col of t.nullColumns ?? []) {
      sets.push(`${ident(col)} = NULL`);
    }

    if (!sets.length) continue;

    const condition = buildSubjectCondition(subject, t.customerIdColumn, t.emailColumns);
    statements.push({
      sql: `UPDATE "${ident(t.table)}" SET ${sets.join(', ')} WHERE ${condition.sql}`,
      params: [...params, ...condition.params],
    });
  }

  return statements;
}

/** NULL out address rows referenced by a parent table's billing/shipping FKs for a person. */
export function buildAddressAnonymizeStatements(
  config: AnonymizeConfig,
  subject: AnonymizeSubject
): Statement[] {
  return (config.addressTables ?? []).map(t => {
    const parentTable = ident(t.parentTable);
    const billingColumn = ident(t.billingColumn ?? 'billing_address_id');
    const shippingColumn = ident(t.shippingColumn ?? 'shipping_address_id');
    const sets = (t.nullColumns ?? DEFAULT_ADDRESS_NULL_COLUMNS).map(c => `${ident(c)} = NULL`).join(', ');
    const parentEmailColumns = t.parentEmailColumns ?? emailColumnsOf(config, t.parentTable);
    const condition = buildSubjectCondition(subject, t.customerIdColumn, parentEmailColumns);

    return {
      sql: `UPDATE "${ident(t.addressTable)}"
       SET ${sets}
       WHERE id IN (
           SELECT ${billingColumn} FROM "${parentTable}" WHERE ${condition.sql} AND ${billingColumn} IS NOT NULL
           UNION
           SELECT ${shippingColumn} FROM "${parentTable}" WHERE ${condition.sql} AND ${shippingColumn} IS NOT NULL
       )`,
      params: [...condition.params, ...condition.params],
    };
  });
}

// A cart that gets a new address leaves the old row behind, without a customer or email to find it by.
export function buildUnusedAddressAnonymizeStatement(addressTable: string, parentTable: string): Statement {
  const address = ident(addressTable);
  const parent = ident(parentTable);
  const sets = DEFAULT_ADDRESS_NULL_COLUMNS.map(c => `${c} = NULL`).join(', ');
  const isFilled = DEFAULT_ADDRESS_NULL_COLUMNS.map(c => `${c} IS NOT NULL`).join(' OR ');

  return {
    sql: `UPDATE "${address}"
     SET ${sets}
     WHERE (${isFilled})
       AND NOT EXISTS (SELECT 1 FROM "${parent}" WHERE "${parent}".billing_address_id = "${address}".id)
       AND NOT EXISTS (SELECT 1 FROM "${parent}" WHERE "${parent}".shipping_address_id = "${address}".id)`,
    params: [],
  };
}

export function buildBlockingStatement(
  config: AnonymizeConfig,
  t: AnonymizeBlockingTable,
  subject: AnonymizeSubject
): Statement {
  const condition = buildSubjectCondition(subject, t.customerIdColumn, emailColumnsOf(config, t.table));
  const statusColumn = ident(t.statusColumn ?? 'status');
  const isOpen = t.closedStatuses.length
    ? `${statusColumn} NOT IN (${t.closedStatuses.map(() => '?').join(', ')})`
    : 'TRUE';

  return {
    sql: `SELECT id, ${ident(t.displayColumn ?? 'id')} AS display_id FROM "${ident(t.table)}"
     WHERE deleted_at IS NULL AND ${condition.sql} AND ${isOpen}
     ORDER BY created_at`,
    params: [...condition.params, ...t.closedStatuses],
  };
}

/** `UPDATE <table> SET <emailColumn> = ? WHERE <customerIdColumn> = ?` per configured table. */
export function buildEmailSyncStatements(
  tables: EmailSyncTable[] | undefined,
  customerId: string,
  newEmail: string
): Statement[] {
  const statements: Statement[] = [];

  for (const t of tables ?? []) {
    const table = ident(t.table);
    const emailColumn = ident(t.emailColumn ?? 'email');
    const customerIdColumn = ident(t.customerIdColumn ?? 'customer_id');

    statements.push({
      sql: `UPDATE "${table}" SET ${emailColumn} = ? WHERE ${customerIdColumn} = ?`,
      params: [newEmail, customerId],
    });
  }

  return statements;
}
