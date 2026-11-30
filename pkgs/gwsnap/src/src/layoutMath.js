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

function approxEqual(a, b, tol = 0.03) {
    return Math.abs(a - b) <= tol;
}

function normRangesOverlap(a1, a2, b1, b2) {
    return Math.min(a2, b2) - Math.max(a1, b1) > 0.02;
}

function resolveLiveSplitX(splitNorm, spanY1, spanY2, siblings, halfFloor, halfCeil) {
    if (splitNorm <= 0.02 || splitNorm >= 0.98 || !siblings || siblings.length === 0)
        return null;

    let bestX = null;
    let bestScore = -1;

    for (const sib of siblings) {
        const sz = sib.zone;
        const sr = sib.rect;
        if (!sz || !sr || sz.isMaximize)
            continue;

        const overlaps = normRangesOverlap(sz.y, sz.y + sz.h, spanY1, spanY2);
        const score = overlaps ? 2 : 1;
        if (score < bestScore)
            continue;

        if (approxEqual(sz.x + sz.w, splitNorm)) {
            bestX = sr.x + sr.width + halfCeil;
            bestScore = score;
        } else if (approxEqual(sz.x, splitNorm)) {
            bestX = sr.x - halfFloor;
            bestScore = score;
        }
    }

    return bestX;
}

function resolveLiveSplitY(splitNorm, spanX1, spanX2, siblings, halfFloor, halfCeil) {
    if (splitNorm <= 0.02 || splitNorm >= 0.98 || !siblings || siblings.length === 0)
        return null;

    let bestY = null;
    let bestScore = -1;

    for (const sib of siblings) {
        const sz = sib.zone;
        const sr = sib.rect;
        if (!sz || !sr || sz.isMaximize)
            continue;

        const overlaps = normRangesOverlap(sz.x, sz.x + sz.w, spanX1, spanX2);
        const score = overlaps ? 2 : 1;
        if (score < bestScore)
            continue;

        if (approxEqual(sz.y + sz.h, splitNorm)) {
            bestY = sr.y + sr.height + halfCeil;
            bestScore = score;
        } else if (approxEqual(sz.y, splitNorm)) {
            bestY = sr.y - halfFloor;
            bestScore = score;
        }
    }

    return bestY;
}

/**
 * Converts a normalized [0..1] zone rect into monitor work-area pixel coordinates,
 * adapting split lines to match any already-resized snapped neighbors on that workspace
 * and applying inner split gaps evenly and outer screen edge gaps cleanly.
 *
 * @param {{x: number, y: number, w: number, h: number, isMaximize?: boolean}} zone
 * @param {{x: number, y: number, width: number, height: number}} workArea
 * @param {number} [gap=0]
 * @param {Array<{zone: object, rect: object}>} [siblingEntries=[]]
 * @returns {{x: number, y: number, width: number, height: number}}
 */
export function computeZoneRect(zone, workArea, gap = 0, siblingEntries = []) {
    if (zone.isMaximize) {
        return {
            x: workArea.x,
            y: workArea.y,
            width: workArea.width,
            height: workArea.height,
        };
    }

    const eps = 0.002;
    const zX1 = zone.x;
    const zY1 = zone.y;
    const zX2 = zone.x + zone.w;
    const zY2 = zone.y + zone.h;

    const touchesLeft = zX1 <= eps;
    const touchesTop = zY1 <= eps;
    const touchesRight = zX2 >= 1 - eps;
    const touchesBottom = zY2 >= 1 - eps;

    const halfFloor = Math.floor(gap / 2);
    const halfCeil = Math.ceil(gap / 2);

    const defX1 = workArea.x + Math.round(zX1 * workArea.width);
    const defY1 = workArea.y + Math.round(zY1 * workArea.height);
    const defX2 = workArea.x + Math.round(zX2 * workArea.width);
    const defY2 = workArea.y + Math.round(zY2 * workArea.height);

    let rawX1 = resolveLiveSplitX(zX1, zY1, zY2, siblingEntries, halfFloor, halfCeil) ?? defX1;
    let rawX2 = resolveLiveSplitX(zX2, zY1, zY2, siblingEntries, halfFloor, halfCeil) ?? defX2;
    let rawY1 = resolveLiveSplitY(zY1, zX1, zX2, siblingEntries, halfFloor, halfCeil) ?? defY1;
    let rawY2 = resolveLiveSplitY(zY2, zX1, zX2, siblingEntries, halfFloor, halfCeil) ?? defY2;

    if (rawX2 - rawX1 < Constraints.MIN_WINDOW_WIDTH + gap * 2) {
        rawX1 = defX1;
        rawX2 = defX2;
    }
    if (rawY2 - rawY1 < Constraints.MIN_WINDOW_HEIGHT + gap * 2) {
        rawY1 = defY1;
        rawY2 = defY2;
    }

    const x = Math.max(workArea.x, rawX1 + (touchesLeft ? gap : halfFloor));
    const y = Math.max(workArea.y, rawY1 + (touchesTop ? gap : halfFloor));
    const x2 = Math.min(workArea.x + workArea.width, rawX2 - (touchesRight ? gap : halfCeil));
    const y2 = Math.min(workArea.y + workArea.height, rawY2 - (touchesBottom ? gap : halfCeil));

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
export function findCompanionZone(zone, siblingZones, workArea, siblingEntries, gap) {
    if (!zone || zone.isMaximize)
        return null;

    let candidates;
    if (Array.isArray(siblingZones) && siblingZones.length > 1) {
        candidates = siblingZones.filter(z => z.id !== zone.id);
    } else if (Math.abs(zone.w - 0.5) < 0.05 && Math.abs(zone.h - 1) < 0.05) {
        candidates = [zone.x < 0.25 ? ZONES[ZoneId.RIGHT_HALF] : ZONES[ZoneId.LEFT_HALF]];
    } else if (Math.abs(zone.w - 0.5) < 0.05 && Math.abs(zone.h - 0.5) < 0.05) {
        // After snapping a quarter, check vertical partner first, then opposite half
        const onLeft = zone.x < 0.25;
        const onTop = zone.y < 0.25;
        const verticalPartnerId = onLeft
            ? (onTop ? ZoneId.BOTTOM_LEFT : ZoneId.TOP_LEFT)
            : (onTop ? ZoneId.BOTTOM_RIGHT : ZoneId.TOP_RIGHT);
        candidates = [
            ZONES[verticalPartnerId],
            ZONES[onLeft ? ZoneId.RIGHT_HALF : ZoneId.LEFT_HALF],
        ];
    } else {
        return null;
    }

    const occupiedRects = siblingEntries.map(s => s.rect);
    for (const cand of candidates) {
        const rect = computeZoneRect(cand, workArea, gap, siblingEntries);
        const occupied = occupiedRects.some(r => rectsOverlap(r, rect, 24));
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
