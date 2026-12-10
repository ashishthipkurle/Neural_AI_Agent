import React, { useState } from 'react';
import { useTradingStore, OrderRecord, TradingState } from '../../../store/tradingStore';
import { LayoutList } from 'lucide-react';
import EmptyState from './EmptyState';

export default function OrdersPane() {
  const recentOrders = useTradingStore((s: TradingState) => s.recentOrders) || [];
  const selectedSymbol = useTradingStore((s: TradingState) => s.selectedSymbol);
  const market = useTradingStore((s: TradingState) => s.market);
  const placeOrder = useTradingStore((s: TradingState) => s.placeOrder);

  const [qty, setQty] = useState('1');
  const [submitting, setSubmitting] = useState(false);
  const [orderFeedback, setOrderFeedback] = useState<string | null>(null);
  const currency = market === 'IND' ? '₹' : '$';

  const handleManualTrade = async (side: 'BUY' | 'SELL') => {
    const parsedQty = parseFloat(qty) || 1;
    setSubmitting(true);
    setOrderFeedback(null);
    const res = await placeOrder(selectedSymbol, side, parsedQty);
    if (res.status === 'FILLED') {
      setOrderFeedback(`${side} ${parsedQty} ${selectedSymbol} filled @ ${currency}${(res.price ?? 0).toFixed(2)}`);
    } else {
      setOrderFeedback(res.error || 'Order failed');
    }
    setSubmitting(false);
  };

  return (
    <div className="flex flex-col gap-2.5 select-none">
      {/* Live Paper/Broker Quick Order Ticket */}
      <div className="glass-surface p-3 rounded-[14px] border border-[rgba(22,21,40,0.08)] shadow-xs flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-sans font-semibold text-[#16151f]">
            Quick order · {selectedSymbol}
          </span>
          <div className="flex items-center gap-1.5">
            <span className="text-[10px] font-mono text-[#6d6b80]">Qty</span>
            <input
              type="number"
              min="0.01"
              step="1"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="w-16 px-2 py-0.5 text-xs font-mono bg-white border border-[rgba(22,21,40,0.12)] rounded-md text-[#16151f] focus:outline-none focus:ring-1 focus:ring-sky-500"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() => void handleManualTrade('BUY')}
            disabled={submitting}
            className="py-1.5 rounded-lg bg-[#0f9d74] hover:bg-[#0d8662] text-white text-xs font-mono font-bold transition-colors disabled:opacity-50"
          >
            BUY MKT
          </button>
          <button
            onClick={() => void handleManualTrade('SELL')}
            disabled={submitting}
            className="py-1.5 rounded-lg bg-[#e5484d] hover:bg-[#cc383d] text-white text-xs font-mono font-bold transition-colors disabled:opacity-50"
          >
            SELL MKT
          </button>
        </div>
        {orderFeedback && (
          <div className="text-[10px] font-mono text-[#0369a1] bg-sky-50 px-2 py-1 rounded-md border border-sky-200/70">
            {orderFeedback}
          </div>
        )}
      </div>

      {recentOrders.length === 0 ? (
        <EmptyState
          icon={<LayoutList size={20} />}
          title="No active orders"
          description="Pending, manual, and engine bracket orders will appear here."
        />
      ) : (
        recentOrders.map((order: OrderRecord) => {
          const isBuy = order.side === 'LONG' || order.side === 'BUY';
          const role = order.order_type || 'Market order';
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
                  {order.price ? `${currency}${order.price.toFixed(2)}` : 'Market price'}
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
        })
      )}
    </div>
  );
}
