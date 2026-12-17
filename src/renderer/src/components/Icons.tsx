import type { ReactNode } from "react";

interface IconProps {
  readonly size?: number;
  readonly strokeWidth?: number;
  readonly className?: string;
}

function SvgIcon({
  size = 16,
  strokeWidth = 1.6,
  className,
  children,
}: IconProps & { readonly children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function FolderPlusSvg(props: IconProps) {
  return (
    <SvgIcon size={16} strokeWidth={1.6} {...props}>
      <path d="M12 10v6" />
      <path d="M9 13h6" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </SvgIcon>
  );
}

export function SidebarToggleSvg(props: IconProps) {
  return (
    <SvgIcon size={16} strokeWidth={1.6} {...props}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
    </SvgIcon>
  );
}

export function ChevronDownSvg(props: IconProps) {
  return (
    <SvgIcon size={13} strokeWidth={2} {...props}>
      <path d="m6 9 6 6 6-6" />
    </SvgIcon>
  );
}

export function ChevronRightSvg(props: IconProps) {
  return (
    <SvgIcon size={12} strokeWidth={1.8} {...props}>
      <path d="m9 18 6-6-6-6" />
    </SvgIcon>
  );
}

export function FileDocSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </SvgIcon>
  );
}

export function FilePlusSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M9 15h6" />
      <path d="M12 12v6" />
    </SvgIcon>
  );
}

export function BoardSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <circle cx="17.5" cy="17.5" r="3.5" />
    </SvgIcon>
  );
}

export function FolderOpenSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" />
    </SvgIcon>
  );
}

export function FolderClosedSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </SvgIcon>
  );
}

export function SettingsGearSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.6} {...props}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </SvgIcon>
  );
}

export function PlusSvg(props: IconProps) {
  return (
    <SvgIcon size={16} strokeWidth={1.7} {...props}>
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </SvgIcon>
  );
}

export function SearchSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </SvgIcon>
  );
}

export function HistoryClockSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </SvgIcon>
  );
}

export function MoreHorizontalSvg(props: IconProps) {
  return (
    <SvgIcon size={16} strokeWidth={1.8} {...props}>
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </SvgIcon>
  );
}

export function BulletListSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M9 6h11" />
      <path d="M9 12h11" />
      <path d="M9 18h11" />
      <circle cx="4.5" cy="6" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="12" r="1" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="18" r="1" fill="currentColor" stroke="none" />
    </SvgIcon>
  );
}

export function OrderedListSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M10 6h10" />
      <path d="M10 12h10" />
      <path d="M10 18h10" />
      <path d="M4 5.5 5.5 4v5" />
      <path d="M4 9h3" />
      <path d="M4 15.5a1.5 1.5 0 0 1 3 0c0 1.2-3 2-3 3.5h3" />
    </SvgIcon>
  );
}

export function TodoListSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m8.5 12.2 2.3 2.3 4.7-5" />
    </SvgIcon>
  );
}

export function CodeBracesSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M8 5a2 2 0 0 0-2 2v3a2 2 0 0 1-2 2 2 2 0 0 1 2 2v3a2 2 0 0 0 2 2" />
      <path d="M16 5a2 2 0 0 1 2 2v3a2 2 0 0 0 2 2 2 2 0 0 0-2 2v3a2 2 0 0 1-2 2" />
    </SvgIcon>
  );
}

export function BlockquoteSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M13 7h7" />
      <path d="M13 12h7" />
      <path d="M4 17h16" />
      <path d="M4 11V8a1 1 0 0 1 1-1h2v4H4Z" />
      <path d="M9 11V8a1 1 0 0 1 1-1h1v4H9Z" />
    </SvgIcon>
  );
}

export function HorizontalRuleSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.8} {...props}>
      <path d="M4 12h16" />
    </SvgIcon>
  );
}

export function IndentSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M11 6h9" />
      <path d="M11 12h9" />
      <path d="M11 18h9" />
      <path d="m4 8 4 4-4 4" />
    </SvgIcon>
  );
}

export function OutdentSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M11 6h9" />
      <path d="M11 12h9" />
      <path d="M11 18h9" />
      <path d="m8 8-4 4 4 4" />
    </SvgIcon>
  );
}

export function ScissorsSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <circle cx="6.5" cy="7.5" r="2.5" />
      <circle cx="6.5" cy="16.5" r="2.5" />
      <path d="M20 5 8.5 14.7" />
      <path d="M14.5 14.3 20 19" />
      <path d="M8.5 9.3 12 12" />
    </SvgIcon>
  );
}

export function CopySvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </SvgIcon>
  );
}

export function TrashSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <path d="M4 7h16" />
      <path d="M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7" />
      <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </SvgIcon>
  );
}

export function PlusSquareSvg(props: IconProps) {
  return (
    <SvgIcon size={15} strokeWidth={1.7} {...props}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 8.5v7" />
      <path d="M8.5 12h7" />
    </SvgIcon>
  );
}
