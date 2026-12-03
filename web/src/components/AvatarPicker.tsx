import { useRef, useState } from 'react';
import { colorFromString, encodeAvatarFromFile, getInitials } from '../lib/profile';
import { HoverHint } from './HoverHint';

import Icon from './ui/Icon';
interface AvatarPickerProps {
  nickname: string;
  avatarUrl: string | null;
  onChange: (avatarUrl: string | null) => void;
  sizeClass?: string;
  className?: string;
  title?: string;
}

/** Círculo clicável: escolher, trocar ou remover foto de perfil local. */
export default function AvatarPicker({
  nickname,
  avatarUrl,
  onChange,
  sizeClass = 'w-24 h-24',
  className = '',
  title = 'Alterar foto de perfil',
}: AvatarPickerProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const color = colorFromString(nickname || '?');
  const initials = getInitials(nickname || '?');

  const pickFile = () => {
    if (busy) return;
    inputRef.current?.click();
  };

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const encoded = await encodeAvatarFromFile(file);
      if (encoded) onChange(encoded);
    } finally {
      setBusy(false);
    }
  };

  const remove = (event: React.MouseEvent) => {
    event.stopPropagation();
    onChange(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  return (
    <div className={`relative inline-flex flex-col items-center gap-2 ${className}`.trim()}>
      <HoverHint hint={title}>
        <button
          type="button"
          onClick={pickFile}
          disabled={busy}
          className={`${sizeClass} rounded-full overflow-hidden ring-2 ring-overlay/10 shadow-float relative group cursor-pointer disabled:opacity-60`}
        >
        {avatarUrl ? (
          <img src={avatarUrl} alt="" className="w-full h-full object-cover" draggable={false} />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center text-title font-bold"
            style={{ backgroundColor: `${color}33`, color }}
          >
            {initials}
          </div>
        )}
        <span className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
          <Icon name="photo_camera" size={22} className="text-white" />
        </span>
        </button>
      </HoverHint>
      <form className="sr-only" aria-hidden>
        <input ref={inputRef} type="file" accept="image/*" onChange={onFile} />
      </form>
      {avatarUrl ? (
        <button
          type="button"
          onClick={remove}
          className="text-caption text-on-surface-variant hover:text-error cursor-pointer"
        >
          Remover foto
        </button>
      ) : (
        <span className="text-caption text-on-surface-variant">Toque para escolher uma foto</span>
      )}
    </div>
  );
}