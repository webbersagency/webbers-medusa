import { defineWidgetConfig } from '@medusajs/admin-sdk';
import { Button, Container, Heading, Text, toast, usePrompt } from '@medusajs/ui';
import { DetailWidgetProps, AdminCustomer } from '@medusajs/framework/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { sdk } from '../lib/sdk';
import { useFeatureEnabled } from '../lib/use-feature-flags';

type AnonymizePreview =
  | { allowed: false }
  | {
      allowed: true;
      anonymized_at: string | null;
      blocked_by: { id: string; display_id: string; label: string; admin_path: string | null }[];
      order_count: number;
      keeps_order_data: boolean;
    };

const formatDate = (date: string) =>
  new Date(date).toLocaleDateString('en-GB', { year: 'numeric', month: 'long', day: 'numeric' });

const CustomerAnonymizeWidget = ({ data: customer }: DetailWidgetProps<AdminCustomer>) => {
  const prompt = usePrompt();
  const queryClient = useQueryClient();
  const enabled = useFeatureEnabled('anonymizeCustomer');
  const url = `/admin/customers/${customer.id}/anonymize`;

  const { data: preview, error } = useQuery({
    queryKey: ['customer-anonymize', customer.id],
    queryFn: () => sdk.client.fetch<AnonymizePreview>(url),
    enabled,
  });

  const { mutate, isPending } = useMutation({
    mutationFn: () => sdk.client.fetch(url, { method: 'POST' }),
    onSuccess: async () => {
      toast.success('Customer anonymized');
      await queryClient.invalidateQueries();
    },
    onError: e => {
      toast.error('Customer not anonymized', { description: e.message });
    },
  });

  if (!enabled || (!error && !preview?.allowed)) {
    return null;
  }

  const onClick = async () => {
    if (!preview?.allowed) return;

    const orders = preview.keeps_order_data
      ? `The ${preview.order_count} order(s) keep their name, address and email.`
      : `The name, address and email on ${preview.order_count} order(s) are erased too.`;

    const confirmed = await prompt({
      title: 'Anonymize this customer?',
      description: `This erases the personal data of ${customer.email} for good and cannot be undone. ${orders}`,
      verificationInstruction: 'Type {val} to confirm:',
      verificationText: customer.email,
      confirmText: 'Anonymize',
      cancelText: 'Cancel',
    });

    if (confirmed) {
      mutate();
    }
  };

  return (
    <Container className="divide-y p-0">
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">AVG / GDPR</Heading>
        {preview?.allowed && !preview.anonymized_at && (
          <Button
            size="small"
            variant="danger"
            onClick={onClick}
            isLoading={isPending}
            disabled={preview.blocked_by.length > 0}
          >
            Anonymize
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-y-2 px-6 py-4">
        {error && (
          <Text size="small" className="text-ui-fg-error">
            {error.message}
          </Text>
        )}
        {preview?.allowed && preview.anonymized_at && (
          <Text size="small" className="text-ui-fg-subtle">
            Anonymized on {formatDate(preview.anonymized_at)}.
          </Text>
        )}
        {preview?.allowed && !preview.anonymized_at && (
          <Text size="small" className="text-ui-fg-subtle">
            Erases the name, email address, phone number, addresses, login and sent emails of this customer.{' '}
            {preview.keeps_order_data ? 'Orders keep their customer details.' : 'Orders lose their customer details.'}
          </Text>
        )}
        {preview?.allowed && preview.blocked_by.length > 0 && (
          <Text size="small" className="text-ui-fg-error">
            Close these first:{' '}
            {preview.blocked_by.map(({ id, display_id, label, admin_path }, index) => (
              <span key={id}>
                {index > 0 && ', '}
                {admin_path ? (
                  <Link to={admin_path} className="underline">
                    {label} #{display_id}
                  </Link>
                ) : (
                  `${label} #${display_id}`
                )}
              </span>
            ))}
          </Text>
        )}
      </div>
    </Container>
  );
};

export const config = defineWidgetConfig({
  zone: 'customer.details.side.before',
});

export default CustomerAnonymizeWidget;
