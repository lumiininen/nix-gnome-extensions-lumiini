/**
 * Shared constants, GSettings keys, and layout zone templates for GWSnap (GNOME 50).
 */

export const SettingsKey = Object.freeze({
    WINDOW_GAP: 'window-gap',
    EDGE_THRESHOLD: 'edge-threshold',
    SHOW_SNAP_BAR: 'show-snap-bar',
    SNAP_ASSIST: 'snap-assist',
    LINKED_RESIZING: 'linked-resizing',
    SQUARE_TILED_WINDOWS: 'square-tiled-windows',
    KEYBOARD_TILING: 'keyboard-tiling',
    SNAP_LEFT_SHORTCUT: 'snap-left-shortcut',
    SNAP_RIGHT_SHORTCUT: 'snap-right-shortcut',
    SNAP_UP_SHORTCUT: 'snap-up-shortcut',
    SNAP_DOWN_SHORTCUT: 'snap-down-shortcut',
});

export const ZoneId = Object.freeze({
    LEFT_HALF: 'left-half',
    RIGHT_HALF: 'right-half',
    TOP_LEFT: 'top-left',
    BOTTOM_LEFT: 'bottom-left',
    TOP_RIGHT: 'top-right',
    BOTTOM_RIGHT: 'bottom-right',
    TOP_HALF: 'top-half',
    BOTTOM_HALF: 'bottom-half',
    MAXIMIZE: 'maximize',
});

/** Normalized [0..1] zone definitions inside monitor workArea */
export const ZONES = Object.freeze({
    [ZoneId.LEFT_HALF]: {id: ZoneId.LEFT_HALF, x: 0, y: 0, w: 0.5, h: 1},
    [ZoneId.RIGHT_HALF]: {id: ZoneId.RIGHT_HALF, x: 0.5, y: 0, w: 0.5, h: 1},
    [ZoneId.TOP_LEFT]: {id: ZoneId.TOP_LEFT, x: 0, y: 0, w: 0.5, h: 0.5},
    [ZoneId.BOTTOM_LEFT]: {id: ZoneId.BOTTOM_LEFT, x: 0, y: 0.5, w: 0.5, h: 0.5},
    [ZoneId.TOP_RIGHT]: {id: ZoneId.TOP_RIGHT, x: 0.5, y: 0, w: 0.5, h: 0.5},
    [ZoneId.BOTTOM_RIGHT]: {id: ZoneId.BOTTOM_RIGHT, x: 0.5, y: 0.5, w: 0.5, h: 0.5},
    [ZoneId.TOP_HALF]: {id: ZoneId.TOP_HALF, x: 0, y: 0, w: 1, h: 0.5},
    [ZoneId.BOTTOM_HALF]: {id: ZoneId.BOTTOM_HALF, x: 0, y: 0.5, w: 1, h: 0.5},
    [ZoneId.MAXIMIZE]: {id: ZoneId.MAXIMIZE, x: 0, y: 0, w: 1, h: 1, isMaximize: true},
});

/**
 * Templates shown in the optional Windows 11-style top drop-down Snap Bar.
 * Each template lists normalized rectangles [0..1] that snap individually and
 * know their companion zones for Snap Assist.
 */
export const SNAP_BAR_LAYOUTS = Object.freeze([
    {
        id: 'halves',
        zones: [
            {id: 'halves-l', x: 0, y: 0, w: 0.5, h: 1},
            {id: 'halves-r', x: 0.5, y: 0, w: 0.5, h: 1},
        ],
    },
    {
        id: 'left-half-right-quarters',
        zones: [
            {id: 'lhrq-l', x: 0, y: 0, w: 0.5, h: 1},
            {id: 'lhrq-tr', x: 0.5, y: 0, w: 0.5, h: 0.5},
            {id: 'lhrq-br', x: 0.5, y: 0.5, w: 0.5, h: 0.5},
        ],
    },
    {
        id: 'left-quarters-right-half',
        zones: [
            {id: 'lqrh-tl', x: 0, y: 0, w: 0.5, h: 0.5},
            {id: 'lqrh-bl', x: 0, y: 0.5, w: 0.5, h: 0.5},
            {id: 'lqrh-r', x: 0.5, y: 0, w: 0.5, h: 1},
        ],
    },
    {
        id: 'quarters',
        zones: [
            {id: 'q-tl', x: 0, y: 0, w: 0.5, h: 0.5},
            {id: 'q-tr', x: 0.5, y: 0, w: 0.5, h: 0.5},
            {id: 'q-bl', x: 0, y: 0.5, w: 0.5, h: 0.5},
            {id: 'q-br', x: 0.5, y: 0.5, w: 0.5, h: 0.5},
        ],
    },
    {
        id: 'thirds',
        zones: [
            {id: 'th-1', x: 0, y: 0, w: 1 / 3, h: 1},
            {id: 'th-2', x: 1 / 3, y: 0, w: 1 / 3, h: 1},
            {id: 'th-3', x: 2 / 3, y: 0, w: 1 / 3, h: 1},
        ],
    },
    {
        id: 'wide-focus',
        zones: [
            {id: 'wf-l', x: 0, y: 0, w: 0.65, h: 1},
            {id: 'wf-r', x: 0.65, y: 0, w: 0.35, h: 1},
        ],
    },
]);

export const Timing = Object.freeze({
    DRAG_POLL_MS: 16,
    RESIZE_POLL_MS: 20,
    PREVIEW_ANIM_MS: 75,
    BAR_ANIM_MS: 100,
    SNAP_ASSIST_DELAY_MS: 170,
    SNAP_ASSIST_FADE_MS: 110,
});

export const Constraints = Object.freeze({
    MIN_WINDOW_WIDTH: 220,
    MIN_WINDOW_HEIGHT: 160,
    UNSNAP_DRAG_DISTANCE_PX: 44,
});
