/**
 * 图标：lucide-react（受控图标清单，避免各业务随意 import）。
 * 全部图标 aria-hidden（装饰性）；可交互按钮另用 aria-label。
 */

import type { CSSProperties } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Ban,
  Bell,
  BellOff,
  ChartLine,
  Check,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Database,
  Download,
  Ellipsis,
  EllipsisVertical,
  ExternalLink,
  Eye,
  EyeOff,
  File,
  Flag,
  Hash,
  Image as ImageIcon,
  Info,
  Link as LinkIcon,
  List,
  LoaderCircle,
  Lock,
  LogOut,
  Menu as MenuIcon,
  MessageSquare,
  Mic,
  Moon,
  Monitor,
  PanelLeft,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  PinOff,
  Plus,
  Radio,
  Reply,
  RotateCw,
  ScrollText,
  Search,
  Settings,
  ShieldCheck,
  Smile,
  SquarePen,
  Sun,
  Trash2,
  TriangleAlert,
  Undo2,
  User,
  UserPlus,
  UserRound,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';

const ICONS = {
  back: ArrowLeft,
  forward: ArrowRight,
  open: ExternalLink,
  ban: Ban,
  bell: Bell,
  bellOff: BellOff,
  pin: Pin,
  pinOff: PinOff,
  volume: Volume2,
  volumeOff: VolumeX,
  undo: Undo2,
  chevronLeft: ChevronLeft,
  chevronRight: ChevronRight,
  monitor: Monitor,
  userRound: UserRound,
  wifiOff: WifiOff,
  metrics: ChartLine,
  check: Check,
  checkDouble: CheckCheck,
  info: Info,
  clock: Clock,
  chat: MessageSquare,
  more: Ellipsis,
  moreVertical: EllipsisVertical,
  eye: Eye,
  eyeOff: EyeOff,
  file: File,
  settings: Settings,
  image: ImageIcon,
  link: LinkIcon,
  list: List,
  lock: Lock,
  search: Search,
  mic: Mic,
  send: ArrowUp,
  attach: Paperclip,
  edit: Pencil,
  call: Phone,
  plus: Plus,
  reply: Reply,
  refresh: RotateCw,
  shield: ShieldCheck,
  logout: LogOut,
  spinner: LoaderCircle,
  sun: Sun,
  moon: Moon,
  warning: TriangleAlert,
  trash: Trash2,
  user: User,
  userPlus: UserPlus,
  group: Users,
  online: Wifi,
  close: X,
  copy: Copy,
  report: Flag,
  broadcast: Radio,
  archive: Database,
  audit: ScrollText,
  panel: PanelLeft,
  menu: MenuIcon,
  compose: SquarePen,
  hash: Hash,
  emoji: Smile,
  download: Download,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export interface IconProps {
  name: IconName;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  style?: CSSProperties;
  title?: string;
  spin?: boolean;
}

const SIZE_PX: Record<NonNullable<IconProps['size']>, number> = { sm: 16, md: 18, lg: 22 };

export function Icon({ name, size = 'md', className, style, title, spin }: IconProps) {
  const Def = ICONS[name];
  if (!Def) return null;
  const classes = [spin ? 'uf-spin' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <Def
      size={SIZE_PX[size]}
      strokeWidth={1.75}
      className={classes || undefined}
      style={style}
      aria-hidden={title ? undefined : true}
      aria-label={title}
    />
  );
}
