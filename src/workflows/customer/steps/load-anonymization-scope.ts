import { MedusaError } from '@medusajs/framework/utils';
import { createStep, StepResponse } from '@medusajs/framework/workflows-sdk';
import { getAnonymizationScope } from '../../../utils/customer-anonymization';

export const loadAnonymizationScopeStep = createStep(
  'load-anonymization-scope-step',
  async ({ customer_id }: { customer_id: string }, { container }) => {
    const scope = await getAnonymizationScope(container, customer_id);

    if (scope.anonymized_at) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'This customer is already anonymized.');
    }

    if (scope.blocked_by.length) {
      const blockers = scope.blocked_by.map(({ label, display_id }) => `${label} #${display_id}`).join(', ');
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, `Close these first: ${blockers}.`);
    }

    return new StepResponse(scope);
  }
);
