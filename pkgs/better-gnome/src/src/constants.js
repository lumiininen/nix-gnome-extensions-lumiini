/**
 * Shared constants, GSettings keys, and gesture parameters for Better GNOME (GNOME 50).
 */

export const SettingsKey = Object.freeze({
    CURRENT_WORKSPACE_ONLY: 'current-workspace-only',
    RELEASE_TO_ACTIVATE: 'release-to-activate',
    THREE_FINGER_DOWN_ACTION: 'three-finger-down-action',
    SWIPE_SENSITIVITY: 'swipe-sensitivity',
    MAX_COLUMNS_PER_ROW: 'max-columns-per-row',
    THUMBNAIL_ROW_HEIGHT: 'thumbnail-row-height',
    OVERRIDE_ALT_TAB: 'override-alt-tab',
});

export const ThreeFingerDownAction = Object.freeze({
    OVERVIEW: 'overview',
    SHOW_DESKTOP: 'show-desktop',
    CLOSE_OVERVIEW_ONLY: 'close-overview-only',
});

export const GestureAxisLock = Object.freeze({
    UNDECIDED: 0,
    HORIZONTAL_SWITCHER: 1,
    VERTICAL_OVERVIEW: 2,
    VERTICAL_DOWN_DESKTOP: 3,
});

export const Timing = Object.freeze({
    POPUP_FADE_IN_MS: 160,
    POPUP_FADE_OUT_MS: 130,
    VIEWPORT_SCROLL_MS: 180,
    CARD_FOCUS_MS: 140,
    QUICK_FLICK_MAX_MS: 260,
    HOVER_SUPPRESS_MS: 220,
});

export const LayoutMetrics = Object.freeze({
    DIRECTION_LOCK_THRESHOLD_PX: 14,
    DOWN_ACTION_THRESHOLD_PX: 30,
    SCRUB_STEP_X_PX: 95,
    SCRUB_STEP_Y_PX: 95,
    CARD_MIN_WIDTH: 190,
    CARD_MAX_WIDTH: 520,
    CARD_HEADER_HEIGHT: 40,
    CARD_GAP: 20,
    CONTAINER_PADDING: 28,
    MAX_VIEWPORT_WIDTH_RATIO: 0.88,
    MAX_VIEWPORT_HEIGHT_RATIO: 0.78,
});
