/**
 * Shared constants, GSettings keys, and gesture parameters for Better GNOME (GNOME 50).
 */

export const SettingsKey = Object.freeze({
    CURRENT_WORKSPACE_ONLY: 'current-workspace-only',
    RELEASE_TO_ACTIVATE: 'release-to-activate',
    THREE_FINGER_UP_ACTION: 'three-finger-up-action',
    THREE_FINGER_DOWN_ACTION: 'three-finger-down-action',
    SWIPE_SENSITIVITY: 'swipe-sensitivity',
    MAX_COLUMNS_PER_ROW: 'max-columns-per-row',
    THUMBNAIL_ROW_HEIGHT: 'thumbnail-row-height',
    OVERRIDE_ALT_TAB: 'override-alt-tab',
});

export const ThreeFingerVerticalAction = Object.freeze({
    OVERVIEW: 'overview',
    SHOW_DESKTOP: 'show-desktop',
    CLOSE_OVERVIEW_ONLY: 'close-overview-only',
    APP_SWITCHER: 'app-switcher',
    DISABLED: 'disabled',
});

export const GestureAxisLock = Object.freeze({
    UNDECIDED: 0,
    HORIZONTAL_SWITCHER: 1,
    VERTICAL_OVERVIEW: 2,
    VERTICAL_CUSTOM: 3,
});

export const Timing = Object.freeze({
    POPUP_FADE_IN_MS: 120,
    POPUP_FADE_OUT_MS: 100,
    VIEWPORT_SCROLL_MS: 140,
    CARD_FOCUS_MS: 100,
    HOVER_SUPPRESS_MS: 220,
});

export const LayoutMetrics = Object.freeze({
    DIRECTION_LOCK_THRESHOLD_PX: 10,
    VERTICAL_ACTION_THRESHOLD_PX: 26,
    SCRUB_CURSOR_SPEED: 5.2,
    CARD_MIN_WIDTH: 170,
    CARD_MAX_WIDTH: 400,
    CARD_HEADER_HEIGHT: 30,
    CARD_GAP: 14,
    CONTAINER_PADDING: 20,
    MAX_VIEWPORT_WIDTH_RATIO: 0.88,
    MAX_VIEWPORT_HEIGHT_RATIO: 0.78,
});
