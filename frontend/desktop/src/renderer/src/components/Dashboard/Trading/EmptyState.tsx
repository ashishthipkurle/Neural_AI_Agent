import React from 'react';

interface EmptyStateProps {
  icon: React.ReactNode;
  title: string;
  description: string;
}

export default function EmptyState({ icon, title, description }: EmptyStateProps) {
  return (
    <div className="w-full h-full min-h-[220px] flex flex-col items-center justify-center text-center p-6 glass-surface rounded-[18px] border border-[rgba(22,21,40,0.06)] shadow-xs select-none">
      <div className="p-3 rounded-2xl bg-white/80 border border-[rgba(22,21,40,0.08)] text-[#6d6b80] mb-3 shadow-xs">
        {icon}
      </div>
      <h3 className="text-sm font-sans font-medium text-[#16151f] mb-1">
        {title}
      </h3>
      <p className="text-xs font-sans text-[#6d6b80] max-w-[260px] leading-relaxed">
        {description}
      </p>
    </div>
  );
}

