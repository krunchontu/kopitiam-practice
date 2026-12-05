import { useEffect, useRef } from 'react';
import type { ConfirmedOrderPayload } from '../../shared/protocol.js';

interface OrderCardProps {
  order: ConfirmedOrderPayload | null;
}

/**
 * Initially hidden. Only displays after a validated confirm_order acceptance.
 * Displays canonical order in large text and its describeOrder() meaning underneath.
 */
export function OrderCard({ order }: OrderCardProps) {
  const cardRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (order && cardRef.current) {
      cardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [order]);

  if (!order) return null;

  return (
    <section
      ref={cardRef}
      className="order-card"
      aria-live="polite"
      data-testid="order-card"
    >
      <div className="order-card-label">✓ Order Confirmed</div>
      <div className="order-card-canonical" data-testid="order-card-canonical">
        {order.canonical}
      </div>
      <div className="order-card-meaning" data-testid="order-card-meaning">
        {order.description}
      </div>
      <div className="order-card-footer">Can! Now you can order like a local.</div>
    </section>
  );
}
