import Meta from 'gi://Meta';

import {Constraints, ZoneId, ZONES} from './constants.js';

export function isWindowMaximized(win) {
    if (!win)
        return false;
    if (typeof win.is_maximized === 'function')
        return win.is_maximized();
    if (typeof win.get_maximized === 'function')
        return win.get_maximized() !== 0;
    return false;
}

export function setWindowMaximized(win, maximize) {
    if (!win)
        return;
    if (maximize) {
        if (win.maximize.length === 0)
            win.maximize();
        else
            win.maximize(Meta.MaximizeFlags?.BOTH ?? 3);
    } else if (isWindowMaximized(win)) {
        if (win.unmaximize.length === 0)
            win.unmaximize();
        else
            win.unmaximize(Meta.MaximizeFlags?.BOTH ?? 3);
    }
}

export function isSnappableWindow(win) {
    if (!win || win.is_skip_taskbar())
        return false;
    const type = win.get_window_type();
    if (type !== Meta.WindowType.NORMAL && type !== Meta.WindowType.DIALOG)
        return false;
    if (win.is_fullscreen?.())
        return false;
    return true;
}

/**
 * Converts a normalized [0..1] zone rect into monitor work-area pixel coordinates,
 * applying inner split gaps evenly and outer screen edge gaps cleanly.
 *
 * @param {{x: number, y: number, w: number, h: number, isMaximize?: boolean}} zone
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @param {number} gap
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function computeZoneRect(zone, workArea, gap = 0) {
    if (zone.isMaximize) {
        return {
            x: workArea.x,
            y: workArea.y,
            width: workArea.width,
            height: workArea.height,
        };
    }

    const eps = 0.002;
    const touchesLeft = zone.x <= eps;
    const touchesTop = zone.y <= eps;
    const touchesRight = zone.x + zone.w >= 1 - eps;
    const touchesBottom = zone.y + zone.h >= 1 - eps;

    const rawX1 = workArea.x + Math.round(zone.x * workArea.width);
    const rawY1 = workArea.y + Math.round(zone.y * workArea.height);
    const rawX2 = workArea.x + Math.round((zone.x + zone.w) * workArea.width);
    const rawY2 = workArea.y + Math.round((zone.y + zone.h) * workArea.height);

    const halfFloor = Math.floor(gap / 2);
    const halfCeil = Math.ceil(gap / 2);

    const x = rawX1 + (touchesLeft ? gap : halfFloor);
    const y = rawY1 + (touchesTop ? gap : halfFloor);
    const x2 = rawX2 - (touchesRight ? gap : halfCeil);
    const y2 = rawY2 - (touchesBottom ? gap : halfCeil);

    return {
        x,
        y,
        width: Math.max(Constraints.MIN_WINDOW_WIDTH, x2 - x),
        height: Math.max(Constraints.MIN_WINDOW_HEIGHT, y2 - y),
    };
}

/**
 * Hit-tests the pointer against monitor edges and corners during a window drag.
 *
 * @returns {{kind: 'zone', zone: object} | {kind: 'snap-bar'} | null}
 */
export function detectEdgeTarget(px, py, workArea, threshold, showSnapBar) {
    const relX = px - workArea.x;
    const relY = py - workArea.y;
    const w = workArea.width;
    const h = workArea.height;

    const nearLeft = relX <= threshold;
    const nearRight = relX >= w - threshold;
    const nearTop = relY <= threshold;
    const nearBottom = relY >= h - threshold;

    if (!nearLeft && !nearRight && !nearTop && !nearBottom)
        return null;

    const cornerSpanX = Math.max(96, Math.round(w * 0.14));
    const cornerSpanY = Math.max(96, Math.round(h * 0.16));

    // Corners -> Quarters
    if ((nearLeft && relY <= cornerSpanY) || (nearTop && relX <= cornerSpanX))
        return {kind: 'zone', zone: ZONES[ZoneId.TOP_LEFT]};

    if ((nearRight && relY <= cornerSpanY) || (nearTop && relX >= w - cornerSpanX))
        return {kind: 'zone', zone: ZONES[ZoneId.TOP_RIGHT]};

    if ((nearLeft && relY >= h - cornerSpanY) || (nearBottom && relX <= cornerSpanX))
        return {kind: 'zone', zone: ZONES[ZoneId.BOTTOM_LEFT]};

    if ((nearRight && relY >= h - cornerSpanY) || (nearBottom && relX >= w - cornerSpanX))
        return {kind: 'zone', zone: ZONES[ZoneId.BOTTOM_RIGHT]};

    // Side edges -> Halves
    if (nearLeft)
        return {kind: 'zone', zone: ZONES[ZoneId.LEFT_HALF]};
    if (nearRight)
        return {kind: 'zone', zone: ZONES[ZoneId.RIGHT_HALF]};

    // Top edge center -> optional Snap Bar or Maximize
    if (nearTop) {
        if (showSnapBar)
            return {kind: 'snap-bar'};
        return {kind: 'zone', zone: ZONES[ZoneId.MAXIMIZE]};
    }

    return null;
}

/**
 * Computes the next Super+Arrow snap transition following Windows 11 semantics.
 * Returns either a zone object, 'restore', 'minimize', 'monitor-left', or 'monitor-right'.
 */
export function getNextKeyboardAction(currentZoneId, isMaximized, direction) {
    const id = isMaximized ? ZoneId.MAXIMIZE : currentZoneId;

    switch (direction) {
    case 'left':
        switch (id) {
        case ZoneId.RIGHT_HALF:
            return {type: 'restore'};
        case ZoneId.TOP_RIGHT:
            return {type: 'zone', zone: ZONES[ZoneId.TOP_LEFT]};
        case ZoneId.BOTTOM_RIGHT:
            return {type: 'zone', zone: ZONES[ZoneId.BOTTOM_LEFT]};
        case ZoneId.LEFT_HALF:
        case ZoneId.TOP_LEFT:
        case ZoneId.BOTTOM_LEFT:
            return {type: 'monitor-left', zone: ZONES[ZoneId.RIGHT_HALF]};
        default:
            return {type: 'zone', zone: ZONES[ZoneId.LEFT_HALF]};
        }

    case 'right':
        switch (id) {
        case ZoneId.LEFT_HALF:
            return {type: 'restore'};
        case ZoneId.TOP_LEFT:
            return {type: 'zone', zone: ZONES[ZoneId.TOP_RIGHT]};
        case ZoneId.BOTTOM_LEFT:
            return {type: 'zone', zone: ZONES[ZoneId.BOTTOM_RIGHT]};
        case ZoneId.RIGHT_HALF:
        case ZoneId.TOP_RIGHT:
        case ZoneId.BOTTOM_RIGHT:
            return {type: 'monitor-right', zone: ZONES[ZoneId.LEFT_HALF]};
        default:
            return {type: 'zone', zone: ZONES[ZoneId.RIGHT_HALF]};
        }

    case 'up':
        switch (id) {
        case ZoneId.BOTTOM_HALF:
            return {type: 'restore'};
        case ZoneId.BOTTOM_LEFT:
            return {type: 'zone', zone: ZONES[ZoneId.LEFT_HALF]};
        case ZoneId.BOTTOM_RIGHT:
            return {type: 'zone', zone: ZONES[ZoneId.RIGHT_HALF]};
        case ZoneId.LEFT_HALF:
            return {type: 'zone', zone: ZONES[ZoneId.TOP_LEFT]};
        case ZoneId.RIGHT_HALF:
            return {type: 'zone', zone: ZONES[ZoneId.TOP_RIGHT]};
        case ZoneId.MAXIMIZE:
            return {type: 'none'};
        default:
            return {type: 'zone', zone: ZONES[ZoneId.MAXIMIZE]};
        }

    case 'down':
        switch (id) {
        case ZoneId.MAXIMIZE:
        case ZoneId.TOP_HALF:
            return {type: 'restore'};
        case ZoneId.TOP_LEFT:
            return {type: 'zone', zone: ZONES[ZoneId.LEFT_HALF]};
        case ZoneId.TOP_RIGHT:
            return {type: 'zone', zone: ZONES[ZoneId.RIGHT_HALF]};
        case ZoneId.LEFT_HALF:
            return {type: 'zone', zone: ZONES[ZoneId.BOTTOM_LEFT]};
        case ZoneId.RIGHT_HALF:
            return {type: 'zone', zone: ZONES[ZoneId.BOTTOM_RIGHT]};
        case ZoneId.BOTTOM_LEFT:
        case ZoneId.BOTTOM_RIGHT:
        case ZoneId.BOTTOM_HALF:
            return {type: 'restore'};
        default:
            return {type: 'minimize'};
        }

    default:
        return {type: 'none'};
    }
}

export function rectsOverlap(a, b, margin = 4) {
    return (
        a.x < b.x + b.width - margin &&
        a.x + a.width > b.x + margin &&
        a.y < b.y + b.height - margin &&
        a.y + a.height > b.y + margin
    );
}

/**
 * Finds the best empty companion zone (for Snap Assist) next to a just-snapped zone.
 */
export function findCompanionZone(zone, siblingZones, workArea, occupiedWindowRects, gap) {
    if (!zone || zone.isMaximize)
        return null;

    let candidates;
    if (Array.isArray(siblingZones) && siblingZones.length > 1) {
        candidates = siblingZones.filter(z => z.id !== zone.id);
    } else if (Math.abs(zone.w - 0.5) < 0.05 && Math.abs(zone.h - 1) < 0.05) {
        candidates = [zone.x < 0.25 ? ZONES[ZoneId.RIGHT_HALF] : ZONES[ZoneId.LEFT_HALF]];
    } else if (Math.abs(zone.w - 0.5) < 0.05 && Math.abs(zone.h - 0.5) < 0.05) {
        // After snapping a quarter, check vertical partner first, then opposite half
        const sameColX = zone.x < 0.25 ? 0 : 0.5;
        const otherRowY = zone.y < 0.25 ? 0.5 : 0;
        candidates = [
            {id: 'quarter-partner', x: sameColX, y: otherRowY, w: 0.5, h: 0.5},
            sameColX === 0 ? ZONES[ZoneId.RIGHT_HALF] : ZONES[ZoneId.LEFT_HALF],
        ];
    } else {
        return null;
    }

    for (const cand of candidates) {
        const rect = computeZoneRect(cand, workArea, gap);
        const occupied = occupiedWindowRects.some(r => rectsOverlap(r, rect, 24));
        if (!occupied)
            return {zone: cand, rect};
    }

    return null;
}

/**
 * Finds adjacent monitor index in a given horizontal direction (-1 left, +1 right).
 */
export function findAdjacentMonitor(monitors, currentIndex, dir) {
    const current = monitors[currentIndex];
    if (!current || monitors.length <= 1)
        return -1;

    let bestIdx = -1;
    let bestDist = Infinity;

    for (let i = 0; i < monitors.length; i++) {
        if (i === currentIndex)
            continue;
        const m = monitors[i];
        const horizontalDelta = dir < 0 ? current.x - (m.x + m.width) : m.x - (current.x + current.width);
        // Must actually lie to the left/right (overlapping monitors use center comparison)
        const curCenter = current.x + current.width / 2;
        const mCenter = m.x + m.width / 2;
        if ((dir < 0 && mCenter >= curCenter) || (dir > 0 && mCenter <= curCenter))
            continue;

        const verticalOverlap =
            Math.min(current.y + current.height, m.y + m.height) -
            Math.max(current.y, m.y);
        const score = Math.abs(horizontalDelta) + (verticalOverlap <= 0 ? 10000 : 0);
        if (score < bestDist) {
            bestDist = score;
            bestIdx = i;
        }
    }

    return bestIdx;
}
