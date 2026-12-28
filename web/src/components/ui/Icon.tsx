import {
  Activity, AlertCircle, AppWindow, ArrowLeft, ChevronLeft, ChevronRight, Search, Camera, Check, ChevronDown, ChevronUp, CircleCheck, CircleStop, Captions, Clapperboard, Film,
  Cloud, CloudOff, Copy, Crop, Download, Ellipsis, PanelLeftOpen, PanelRightOpen, HeadphoneOff, Headphones, PhoneOff, Signal, Eye, FileUp, File, FileX, Folder, HardDrive, IdCard, Image, ImagePlay, Languages, Info, Layers, LayoutGrid, Link, LoaderCircle, Lock, LogIn, LogOut,
  Maximize, Megaphone, MessageCircle, MessageSquare, MessagesSquare, Mic, MicOff, Minimize, Minus, MonitorCog, Moon,
  PanelLeftClose, PanelRight, PanelRightClose, Paperclip, Pause, Pencil, PictureInPicture2, Play, Plus, Proportions, RefreshCw, RotateCcw, Scaling,
  ScreenShare, ScreenShareOff, Send, Settings, ShieldCheck, SkipForward, SlidersHorizontal, Spotlight, TriangleAlert, Users, Video, VideoOff, Volume,
  Volume1, Volume2, VolumeX, X, Trash2, UserMinus, PawPrint, Crown, GripVertical, ListVideo, UserPlus, type LucideIcon,
} from 'lucide-react';

/**
 * Ícones do app: um conjunto só (Lucide, SVG embutido — não depende de fonte externa).
 * Os nomes são os antigos do Material Symbols, para a troca não mexer na lógica que escolhe o ícone.
 */
const ICONS: Record<string, LucideIcon> = {
  activity: Activity,
  delete: Trash2,
  person_remove: UserMinus,
  pets: PawPrint,
  add: Plus,
  crown: Crown,
  drag_indicator: GripVertical,
  queue: ListVideo,
  person_add: UserPlus,
  attach_file: Paperclip,
  badge: IdCard,
  campaign: Megaphone,
  chat: MessageSquare,
  chat_bubble: MessageCircle,
  check: Check,
  check_circle: CircleCheck,
  close: X,
  closed_caption: Captions,
  aspect_ratio: Proportions,
  cloud: Cloud,
  cloud_off: CloudOff,
  crop: Crop,
  content_copy: Copy,
  devices: MonitorCog,
  dock_to_left: PanelLeftClose,
  dock_to_right: PanelRightClose,
  download: Download,
  arrow_back: ArrowLeft,
  chevron_left: ChevronLeft,
  chevron_right: ChevronRight,
  search: Search,
  expand_less: ChevronUp,
  expand_more: ChevronDown,
  forum: MessagesSquare,
  fit_screen: Scaling,
  fullscreen: Maximize,
  fullscreen_exit: Minimize,
  gif_box: ImagePlay,
  grid_view: LayoutGrid,
  image: Image,
  info: Info,
  layers: Layers,
  link: Link,
  lock: Lock,
  login: LogIn,
  logout: LogOut,
  bedtime: Moon,
  mic: Mic,
  mic_off: MicOff,
  pause: Pause,
  photo_camera: Camera,
  picture_in_picture_alt: PictureInPicture2,
  play_arrow: Play,
  progress_activity: LoaderCircle,
  remove: Minus,
  replay: RotateCcw,
  screen_share: ScreenShare,
  security: ShieldCheck,
  send: Send,
  settings: Settings,
  skip_next: SkipForward,
  spotlight: Spotlight,
  stop_circle: CircleStop,
  stop_screen_share: ScreenShareOff,
  sync: RefreshCw,
  system_update: Download,
  tab_unselected: AppWindow,
  theaters: Clapperboard,
  tune: SlidersHorizontal,
  upload_file: FileUp,
  draft: File,
  draft_off: FileX,
  folder: Folder,
  edit: Pencil,
  translate: Languages,
  hard_drive: HardDrive,
  group: Users,
  videocam: Video,
  videocam_off: VideoOff,
  view_sidebar: PanelRight,
  visibility: Eye,
  volume_down: Volume1,
  volume_mute: Volume,
  volume_off: VolumeX,
  volume_up: Volume2,
  warning: TriangleAlert,
  error: AlertCircle,
  movie: Film,
  more_horiz: Ellipsis,
  headset: Headphones,
  headset_off: HeadphoneOff,
  signal: Signal,
  phone_off: PhoneOff,
  panel_left_open: PanelLeftOpen,
  panel_right_open: PanelRightOpen,
};

export type IconName = keyof typeof ICONS;

interface IconProps {
  name: string;
  /** Tamanho em px (padrão 20). */
  size?: number;
  className?: string;
  strokeWidth?: number;
  title?: string;
}

export default function Icon({ name, size = 20, className, strokeWidth = 1.75, title }: IconProps) {
  const Cmp = ICONS[name];
  if (!Cmp) {
    if (import.meta.env.DEV) console.warn(`[Icon] nome sem mapeamento: ${name}`);
    return null;
  }
  return (
    <Cmp
      width={size}
      height={size}
      strokeWidth={strokeWidth}
      className={`shrink-0 ${className ?? ''}`}
      aria-hidden={title ? undefined : true}
      aria-label={title}
      role={title ? 'img' : undefined}
    />
  );
}
