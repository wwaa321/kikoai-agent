import { ipcMain } from 'electron';
import type sqlite3 from 'sqlite3';
import { startPomodoro, stopPomodoro, getPomodoroState } from './pomodoro-state';

export function registerPomodoroHandlers(db: sqlite3.Database) {
  ipcMain.handle('pomodoro-start', async (_event, args?: { duration?: number; type?: string }) => {
    return startPomodoro(db, args);
  });

  ipcMain.handle('pomodoro-stop', async () => {
    return stopPomodoro(db);
  });

  ipcMain.handle('pomodoro-status', async () => {
    const state = getPomodoroState();
    if (!state?.isRunning) {
      return { isRunning: false };
    }
    return {
      isRunning: true,
      type: state.type,
      duration: state.duration,
      endTime: state.endTime,
    };
  });
}
