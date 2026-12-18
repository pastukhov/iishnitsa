import { getDeviceLanguageCode } from "@/lib/locale";
import { useMemo } from "react";

/**
 * UI translations for the application.
 * Supports English (en) and Russian (ru).
 */
export const TRANSLATIONS = {
  en: {
    // App identity
    appName: "Iishnitsa",
    appSubtitle: "Chat with AI",

    // Drawer navigation
    newChat: "New Chat",
    recentChats: "Recent Chats",
    noChatsYet: "No chats yet",
    about: "About",
    settings: "Settings",

    // Actions and alerts
    deleteChat: "Delete Chat",
    delete: "Delete",
    cancel: "Cancel",

    // Message actions
    copy: "Copy",
    deleteMessage: "Delete Message",
    regenerate: "Regenerate",
    stopResponse: "Stop response",
    responseStopped: "Response stopped",
    stoppedToolWarning: "A tool request was sent. It may have already run.",

    // Undo actions
    chatDeleted: "Chat deleted",
    tapToUndo: "Tap to undo",
    serverRemoved: "Server removed",
    skillRemoved: "Skill removed",
    memoriesCleared: "Memories cleared",

    // Date formatting
    yesterday: "Yesterday",

    // About screen
    releaseNotes: "Release Notes",
    checkingForUpdates: "Checking for updates...",
    updateAvailable: "Update available",
    upToDate: "You're up to date",
    currentVersion: "Current version",
    latestVersion: "Latest version",
    updateNow: "Update",
    viewRelease: "View release",
    updateCheckFailed: "Could not check updates",
    publishedOn: "Published",

    // Prompt selector
    selectPrompt: "Select Prompt",
    searchPrompts: "Search prompts...",
    startWithoutPrompt: "Start without prompt",
    noPromptsFound: "No prompts found",
    favoritePrompts: "Favorites",
    recentPrompts: "Recent",
    allPrompts: "All Prompts",
    searchResults: "Search Results",
    loading: "Loading...",
    historyReadFailed: "Could not read saved chats and settings.",
    retry: "Retry",
  },
  ru: {
    // App identity
    appName: "Иишница",
    appSubtitle: "Чат с ИИ",

    // Drawer navigation
    newChat: "Новый чат",
    recentChats: "Недавние чаты",
    noChatsYet: "Пока нет чатов",
    about: "О приложении",
    settings: "Настройки",

    // Actions and alerts
    deleteChat: "Удалить чат",
    delete: "Удалить",
    cancel: "Отмена",

    // Message actions
    copy: "Копировать",
    deleteMessage: "Удалить сообщение",
    regenerate: "Перегенерировать",
    stopResponse: "Остановить ответ",
    responseStopped: "Ответ остановлен",
    stoppedToolWarning:
      "Запрос к инструменту отправлен. Он мог уже выполниться.",

    // Undo actions
    chatDeleted: "Чат удалён",
    tapToUndo: "Нажмите для отмены",
    serverRemoved: "Сервер удалён",
    skillRemoved: "Скилл удалён",
    memoriesCleared: "Память очищена",

    // Date formatting
    yesterday: "Вчера",

    // About screen
    releaseNotes: "История изменений",
    checkingForUpdates: "Проверяем обновления...",
    updateAvailable: "Доступно обновление",
    upToDate: "У вас актуальная версия",
    currentVersion: "Текущая версия",
    latestVersion: "Последняя версия",
    updateNow: "Обновить",
    viewRelease: "Открыть релиз",
    updateCheckFailed: "Не удалось проверить обновления",
    publishedOn: "Опубликовано",

    // Prompt selector
    selectPrompt: "Выбрать промпт",
    searchPrompts: "Поиск промптов...",
    startWithoutPrompt: "Начать без промпта",
    noPromptsFound: "Промпты не найдены",
    favoritePrompts: "Избранное",
    recentPrompts: "Недавние",
    allPrompts: "Все промпты",
    searchResults: "Результаты поиска",
    loading: "Загрузка...",
    historyReadFailed: "Не удалось прочитать переписку и настройки.",
    retry: "Повторить",
  },
};

export type TranslationKey = keyof typeof TRANSLATIONS.en;
export type Translations = typeof TRANSLATIONS.en;
export type SupportedLocale = keyof typeof TRANSLATIONS;

/**
 * Get locale key from full locale string.
 * Normalizes and extracts language code (e.g., "ru-RU" → "ru").
 */
function getLocaleKey(locale?: string): string | null {
  if (!locale) return null;
  const normalized = locale.toLowerCase();
  return normalized.split("-")[0];
}

/**
 * Get translations for the specified locale.
 * Falls back to English if locale is not supported.
 *
 * @param locale - Optional locale code (e.g., 'ru', 'en'). Defaults to device locale.
 * @returns Translations object with all UI strings
 */
export function getTranslations(locale?: string): Translations {
  const deviceLocale = locale || getDeviceLanguageCode();
  const key = getLocaleKey(deviceLocale);

  if (key && key in TRANSLATIONS) {
    return TRANSLATIONS[key as SupportedLocale];
  }

  // Fallback to English
  if (__DEV__ && key && !(key in TRANSLATIONS)) {
    console.warn(
      `[translations] Unsupported locale "${key}", falling back to English`,
    );
  }

  return TRANSLATIONS.en;
}

/**
 * React hook to get localized translations.
 * Automatically detects device locale and provides appropriate translations.
 *
 * @returns Translations object with all UI strings
 */
export function useTranslations(): Translations {
  const deviceLocale = getDeviceLanguageCode();

  return useMemo(() => {
    return getTranslations(deviceLocale);
  }, [deviceLocale]);
}
