interface TelegramWebApp {
  ready(): void;
  expand(): void;
  colorScheme: 'light' | 'dark';
  platform: string;
  isVersionAtLeast?: (version: string) => boolean;
  disableVerticalSwipes?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  onEvent?: (event: 'themeChanged', handler: () => void) => void;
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
