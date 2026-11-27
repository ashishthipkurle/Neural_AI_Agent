import React from 'react';
import {
  Instagram,
  Linkedin,
  Twitter,
  Youtube,
  FileText,
  Mail
} from 'lucide-react';
import type { PlatformId } from './types';

interface PlatformIconProps {
  platform: PlatformId;
  size?: number;
  className?: string;
  color?: string;
}

export const PlatformIcon: React.FC<PlatformIconProps> = ({
  platform,
  size = 18,
  className = '',
  color
}) => {
  const iconProps = {
    size,
    className,
    color,
    'aria-hidden': true
  };

  switch (platform) {
    case 'instagram':
      return <Instagram {...iconProps} />;
    case 'linkedin':
      return <Linkedin {...iconProps} />;
    case 'twitter':
      return <Twitter {...iconProps} />;
    case 'youtube':
      return <Youtube {...iconProps} />;
    case 'blog':
      return <FileText {...iconProps} />;
    case 'email':
      return <Mail {...iconProps} />;
    default:
      return <FileText {...iconProps} />;
  }
};
