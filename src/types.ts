export interface ReminderRecord {
  shortId: string;
  externalId: string;
  calendarItemId: string;
  listId: string;
  filePath: string;
  title: string;
  notes: string;
  createdAt: string;
  remindAt: string | null;
  remindHasTime: boolean;
  endAt: string | null;
  endHasTime: boolean;
  completed: boolean;
  completedAt: string | null;
  unlinked?: boolean;
}

export interface ReminderList {
  id: string;
  title: string;
  isDefault: boolean;
  allowsModify: boolean;
}

export interface PluginSettings {
  defaultListId: string;
  appendObsidianLink: boolean;
  endTimePrefix: string;
  showCreatedTime: boolean;
  fallbackSyncMinutes: number;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  defaultListId: "",
  appendObsidianLink: true,
  endTimePrefix: "止",
  showCreatedTime: true,
  fallbackSyncMinutes: 5,
};

export interface PluginData {
  settings: PluginSettings;
  records: Record<string, ReminderRecord>;
}

export interface RemoteReminder {
  externalId: string;
  calendarItemId: string;
  listId: string;
  listTitle: string;
  title: string;
  notes: string;
  remindAt: string | null;
  remindHasTime: boolean;
  completed: boolean;
  completionDate: string | null;
  creationDate: string | null;
  lastModifiedDate: string | null;
}

export interface ReminderFormInput {
  title: string;
  remindAt: string | null;
  remindHasTime: boolean;
  endAt: string | null;
  endHasTime: boolean;
  listId: string;
  notes: string;
}
