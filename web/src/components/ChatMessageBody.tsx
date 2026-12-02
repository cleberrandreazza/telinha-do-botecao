import { useEffect, useState } from 'react';
import type { ChatMessage } from '../lib/types';
import { splitChatTextParts, firstHttpUrl } from '../lib/chatRich';
import { fetchLinkPreview, type LinkPreviewData } from '../lib/linkPreview';

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function LinkPreviewCard({ preview }: { preview: LinkPreviewData }) {
  return (
    <a
      href={preview.url}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-2 flex gap-2 rounded-lg border border-[#272a37] bg-surface-container/40 overflow-hidden hover:border-primary/40 transition-colors"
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
          <span className="material-symbols-outlined text-[20px]">link</span>
        </span>
      )}
      <span className="min-w-0 py-1.5 pr-2 flex flex-col justify-center">
        <span className="text-[11px] font-semibold text-on-surface truncate">
          {preview.title || preview.siteName || preview.url}
        </span>
        {preview.description ? (
          <span className="text-[10px] text-on-surface-variant line-clamp-2 leading-snug">
            {preview.description}
          </span>
        ) : null}
        <span className="text-[9px] text-outline truncate mt-0.5">{preview.siteName || preview.url}</span>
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
  onDownloadFile?: (message: ChatMessage) => void;
  className?: string;
}

export default function ChatMessageBody({ message, onOpenImage, onDownloadFile, className = '' }: ChatMessageBodyProps) {
  const previewUrl = message.text ? firstHttpUrl(message.text) : null;
  const parts = message.text ? splitChatTextParts(message.text) : [];

  return (
    <div className="min-w-0">
      {message.text ? (
        <p className={`text-[13px] leading-snug text-on-surface/90 whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${className}`}>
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
          className="mt-2 block max-w-full rounded-lg overflow-hidden border border-[#272a37] hover:border-primary/40 transition-colors cursor-pointer"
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
        <div className="mt-2 rounded-lg border border-[#272a37] bg-surface-container/40 px-2.5 py-2 flex flex-col gap-1.5">
          <div className="flex items-center gap-2 min-w-0">
            <span className="material-symbols-outlined text-[18px] text-primary shrink-0">attach_file</span>
            <div className="min-w-0 flex-1">
              <p className="text-[12px] font-medium text-on-surface truncate">{message.attachment.name}</p>
              <p className="text-[10px] text-outline">{formatFileSize(message.attachment.size)}</p>
            </div>
          </div>
          {message.downloadActive ? (
            <div className="h-1.5 rounded-full bg-surface-container-high overflow-hidden">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${Math.min(100, message.downloadProgress ?? 0)}%` }}
              />
            </div>
          ) : null}
          {message.downloadError ? (
            <p className="text-[10px] text-error">{message.downloadError}</p>
          ) : null}
          {onDownloadFile ? (
            <button
              type="button"
              onClick={() => onDownloadFile(message)}
              disabled={message.downloadActive}
              className="self-start text-[11px] font-semibold text-primary hover:underline disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
            >
              {message.downloadActive ? 'Baixando…' : 'Baixar'}
            </button>
          ) : null}
        </div>
      ) : null}

      {previewUrl ? <ChatLinkPreview url={previewUrl} /> : null}
    </div>
  );
}