import type sqlite3 from 'sqlite3';
import { randomUUID } from 'crypto';
import { BrowserWindow, Notification, app } from 'electron';
import * as path from 'path';

interface PomodoroState {
  isRunning: boolean;
  type: string;
  duration: number;
  endTime: number;
  startedAt: string;
}

let currentState: PomodoroState | null = null;
let pomodoroTimer: ReturnType<typeof setTimeout> | null = null;

function dbRun(db: sqlite3.Database, sql: string, params: any[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export function getPomodoroState(): PomodoroState | null {
  return currentState;
}

export async function startPomodoro(
  db: sqlite3.Database,
  options?: { duration?: number; type?: string }
): Promise<{ isRunning: boolean; type: string; duration: number; endTime: number }> {
  const duration = options?.duration || 25;
  const type = options?.type || 'work';
  const now = Date.now();
  const endTime = now + duration * 60 * 1000;
  const startedAt = new Date(now).toISOString();

  if (pomodoroTimer) {
    clearTimeout(pomodoroTimer);
  }

  currentState = { isRunning: true, type, duration, endTime, startedAt };

  pomodoroTimer = setTimeout(async () => {
    const id = randomUUID();
    const endedAt = new Date().toISOString();
    try {
      await dbRun(db,
        `INSERT INTO pomodoro_records (id, type, duration, started_at, ended_at, is_completed, note, created_at) VALUES (?, ?, ?, ?, ?, 1, NULL, ?)`,
        [id, type, duration, startedAt, endedAt, endedAt]
      );
    } catch (e) {
      console.error('[Pomodoro] Failed to save record:', e);
    }

    currentState = null;
    pomodoroTimer = null;

    // 发送系统通知
    const typeLabel = type === 'work' ? '专注' : '休息';
    try {
      if (Notification.isSupported()) {
        const iconPath = app.isPackaged
          ? path.join(process.resourcesPath, 'icon.ico')
          : path.join(__dirname, '../../build/icon.ico');
        const notification = new Notification({
          title: `番茄时钟 · ${typeLabel}结束`,
          body: `${duration}分钟${typeLabel}时间到！${type === 'work' ? '该休息一下了' : '继续加油吧'}`,
          icon: iconPath,
        });
        notification.show();
        notification.on('click', () => {
          const w = BrowserWindow.getAllWindows()[0];
          if (w && !w.isDestroyed()) {
            w.show();
            w.focus();
          }
        });
      }
    } catch (e) {
      console.error('[Pomodoro] Failed to send notification:', e);
    }

    const win = BrowserWindow.getAllWindows()[0];
    if (win && !win.isDestroyed()) {
      win.webContents.send('pomodoro:finished', { type, duration });
    }
  }, duration * 60 * 1000);

  return { isRunning: true, type, duration, endTime };
}

export async function stopPomodoro(db: sqlite3.Database): Promise<{ isRunning: boolean }> {
  if (pomodoroTimer) {
    clearTimeout(pomodoroTimer);
    pomodoroTimer = null;
  }

  if (currentState?.isRunning) {
    const id = randomUUID();
    const endedAt = new Date().toISOString();
    try {
      await dbRun(db,
        `INSERT INTO pomodoro_records (id, type, duration, started_at, ended_at, is_completed, note, created_at) VALUES (?, ?, ?, ?, ?, 0, '手动停止', ?)`,
        [id, currentState.type, currentState.duration, currentState.startedAt, endedAt, endedAt]
      );
    } catch (e) {
      console.error('[Pomodoro] Failed to save record:', e);
    }
  }

  currentState = null;
  return { isRunning: false };
}
