import React from 'react';
import { useTradingStore, OrderRecord, TradingState } from '../../../store/tradingStore';
import { LayoutList } from 'lucide-react';
import EmptyState from './EmptyState';

export default function OrdersPane() {
  const recentOrders = useTradingStore((s: TradingState) => s.recentOrders) || [];

  if (recentOrders.length === 0) {
    return (
      <EmptyState
        icon={<LayoutList size={20} />}
        title="No active orders"
        description="Pending and filled bracket orders (entry, take profit, stop loss) will appear here."
      />
    );
  }

  return (
    <div className="flex flex-col gap-2 select-none">
      {recentOrders.map((order: OrderRecord) => {
        const isBuy = order.side === 'LONG' || order.side === 'BUY';
        const role = order.order_type || 'Limit order';
        const status = order.status || 'SUBMITTED';

        return (
          <div
            key={order.order_id || `${order.symbol}-${order.created_at}`}
            className="glass-surface p-3 rounded-[14px] border border-[rgba(22,21,40,0.08)] shadow-xs flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                    isBuy ? 'bg-emerald-50 text-[#0f9d74]' : 'bg-rose-50 text-[#e5484d]'
                  }`}
                >
                  {isBuy ? 'BUY' : 'SELL'}
                </span>
                <span className="font-mono text-xs font-bold text-[#16151f]">
                  {order.symbol}
                </span>
              </div>
              <span className="text-[10px] font-mono text-[#8a879c]">
                {order.created_at ? new Date(order.created_at * 1000).toLocaleTimeString() : 'Recent'}
              </span>
            </div>

            <div className="flex items-center justify-between text-xs font-mono text-[#6d6b80] pt-1">
              <span>Qty {order.quantity}</span>
              <span className="font-medium text-[#16151f]">
                {order.price ? `$${order.price.toFixed(2)}` : 'Market price'}
              </span>
            </div>

            <div className="flex items-center justify-between pt-1 border-t border-[rgba(22,21,40,0.06)]">
              <span className="text-[10px] font-sans text-[#8a879c]">{role}</span>
              <span
                className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded-full ${
                  status === 'FILLED'
                    ? 'bg-emerald-50 text-[#0f9d74]'
                    : status === 'REJECTED' || status === 'CANCELED'
                    ? 'bg-rose-50 text-[#e5484d]'
                    : 'bg-amber-50 text-[#d97706]'
                }`}
              >
                {status}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
