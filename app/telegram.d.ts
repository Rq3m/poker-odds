interface TelegramWebApp {
  ready(): void;
  expand(): void;
  colorScheme: 'light' | 'dark';
  disableVerticalSwipes?: () => void;
  HapticFeedback?: {
    selectionChanged(): void;
    impactOccurred(style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft'): void;
  };
}

interface Window {
  Telegram?: { WebApp: TelegramWebApp };
}
