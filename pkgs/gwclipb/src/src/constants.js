/**
 * Shared constants and settings keys for GWClipb (GNOME 50).
 */

export const SettingsKey = Object.freeze({
    TOGGLE_CLIPBOARD_SHORTCUT: 'toggle-clipboard-shortcut',
    TOGGLE_EMOJI_SHORTCUT: 'toggle-emoji-shortcut',
    MAX_HISTORY: 'max-history',
    AUTO_PASTE: 'auto-paste',
    PASTE_DELAY_MS: 'paste-delay-ms',
    CAPTURE_IMAGES: 'capture-images',
    IGNORE_PASSWORDS: 'ignore-passwords',
    POPUP_AT_CURSOR: 'popup-at-cursor',
    RECENT_EMOJIS: 'recent-emojis',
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
    FADE_IN_MS: 120,
    FADE_OUT_MS: 90,
});

export const Layout = Object.freeze({
    POPUP_WIDTH: 388,
    POPUP_HEIGHT: 490,
    IMAGE_PREVIEW_MAX_W: 324,
    IMAGE_PREVIEW_MAX_H: 150,
    GRID_COLUMNS: 8,
    MAX_RECENT_EMOJIS: 24,
});
