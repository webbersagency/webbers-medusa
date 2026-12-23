import { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http';
import { ContainerRegistrationKeys, MedusaError, Modules } from '@medusajs/framework/utils';
import { CUSTOM_QUERY } from '../../../../../modules/custom-query';
import CustomQueryService from '../../../../../modules/custom-query/service';
import { WEBBERS_SETTINGS_MODULE } from '../../../../../modules/webbers-settings';
import WebbersSettingsService from '../../../../../modules/webbers-settings/service';
import { buildSubjectCondition } from '../../../../../options';
import { getAnonymizationScope } from '../../../../../utils/customer-anonymization';
import { anonymizeCustomerWorkflow } from '../../../../../workflows/customer/anonymize-customer';

const mayAnonymize = async (req: AuthenticatedMedusaRequest): Promise<boolean> => {
  const settings: WebbersSettingsService = req.scope.resolve(WEBBERS_SETTINGS_MODULE);

  if (settings.getAnonymizeConfig().requireSuperadmin === false) {
    return true;
  }

  const [user] = await req.scope.resolve(Modules.USER).listUsers({ id: [req.auth_context.actor_id] });
  return Boolean(user?.metadata?.superadmin);
};

export const GET = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  if (!(await mayAnonymize(req))) {
    return res.json({ allowed: false });
  }

  const settings: WebbersSettingsService = req.scope.resolve(WEBBERS_SETTINGS_MODULE);
  const customQuery: CustomQueryService = req.scope.resolve(CUSTOM_QUERY);
  const scope = await getAnonymizationScope(req.scope, req.params.id);
  const ownOrders = buildSubjectCondition(scope.subject, 'customer_id', ['email']);
  const [{ count }] = await customQuery.PSQLQuery(
    `SELECT count(*)::int AS count FROM "order" WHERE ${ownOrders.sql}`,
    ownOrders.params as any[]
  );

  res.json({
    allowed: true,
    anonymized_at: scope.anonymized_at,
    blocked_by: scope.blocked_by,
    order_count: count,
    keeps_order_data: Boolean(settings.getAnonymizeConfig().keepOrderData),
  });
};

export const POST = async (req: AuthenticatedMedusaRequest, res: MedusaResponse) => {
  if (!(await mayAnonymize(req))) {
    throw new MedusaError(MedusaError.Types.FORBIDDEN, 'Only superadmins can anonymize a customer.');
  }

  const { result } = await anonymizeCustomerWorkflow(req.scope).run({ input: { customer_id: req.params.id } });

  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(`[anonymize-customer] ${req.params.id} anonymized by ${req.auth_context.actor_id}`);

  res.json(result);
};
