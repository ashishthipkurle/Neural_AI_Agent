import React from 'react';

interface IconProps {
  className?: string;
  size?: number;
  active?: boolean;
}

const defaultProps = {
  size: 17,
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  viewBox: '0 0 24 24',
};

// 1. Trading Agent: chart line with axes & duotone area fill
export const TradingIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg trading-icon ${className}`}
    aria-hidden="true"
  >
    {/* Axes */}
    <path d="M3 3v18h18" stroke="currentColor" opacity="0.4" />
    {/* Duotone filled gradient under area */}
    <polygon points="7,15 11,10 15,13 21,5 21,19 7,19" className="f" stroke="none" />
    {/* Animated trend line */}
    <path
      d="M7 15l4-5 4 3 6-8"
      pathLength="1"
      className="trading-line"
      stroke="currentColor"
    />
    <polyline points="17 5 21 5 21 9" className="trading-line" stroke="currentColor" />
  </svg>
);

// 2. Hacking Agent: Shield + "!" with duotone fill
export const HackingIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg hacking-icon ${className}`}
    aria-hidden="true"
  >
    <path
      d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"
      className="f"
      stroke="currentColor"
    />
    <line x1="12" y1="8" x2="12" y2="12" className="hacking-mark" />
    <line x1="12" y1="16" x2="12.01" y2="16" strokeWidth={2.2} className="hacking-mark" />
  </svg>
);

// 3. Coding Agent: </> as two spreading brackets + slash
export const CodingIcon: React.FC<IconProps> = ({ size = 17, className = '', active = false }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg coding-icon ${active ? 'is-active' : ''} ${className}`}
    aria-hidden="true"
  >
    {/* Left bracket */}
    <path d="M8 6L2 12l6 6" className="code-left" />
    {/* Center slash */}
    <path d="M14 4l-4 16" className="code-slash" opacity="0.85" />
    {/* Right bracket */}
    <path d="M16 6l6 6-6 6" className="code-right" />
  </svg>
);

// 4. General Agent: Message bubble with 3 dots & duotone fill
export const GeneralIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg general-icon ${className}`}
    aria-hidden="true"
  >
    <path
      d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"
      className="f"
      stroke="currentColor"
    />
    <circle cx="8.5" cy="12" r="1" fill="currentColor" stroke="none" className="msg-dot msg-dot-1" />
    <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" className="msg-dot msg-dot-2" />
    <circle cx="15.5" cy="12" r="1" fill="currentColor" stroke="none" className="msg-dot msg-dot-3" />
  </svg>
);

// 5. Computer Control: Chip (Cpu) with pulsing inner square
export const CpuIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg cpu-icon ${className}`}
    aria-hidden="true"
  >
    {/* Outer chip body */}
    <rect x="4" y="4" width="16" height="16" rx="3" className="f" stroke="currentColor" />
    {/* Inner core square */}
    <rect x="9" y="9" width="6" height="6" rx="1.2" className="f cpu-core" stroke="currentColor" />
    {/* Connector pins */}
    <path d="M9 1v3M15 1v3M9 20v3M15 20v3M1 9h3M1 15h3M20 9h3M20 15h3" opacity="0.6" />
  </svg>
);

// 6. Workflow Agent: Sparkles with spinning 180deg animation
export const SparkIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg spark-icon ${className}`}
    aria-hidden="true"
  >
    {/* Main 4-point star */}
    <path
      d="M12 2l2.4 6.8 6.8 2.4-6.8 2.4L12 20.4l-2.4-6.8L2.8 11.2l6.8-2.4L12 2z"
      className="f spark-main"
      stroke="currentColor"
    />
    {/* Secondary star */}
    <path
      d="M19 16l1 2.5 2.5 1-2.5 1-1 2.5-1-2.5-2.5-1 2.5-1 1-2.5z"
      className="f spark-secondary"
      stroke="currentColor"
      opacity="0.8"
    />
  </svg>
);

// 7. Content Creator: Pen / feather with wiggle animation
export const PenIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg pen-icon ${className}`}
    aria-hidden="true"
  >
    <g className="pen-body">
      <path
        d="M12 19l7-7 3 3-7 7-3-3z"
        className="f"
        stroke="currentColor"
      />
      <path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z" className="f" stroke="currentColor" />
      <path d="M2 2l7.586 7.586" />
      <circle cx="11" cy="11" r="1.5" fill="currentColor" stroke="none" />
    </g>
  </svg>
);

// 8. Live Camera: Eye with solid dot pupil & blink animation
export const EyeIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg eye-icon ${className}`}
    aria-hidden="true"
  >
    {/* Eye lid outline with duotone fill */}
    <path
      d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"
      className="f eye-contour"
      stroke="currentColor"
    />
    {/* Pupil (solid dot) */}
    <circle
      cx="12"
      cy="12"
      r="3.2"
      fill="currentColor"
      stroke="none"
      className="eye-pupil"
    />
  </svg>
);

// 9. Surveillance CCTV: Camera body + lens with pop animation
export const CctvIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg cctv-icon ${className}`}
    aria-hidden="true"
  >
    <g className="cctv-body">
      {/* Camera casing */}
      <path
        d="M23 7l-7 5 7 5V7z"
        className="f"
        stroke="currentColor"
      />
      <rect x="1" y="5" width="15" height="14" rx="3" className="f" stroke="currentColor" />
      {/* Lens reflection */}
      <circle cx="8.5" cy="12" r="3" stroke="currentColor" opacity="0.6" />
      <circle cx="8.5" cy="12" r="1.2" fill="currentColor" stroke="none" />
    </g>
  </svg>
);

// 10. System Analysis: ECG Pulse line ALWAYS traveling (2s linear infinite)
export const PulseIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg pulse-icon ${className}`}
    aria-hidden="true"
  >
    {/* Faded 30%-opacity baseline copy */}
    <path
      d="M2 12h4l2.5-6 4 12 3-8 2.5 4h4"
      stroke="currentColor"
      opacity="0.3"
      fill="none"
    />
    {/* Bright 30% dash traveling continuously along the line */}
    <path
      d="M2 12h4l2.5-6 4 12 3-8 2.5 4h4"
      pathLength="1"
      stroke="currentColor"
      strokeWidth={defaultProps.strokeWidth + 0.3}
      strokeDasharray="0.3 0.7"
      className="pulse-dash"
      fill="none"
    />
  </svg>
);

// 11. Dashboard: 4-square grid pulsing in sequence (delays 0, 0.08, 0.16, 0.24s)
export const GridIcon: React.FC<IconProps> = ({ size = 17, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox={defaultProps.viewBox}
    fill="none"
    stroke="currentColor"
    strokeWidth={defaultProps.strokeWidth}
    strokeLinecap={defaultProps.strokeLinecap}
    strokeLinejoin={defaultProps.strokeLinejoin}
    className={`sidebar-icon-svg grid-icon ${className}`}
    aria-hidden="true"
  >
    <rect x="3" y="3" width="7" height="7" rx="2" className="f grid-sq grid-sq-1" stroke="currentColor" />
    <rect x="14" y="3" width="7" height="7" rx="2" className="f grid-sq grid-sq-2" stroke="currentColor" />
    <rect x="3" y="14" width="7" height="7" rx="2" className="f grid-sq grid-sq-3" stroke="currentColor" />
    <rect x="14" y="14" width="7" height="7" rx="2" className="f grid-sq grid-sq-4" stroke="currentColor" />
  </svg>
);
