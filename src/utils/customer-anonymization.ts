import { MedusaContainer } from '@medusajs/framework/types';
import { MedusaError, Modules } from '@medusajs/framework/utils';
import { ANONYMIZED_AT_KEY, isAnonymizedCustomer } from '../anonymized-customer';
import { CUSTOM_QUERY } from '../modules/custom-query';
import CustomQueryService from '../modules/custom-query/service';
import { WEBBERS_SETTINGS_MODULE } from '../modules/webbers-settings';
import WebbersSettingsService from '../modules/webbers-settings/service';
import { AnonymizeSubject, buildBlockingStatement, buildSubjectCondition } from '../options';

export type AnonymizeBlocker = {
  id: string;
  display_id: string;
  label: string;
  admin_path: string | null;
};

export type AnonymizationScope = {
  customer_id: string;
  subject: AnonymizeSubject;
  customers: { id: string; metadata: Record<string, unknown> | null }[];
  anonymized_at: string | null;
  blocked_by: AnonymizeBlocker[];
};

export const getAnonymizationScope = async (
  container: MedusaContainer,
  customerId: string
): Promise<AnonymizationScope> => {
  const customQuery: CustomQueryService = container.resolve(CUSTOM_QUERY);
  const settings: WebbersSettingsService = container.resolve(WEBBERS_SETTINGS_MODULE);
  const config = settings.getAnonymizeConfig();

  const [customer] = await container.resolve(Modules.CUSTOMER).listCustomers({ id: customerId });

  if (!customer) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Customer with id ${customerId} was not found`);
  }

  const email = customer.email?.toLowerCase() || null;

  // Soft-deleted customers are included on purpose, they still hold personal data.
  const sameEmail = buildSubjectCondition({ customerIds: [customerId], email }, 'id', ['email']);
  const customers: AnonymizationScope['customers'] = await customQuery.PSQLQuery(
    `SELECT id, metadata FROM customer WHERE ${sameEmail.sql}`,
    sameEmail.params as any[]
  );
  const subject: AnonymizeSubject = { customerIds: customers.map(({ id }) => id), email };

  const blockedBy: AnonymizeBlocker[] = [];
  for (const table of config.blockingTables ?? []) {
    const statement = buildBlockingStatement(config, table, subject);
    const rows: { id: string; display_id: unknown }[] = await customQuery.PSQLQuery(
      statement.sql,
      statement.params as any[]
    );

    for (const { id, display_id } of rows) {
      blockedBy.push({
        id,
        display_id: String(display_id),
        label: table.label ?? table.table,
        admin_path: table.adminPath ? `${table.adminPath}/${id}` : null,
      });
    }
  }

  return {
    customer_id: customerId,
    subject,
    customers,
    anonymized_at: isAnonymizedCustomer(customer) ? String(customer.metadata![ANONYMIZED_AT_KEY]) : null,
    blocked_by: blockedBy,
  };
};
