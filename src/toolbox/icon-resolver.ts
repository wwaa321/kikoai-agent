import {
  Brain,
  Clock,
  ListTodo,
  StickyNote,
  Bell,
  Calendar,
  Timer,
  CheckSquare,
  FileText,
  Bookmark,
  CalendarClock,
  Radio,
  Globe,
  Terminal,
  Zap,
  Heart,
  Blocks,
  FolderOpen,
  Camera,
  Smartphone,
} from 'lucide-vue-next';
import type { Component } from 'vue';

const ICON_MAP: Record<string, Component> = {
  Brain,
  Clock,
  ListTodo,
  StickyNote,
  Bell,
  Calendar,
  Timer,
  CheckSquare,
  FileText,
  Bookmark,
  CalendarClock,
  Radio,
  Globe,
  Terminal,
  Command: Terminal,
  Zap,
  Heart,
  Blocks,
  FolderOpen,
  Camera,
  Smartphone,
};

export function resolveIcon(name: string, fallback: Component = FileText): Component {
  return ICON_MAP[name] || fallback;
}
