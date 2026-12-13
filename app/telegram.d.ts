interface TelegramWebApp {
  ready(): void;
  expand(): void;
  isFullscreen?: boolean;
  requestFullscreen?: () => void;
  exitFullscreen?: () => void;
  safeAreaInset?: { top: number };
  contentSafeAreaInset?: { top: number };
  colorScheme: 'light' | 'dark';
  platform: string;
  initData?: string;
  initDataUnsafe?: { start_param?: string };
  isVersionAtLeast?: (version: string) => boolean;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  onEvent?: (event: 'fullscreenChanged' | 'fullscreenFailed' | 'contentSafeAreaChanged' | 'safeAreaChanged' | 'themeChanged' | 'activated' | 'deactivated', handler: () => void) => void;
  openTelegramLink?: (url: string) => void;
  BackButton?: {
    show(): void;
    hide(): void;
    onClick(handler: () => void): void;
  };
  HapticFeedback?: {
    selectionChanged(): void;
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
    notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
  };
}

interface Window {
  Telegram?: { WebApp: TelegramWebApp };
}

interface ImportMetaEnv {
  readonly VITE_SERVER_URL?: string;
  readonly VITE_TG_BOT?: string;
  readonly VITE_TG_APP?: string;
}
