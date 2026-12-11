import type { ThemeSource } from "@shared/ipc";
import type { ResolvedTheme } from "../hooks/useTheme";

interface AppearanceSettingsTabProps {
  readonly themePreference: ThemeSource;
  readonly systemTheme: ResolvedTheme;
  readonly onChangeTheme: (next: ThemeSource) => void;
}

interface ThemeOptionMeta {
  readonly value: ThemeSource;
  readonly label: string;
  readonly description: string;
}

const THEME_OPTIONS: readonly ThemeOptionMeta[] = [
  {
    value: "light",
    label: "Light",
    description: "Pure white canvas with a soft neutral sidebar.",
  },
  {
    value: "dark",
    label: "Dark",
    description: "Deep charcoal canvas with crisp high-contrast ink.",
  },
  {
    value: "system",
    label: "System",
    description: "Automatically matches your OS appearance.",
  },
];

function ThemePreview({ variant }: { readonly variant: ThemeSource }) {
  if (variant === "light") {
    return (
      <div
        aria-hidden="true"
        className="flex h-24 w-full overflow-hidden rounded-lg border border-black/10 bg-[#ffffff]"
      >
        <div className="flex w-[32%] flex-col gap-1.5 border-r border-black/[0.06] bg-[#f6f6f7] p-2">
          <div className="flex gap-1">
            <span className="size-1.5 rounded-full bg-[#ff5f57]" />
            <span className="size-1.5 rounded-full bg-[#febc2e]" />
            <span className="size-1.5 rounded-full bg-[#28c840]" />
          </div>
          <div className="mt-1 h-1.5 w-10 rounded-full bg-[#111112]/80" />
          <div className="h-3.5 w-full rounded bg-black/[0.075]" />
          <div className="h-1.5 w-11 rounded-full bg-[#5c5c62]/45" />
          <div className="h-1.5 w-9 rounded-full bg-[#5c5c62]/35" />
        </div>
        <div className="flex flex-1 flex-col gap-2 bg-[#ffffff] p-3">
          <div className="h-2.5 w-24 rounded-full bg-[#111112]" />
          <div className="flex flex-col gap-1">
            <div className="h-1.5 w-full rounded-full bg-[#111112]/25" />
            <div className="h-1.5 w-5/6 rounded-full bg-[#111112]/20" />
          </div>
          <div className="mt-auto flex items-center gap-1.5">
            <span className="h-2.5 w-8 rounded bg-[#f2f2f4] ring-1 ring-black/[0.06]" />
            <span className="size-1.5 rounded-full bg-[#387bf9]" />
          </div>
        </div>
      </div>
    );
  }

  if (variant === "dark") {
    return (
      <div
        aria-hidden="true"
        className="flex h-24 w-full overflow-hidden rounded-lg border border-white/10 bg-[#101012]"
      >
        <div className="flex w-[32%] flex-col gap-1.5 border-r border-white/[0.06] bg-[#161618] p-2">
          <div className="flex gap-1">
            <span className="size-1.5 rounded-full bg-[#ff5f57]" />
            <span className="size-1.5 rounded-full bg-[#febc2e]" />
            <span className="size-1.5 rounded-full bg-[#28c840]" />
          </div>
          <div className="mt-1 h-1.5 w-10 rounded-full bg-[#f3f3f5]/85" />
          <div className="h-3.5 w-full rounded bg-white/[0.09]" />
          <div className="h-1.5 w-11 rounded-full bg-[#9a9aa3]/50" />
          <div className="h-1.5 w-9 rounded-full bg-[#9a9aa3]/35" />
        </div>
        <div className="flex flex-1 flex-col gap-2 bg-[#101012] p-3">
          <div className="h-2.5 w-24 rounded-full bg-[#f3f3f5]" />
          <div className="flex flex-col gap-1">
            <div className="h-1.5 w-full rounded-full bg-[#f3f3f5]/25" />
            <div className="h-1.5 w-5/6 rounded-full bg-[#f3f3f5]/18" />
          </div>
          <div className="mt-auto flex items-center gap-1.5">
            <span className="h-2.5 w-8 rounded bg-[#1d1d21] ring-1 ring-white/[0.06]" />
            <span className="size-1.5 rounded-full bg-[#38bdf8]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      aria-hidden="true"
      className="flex h-24 w-full overflow-hidden rounded-lg border border-border-control"
    >
      {/* Left half: Light */}
      <div className="flex w-1/2 flex-col gap-2 border-r border-black/10 bg-[#ffffff] p-2.5">
        <div className="flex gap-1">
          <span className="size-1.5 rounded-full bg-[#ff5f57]" />
          <span className="size-1.5 rounded-full bg-[#febc2e]" />
          <span className="size-1.5 rounded-full bg-[#28c840]" />
        </div>
        <div className="h-2 w-12 rounded-full bg-[#111112]" />
        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-full rounded-full bg-[#111112]/25" />
          <div className="h-1.5 w-4/5 rounded-full bg-[#111112]/18" />
        </div>
        <span className="mt-auto size-1.5 rounded-full bg-[#387bf9]" />
      </div>
      {/* Right half: Dark */}
      <div className="flex w-1/2 flex-col gap-2 bg-[#101012] p-2.5">
        <div className="h-1.5" />
        <div className="h-2 w-12 rounded-full bg-[#f3f3f5]" />
        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-full rounded-full bg-[#f3f3f5]/25" />
          <div className="h-1.5 w-4/5 rounded-full bg-[#f3f3f5]/18" />
        </div>
        <span className="mt-auto size-1.5 rounded-full bg-[#38bdf8]" />
      </div>
    </div>
  );
}

export function AppearanceSettingsTab({
  themePreference,
  systemTheme,
  onChangeTheme,
}: AppearanceSettingsTabProps) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px]/6 font-semibold tracking-[-0.01em] text-text-primary">
          Appearance
        </h3>
        <p className="text-[13px]/5 text-text-secondary">
          Choose how Saphren looks on your screen. Changes apply immediately.
        </p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <span id="theme-group-label" className="text-[13px]/5 font-medium text-text-primary">
            Theme
          </span>
          {themePreference === "system" && (
            <span className="text-xs/4 text-text-muted">
              Currently {systemTheme === "dark" ? "Dark" : "Light"}
            </span>
          )}
        </div>

        <div
          role="radiogroup"
          aria-labelledby="theme-group-label"
          className="grid grid-cols-1 gap-3 sm:grid-cols-3"
        >
          {THEME_OPTIONS.map((option) => {
            const isSelected = themePreference === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={isSelected}
                onClick={() => onChangeTheme(option.value)}
                className={
                  isSelected
                    ? "flex flex-col gap-2.5 rounded-xl border border-accent bg-surface p-2.5 text-left ring-1 ring-accent transition-colors duration-150"
                    : "flex flex-col gap-2.5 rounded-xl border border-border-control bg-surface p-2.5 text-left transition-colors duration-150 hover:border-border-control-hover hover:bg-surface-hover"
                }
              >
                <ThemePreview variant={option.value} />
                <div className="flex flex-col gap-0.5 px-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px]/5 font-medium text-text-primary">
                      {option.label}
                    </span>
                    <span
                      aria-hidden="true"
                      className={
                        isSelected
                          ? "flex size-4 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink"
                          : "flex size-4 shrink-0 items-center justify-center rounded-full border border-border-control"
                      }
                    >
                      {isSelected && (
                        <svg width="10" height="10" viewBox="0 0 16 16" fill="none">
                          <path
                            d="M3.5 8.5L6.5 11.5L12.5 4.5"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      )}
                    </span>
                  </div>
                  <p className="text-[11.5px]/4 text-text-muted">{option.description}</p>
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
