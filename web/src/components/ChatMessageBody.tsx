import { useEffect, useState } from 'react';
import type { ChatMessage } from '../lib/types';
import { splitChatTextParts, firstHttpUrl } from '../lib/chatRich';
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview';

import ChatFileCard from './ChatFileCard';
import Icon from './ui/Icon';
function LinkPreviewCard({ preview }: { preview: LinkPreviewData }) {
  return (
    <a
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 flex gap-2 rounded-lg border border-line bg-surface-container/40 overflow-hidden hover:border-primary/40 transition-colors"
    >
      {preview.image ? (
        <img
          src={preview.image}
          alt=""
          className="w-16 h-16 object-cover shrink-0 bg-black/40"
          loading="lazy"
        />
      ) : (
        <span className="w-16 h-16 shrink-0 flex items-center justify-center bg-surface-container-high text-outline">
          <Icon name="link" size={20} />
        </span>
      )}
      <span className="min-w-0 py-2 pr-2 flex flex-col justify-center">
        <span className="text-caption font-semibold text-on-surface truncate">
          {preview.title || preview.siteName || preview.url}
        </span>
        {preview.description ? (
          <span className="text-micro text-on-surface-variant line-clamp-2 leading-snug">
            {preview.description}
          </span>
        ) : null}
        <span className="text-micro text-outline truncate mt-0.5">{preview.siteName || preview.url}</span>
      </span>
    </a>
  );
}

function ChatLinkPreview({ url }: { url: string }) {
  const [preview, setPreview] = useState<LinkPreviewData | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchLinkPreview(url).then((data) => {
      if (alive && data && (data.title || data.description || data.image)) setPreview(data);
    });
    return () => {
      alive = false;
    };
  }, [url]);
  if (!preview) return null;
  return <LinkPreviewCard preview={preview} />;
}

interface ChatMessageBodyProps {
  message: ChatMessage;
  onOpenImage?: (src: string) => void;
  /** A mensagem é minha: o arquivo já está nesta máquina. */
  own?: boolean;
  /** Quem enviou continua na sala. Sem essa pessoa não há de onde baixar. */
  senderPresent?: boolean;
  onDownloadFile?: (message: ChatMessage) => void;
  onCancelDownload?: (message: ChatMessage) => void;
  className?: string;
}

export default function ChatMessageBody({ message, own = false, senderPresent = true, onOpenImage, onDownloadFile, onCancelDownload, className = '' }: ChatMessageBodyProps) {
  // Sem legenda, o texto da mensagem é o próprio nome do arquivo, que já está no cartão.
  const text = message.attachment?.name === message.text ? '' : message.text;
  const previewUrl = text ? firstHttpUrl(text) : null;
  const parts = text ? splitChatTextParts(text) : [];

  return (
    <div className="min-w-0">
      {text ? (
        <p className={`text-body leading-snug text-on-surface/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${className}`}>
          {parts.map((part, index) => {
            if (part.kind === 'text') {
              return <span key={`t-${index}`}>{part.value}</span>;
            }
            return (
              <a
                key={`u-${index}`}
                href={part.href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline break-all"
              >
                {part.value}
              </a>
            );
          })}
        </p>
      ) : null}

      {message.imageDataUrl ? (
        <button
          type="button"
          onClick={() => onOpenImage?.(message.imageDataUrl!)}
          className="mt-2 block max-w-full rounded-lg overflow-hidden border border-line hover:border-primary/40 transition-colors cursor-pointer"
        >
          <img
            src={message.imageDataUrl}
            alt="Imagem no chat"
            className="max-h-56 w-auto max-w-full object-contain bg-black/30"
            loading="lazy"
          />
        </button>
      ) : null}

      {message.attachment ? (
        <ChatFileCard
          message={message}
          own={own}
          senderPresent={senderPresent}
          onDownload={(target) => onDownloadFile?.(target)}
          onCancel={(target) => onCancelDownload?.(target)}
        />
      ) : null}

      {previewUrl ? <ChatLinkPreview url={previewUrl} /> : null}
    </div>
  );
}