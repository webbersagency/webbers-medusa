import { createHook, createWorkflow, transform, WorkflowResponse } from '@medusajs/framework/workflows-sdk';
import { eraseCustomerDataStep } from './steps/erase-customer-data';
import { loadAnonymizationScopeStep } from './steps/load-anonymization-scope';

export type AnonymizeCustomerWorkflowInput = { customer_id: string };

export type BeforeAnonymizeHookInput = {
  customer_id: string;
  /** Every customer record on the same email address, `customer_id` included. */
  customer_ids: string[];
  /** Lowercase. */
  email: string | null;
};

export const anonymizeCustomerWorkflow = createWorkflow(
  'anonymize-customer',
  (input: AnonymizeCustomerWorkflowInput) => {
    const scope = loadAnonymizationScopeStep(input);

    // Has to run before the erase step: external systems find the person on the email address.
    const beforeAnonymize = createHook(
      'beforeAnonymize',
      transform({ scope }, ({ scope }): BeforeAnonymizeHookInput => ({
        customer_id: scope.customer_id,
        customer_ids: scope.subject.customerIds,
        email: scope.subject.email,
      }))
    );

    const result = eraseCustomerDataStep(scope);

    return new WorkflowResponse(result, { hooks: [beforeAnonymize] });
  }
);
