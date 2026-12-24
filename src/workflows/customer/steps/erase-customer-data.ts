import { createStep, StepResponse } from '@medusajs/framework/workflows-sdk';
import { ANONYMIZED_AT_KEY } from '../../../anonymized-customer';
import { CUSTOM_QUERY } from '../../../modules/custom-query';
import CustomQueryService from '../../../modules/custom-query/service';
import { WEBBERS_SETTINGS_MODULE } from '../../../modules/webbers-settings';
import WebbersSettingsService from '../../../modules/webbers-settings/service';
import {
  buildAddressAnonymizeStatements,
  buildAnonEmail,
  buildCustomerScopedAnonymizeStatements,
  buildSubjectCondition,
  buildUnusedAddressAnonymizeStatement,
} from '../../../options';
import { AnonymizationScope } from '../../../utils/customer-anonymization';

// No compensation on purpose: a failure rolls the transaction back, and erased data cannot be restored.
export const eraseCustomerDataStep = createStep(
  'erase-customer-data-step',
  async ({ customer_id, subject, customers }: AnonymizationScope, { container }) => {
    const customQuery: CustomQueryService = container.resolve(CUSTOM_QUERY);
    const settings: WebbersSettingsService = container.resolve(WEBBERS_SETTINGS_MODULE);
    const config = settings.getAnonymizeConfig();
    const { email } = subject;
    const anonEmail = buildAnonEmail(config.emailDomain, customer_id);
    const anonymizedAt = new Date().toISOString();

    const coreTables = {
      customerScopedTables: [
        { table: 'cart', emailColumns: ['email'], nullColumns: ['metadata'] },
        ...(config.keepOrderData ? [] : [{ table: 'order', emailColumns: ['email'] }]),
      ],
      addressTables: [
        { addressTable: 'cart_address', parentTable: 'cart' },
        ...(config.keepOrderData ? [] : [{ addressTable: 'order_address', parentTable: 'order' }]),
      ],
    };

    await customQuery.PSQLTransaction(async tx => {
      // Addresses go first: their parents are partly found by the email that is erased after this.
      for (const { sql, params } of [
        ...buildAddressAnonymizeStatements(coreTables, subject),
        ...buildAddressAnonymizeStatements(config, subject),
        ...buildCustomerScopedAnonymizeStatements(coreTables.customerScopedTables, subject, anonEmail),
        ...buildCustomerScopedAnonymizeStatements(config.customerScopedTables, subject, anonEmail),
        buildUnusedAddressAnonymizeStatement('cart_address', 'cart'),
      ]) {
        await tx.execute(sql, params as any[]);
      }

      const byCustomer = buildSubjectCondition(subject);
      await tx.execute(
        `UPDATE customer_address
         SET address_name = NULL, first_name = NULL, last_name = NULL, company = NULL, phone = NULL,
             address_1 = NULL, address_2 = NULL, city = NULL, country_code = NULL, province = NULL,
             postal_code = NULL, metadata = NULL
         WHERE ${byCustomer.sql}`,
        byCustomer.params as any[]
      );

      const loginOwner = buildSubjectCondition(subject, 'customer_id');
      const identities: { id: string; has_other_actor: boolean }[] = await tx.execute(
        `SELECT id, EXISTS (
             SELECT 1 FROM jsonb_each_text(coalesce(app_metadata, '{}'::jsonb)) actor
             WHERE actor.key <> 'customer_id' AND coalesce(actor.value, '') <> ''
         ) AS has_other_actor
         FROM (SELECT id, app_metadata, app_metadata->>'customer_id' AS customer_id FROM auth_identity) identity
         WHERE ${loginOwner.sql}
            ${email ? 'OR id IN (SELECT auth_identity_id FROM provider_identity WHERE lower(entity_id) = ?)' : ''}`,
        [...loginOwner.params, ...(email ? [email] : [])] as any[]
      );

      // An admin user can share the login of a customer, that login only loses the customer.
      for (const { id, has_other_actor } of identities) {
        await tx.execute(
          has_other_actor
            ? `UPDATE auth_identity SET app_metadata = app_metadata - 'customer_id' WHERE id = ?`
            : `DELETE FROM auth_identity WHERE id = ?`,
          [id]
        );
      }

      const byReceiver = buildSubjectCondition(subject, 'receiver_id', ['to']);
      await tx.execute(`DELETE FROM notification WHERE ${byReceiver.sql}`, byReceiver.params as any[]);

      if (email) {
        await tx.execute(`UPDATE account_holder SET email = NULL, data = '{}'::jsonb WHERE lower(email) = ?`, [email]);
      }

      for (const { id, metadata } of customers) {
        const preserved = Object.entries(metadata ?? {}).filter(([key]) =>
          config.preserveCustomerMetadata?.includes(key)
        );

        await tx.execute(
          `UPDATE customer
           SET email = ?, first_name = NULL, last_name = NULL, company_name = NULL, phone = NULL,
               has_account = FALSE, metadata = ?::jsonb, updated_at = now()
           WHERE id = ?`,
          [
            buildAnonEmail(config.emailDomain, id),
            JSON.stringify({ ...Object.fromEntries(preserved), [ANONYMIZED_AT_KEY]: anonymizedAt }),
            id,
          ]
        );
      }
    });

    return new StepResponse({ anonymized_at: anonymizedAt });
  }
);
