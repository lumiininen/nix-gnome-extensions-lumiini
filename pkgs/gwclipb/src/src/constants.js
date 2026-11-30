/**
 * Shared constants and settings keys for GWClipb (GNOME 50).
 */

export const SettingsKey = Object.freeze({
    TOGGLE_CLIPBOARD_SHORTCUT: 'toggle-clipboard-shortcut',
    TOGGLE_EMOJI_SHORTCUT: 'toggle-emoji-shortcut',
    CAPTURE_ENABLED: 'capture-enabled',
    MAX_HISTORY: 'max-history',
    AUTO_PASTE: 'auto-paste',
    PASTE_DELAY_MS: 'paste-delay-ms',
    CAPTURE_IMAGES: 'capture-images',
    IGNORE_PASSWORDS: 'ignore-passwords',
    POPUP_AT_CURSOR: 'popup-at-cursor',
    RECENT_EMOJIS: 'recent-emojis',
    RECENT_SYMBOLS: 'recent-symbols',
});

export const TabId = Object.freeze({
    CLIPBOARD: 'clipboard',
    EMOJI: 'emoji',
    SYMBOLS: 'symbols',
});

export const EntryType = Object.freeze({
    TEXT: 'text',
    IMAGE: 'image',
});

export const Timing = Object.freeze({
    FADE_IN_MS: 110,
    FADE_OUT_MS: 60,
    CAPTURE_DEBOUNCE_MS: 45,
    SEARCH_DEBOUNCE_MS: 40,
    SAVE_DEBOUNCE_MS: 150,
});

export const Layout = Object.freeze({
    POPUP_WIDTH: 416,
    POPUP_HEIGHT: 508,
    IMAGE_PREVIEW_MAX_W: 332,
    IMAGE_PREVIEW_MAX_H: 156,
    GRID_COLUMNS: 8,
    GRID_BATCH_ROWS: 6,
    MAX_RECENT_ITEMS: 24,
});
