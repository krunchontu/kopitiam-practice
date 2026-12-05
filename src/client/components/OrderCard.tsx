import type { ConfirmedOrderPayload } from '../../shared/protocol.js';

interface OrderCardProps {
  order: ConfirmedOrderPayload | null;
}

/**
 * Initially hidden. Only displays after a validated confirm_order acceptance.
 * Displays canonical order in large text and its describeOrder() meaning underneath.
 */
export function OrderCard({ order }: OrderCardProps) {
  if (!order) return null;

  return (
    <section className="order-card" aria-live="polite" data-testid="order-card">
      <div className="order-card-label">Order Confirmed</div>
      <div className="order-card-canonical" data-testid="order-card-canonical">
        {order.canonical}
      </div>
      <div className="order-card-meaning" data-testid="order-card-meaning">
        {order.description}
      </div>
    </section>
  );
}
