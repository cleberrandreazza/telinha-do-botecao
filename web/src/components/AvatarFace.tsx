import { useState, type CSSProperties } from 'react';
import { colorFromString, getInitials, peerAvatarSrc } from '../lib/profile';

interface AvatarFaceProps {
  nickname: string;
  avatarUrl?: string;
  className?: string;
  initialsClassName?: string;
  initialsStyle?: CSSProperties;
}

/** Foto circular com fallback para iniciais coloridas. */
export default function AvatarFace({
  nickname,
  avatarUrl,
  className = 'w-8 h-8 rounded-full',
  initialsClassName = 'text-label font-bold',
  initialsStyle,
}: AvatarFaceProps) {
  const [broken, setBroken] = useState(false);
  const color = colorFromString(nickname);
  const src = peerAvatarSrc(avatarUrl);

  if (src && !broken) {
    return (
      <img
        src={src}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className={`${className} object-cover object-center overflow-hidden`}
        draggable={false}
      />
    );
  }

  return (
    <div
      className={`${className} flex items-center justify-center overflow-hidden ${initialsClassName}`}
      style={initialsStyle ?? { backgroundColor: `${color}33`, color }}
    >
      {getInitials(nickname)}
    </div>
  );
}