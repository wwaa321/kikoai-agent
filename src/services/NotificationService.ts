export type NotificationType = 'success' | 'error' | 'info' | 'warning';

export interface NotificationOptions {
  type: NotificationType;
  message: string;
  duration?: number;
  source?: string;
  action?: {
    label: string;
    handler: () => void;
  };
}

export type NotificationHandler = (notification: NotificationOptions) => void;

class NotificationServiceImpl {
  private handlers: NotificationHandler[] = [];
  private history: NotificationOptions[] = [];
  private maxHistory = 50;

  registerHandler(handler: NotificationHandler) {
    this.handlers.push(handler);
  }

  removeHandler(handler: NotificationHandler) {
    this.handlers = this.handlers.filter(h => h !== handler);
  }

  notify(options: NotificationOptions) {
    const enriched: NotificationOptions = {
      duration: 3000,
      ...options,
    };

    this.history.unshift(enriched);
    if (this.history.length > this.maxHistory) {
      this.history.pop();
    }

    this.handlers.forEach(handler => {
      try {
        handler(enriched);
      } catch (e) {
        console.error('[NotificationService] Handler error:', e);
      }
    });
  }

  success(message: string, source?: string) {
    this.notify({ type: 'success', message, source });
  }

  error(message: string, source?: string) {
    this.notify({ type: 'error', message, source });
  }

  info(message: string, source?: string) {
    this.notify({ type: 'info', message, source });
  }

  warning(message: string, source?: string) {
    this.notify({ type: 'warning', message, source });
  }

  getHistory(): NotificationOptions[] {
    return [...this.history];
  }
}

export const NotificationService = new NotificationServiceImpl();
