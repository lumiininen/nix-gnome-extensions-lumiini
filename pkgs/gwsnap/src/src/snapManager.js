import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Constraints, SettingsKey} from './constants.js';
import {
    computeZoneRect,
    isSnappableWindow,
    isWindowMaximized,
    setWindowMaximized,
} from './layoutMath.js';

function cloneRect(r) {
    return {x: r.x, y: r.y, width: r.width, height: r.height};
}

function safeMoveResizeFrame(win, rect) {
    if (!win || !win.get_compositor_private() || win.is_fullscreen?.())
        return;
    if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y) ||
        !Number.isFinite(rect.width) || !Number.isFinite(rect.height) ||
        rect.width < 1 || rect.height < 1)
        return;
    try {
        win.move_resize_frame(
            true,
            Math.round(rect.x),
            Math.round(rect.y),
            Math.round(rect.width),
            Math.round(rect.height)
        );
    } catch {
        // Ignore transient Mutter geometry errors if window is closing
    }
}

function spansOverlap(aStart, aEnd, bStart, bEnd, minOverlap = 12) {
    return Math.min(aEnd, bEnd) - Math.max(aStart, bStart) >= minOverlap;
}

function getResizeEdgesForGrabOp(grabOp) {
    return {
        east: grabOp === Meta.GrabOp.RESIZING_E ||
              grabOp === Meta.GrabOp.RESIZING_NE ||
              grabOp === Meta.GrabOp.RESIZING_SE,
        west: grabOp === Meta.GrabOp.RESIZING_W ||
              grabOp === Meta.GrabOp.RESIZING_NW ||
              grabOp === Meta.GrabOp.RESIZING_SW,
        south: grabOp === Meta.GrabOp.RESIZING_S ||
               grabOp === Meta.GrabOp.RESIZING_SE ||
               grabOp === Meta.GrabOp.RESIZING_SW,
        north: grabOp === Meta.GrabOp.RESIZING_N ||
               grabOp === Meta.GrabOp.RESIZING_NE ||
               grabOp === Meta.GrabOp.RESIZING_NW,
    };
}

/**
 * Manages snapped window state, pre-snap restore sizes, and Windows 11-style
 * coupled resizing along shared split borders across halves and quarters.
 */
export class SnapManager {
    constructor(settings) {
        this._settings = settings;
        /** @type {Map<Meta.Window, {zone: object, zoneId: string, monitorIndex: number, workspace: Meta.Workspace, restoreRect: object, rect: object, unmanagedId: number, disabledEffects: Array<object>}>} */
        this._snapped = new Map();
        this._settleTimeoutIds = new Set();
        this._resizeSession = null;

        this._squareSettingId = this._settings.connect(
            `changed::${SettingsKey.SQUARE_TILED_WINDOWS}`,
            () => this._syncAllSnappedCorners()
        );
    }

    getSnapState(win) {
        return this._snapped.get(win) || null;
    }

    hasResizeSession() {
        return this._resizeSession !== null;
    }

    getGap() {
        return this._settings.get_int(SettingsKey.WINDOW_GAP);
    }

    getWorkArea(monitorIndex) {
        return Main.layoutManager.getWorkAreaForMonitor(monitorIndex) ||
               Main.layoutManager.monitors[monitorIndex] ||
               Main.layoutManager.primaryMonitor;
    }

    getMonitorIndexAtPointer(px, py) {
        const monitors = Main.layoutManager.monitors;
        for (let i = 0; i < monitors.length; i++) {
            const m = monitors[i];
            if (px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height)
                return i;
        }
        return Main.layoutManager.currentMonitor?.index ?? Main.layoutManager.primaryIndex;
    }

    _ensureTracked(win, zone, monitorIndex, restoreRect, rect) {
        let entry = this._snapped.get(win);
        if (!entry) {
            let newEntry = null;
            const unmanagedId = win.connect('unmanaged', () => {
                if (newEntry)
                    newEntry.unmanagedId = 0;
                this._removeEntry(win);
            });
            newEntry = {
                zone,
                zoneId: zone.id,
                monitorIndex,
                workspace: win.get_workspace(),
                restoreRect,
                rect,
                unmanagedId,
                disabledEffects: [],
            };
            entry = newEntry;
            this._snapped.set(win, entry);
        } else {
            entry.zone = zone;
            entry.zoneId = zone.id;
            entry.monitorIndex = monitorIndex;
            entry.workspace = win.get_workspace();
            entry.rect = rect;
            if (!entry.restoreRect && restoreRect)
                entry.restoreRect = restoreRect;
        }
        this._applyCornerPreference(win, entry);
        return entry;
    }

    _removeEntry(win) {
        const entry = this._snapped.get(win);
        if (!entry)
            return;
        this._restoreWindowCorners(entry);
        if (entry.unmanagedId) {
            try {
                win.disconnect(entry.unmanagedId);
            } catch {
                // Window may already be finalized
            }
        }
        this._snapped.delete(win);
    }

    _applyCornerPreference(win, entry) {
        const shouldSquare = this._settings?.get_boolean(SettingsKey.SQUARE_TILED_WINDOWS);
        if (!shouldSquare) {
            this._restoreWindowCorners(entry);
            return;
        }

        const actor = win.get_compositor_private();
        if (!actor || typeof actor.get_effects !== 'function')
            return;

        for (const effect of actor.get_effects()) {
            if (!effect || !effect.enabled)
                continue;
            const label = `${effect.name || ''} ${effect.constructor?.name || ''}`.toLowerCase();
            if (label.includes('round')) {
                effect.enabled = false;
                entry.disabledEffects.push(effect);
            }
        }
    }

    _restoreWindowCorners(entry) {
        if (!entry?.disabledEffects || entry.disabledEffects.length === 0)
            return;
        for (const effect of entry.disabledEffects) {
            try {
                effect.enabled = true;
            } catch {
                // Effect may have been destroyed with actor
            }
        }
        entry.disabledEffects = [];
    }

    _syncAllSnappedCorners() {
        for (const [win, entry] of this._snapped.entries())
            this._applyCornerPreference(win, entry);
    }

    /**
     * Returns live {zone, rect} pairs for other snapped windows on `monitorIndex` & `workspace`.
     */
    getSnappedSiblings(monitorIndex, workspace, excludeWindow = null) {
        const siblings = [];
        for (const [win, entry] of this._snapped.entries()) {
            if (win === excludeWindow)
                continue;
            if (!win.get_compositor_private() || win.minimized || isWindowMaximized(win))
                continue;
            if (entry.monitorIndex === monitorIndex && entry.workspace === workspace && entry.zone)
                siblings.push({zone: entry.zone, rect: cloneRect(win.get_frame_rect())});
        }
        return siblings;
    }

    computeZoneRectForWindow(win, zone, monitorIndex) {
        const workArea = this.getWorkArea(monitorIndex);
        const workspace = win?.get_workspace?.() ?? global.workspace_manager.get_active_workspace();
        const siblings = this.getSnappedSiblings(monitorIndex, workspace, win);
        return computeZoneRect(zone, workArea, this.getGap(), siblings);
    }

    reapplyCurrentSnap(win) {
        const entry = this._snapped.get(win);
        if (!entry || !win.get_compositor_private())
            return false;
        if (entry.zone?.isMaximize)
            setWindowMaximized(win, true);
        else
            safeMoveResizeFrame(win, entry.rect);
        return true;
    }

    /**
     * Snaps `win` into the given zone on `monitorIndex`, preserving its pre-snap bounds
     * and adapting cleanly to any resized split lines on the active monitor/workspace.
     *
     * @returns {{rect: object, monitorIndex: number} | null}
     */
    snapWindow(win, zone, monitorIndex) {
        if (!isSnappableWindow(win) || !zone)
            return null;

        const existing = this._snapped.get(win);
        const wasMaximized = isWindowMaximized(win);
        const restoreRect = existing?.restoreRect ||
            (!wasMaximized ? cloneRect(win.get_frame_rect()) : null);

        if (zone.isMaximize) {
            this._ensureTracked(win, zone, monitorIndex, restoreRect, this.getWorkArea(monitorIndex));
            if (win.get_monitor() !== monitorIndex && typeof win.move_to_monitor === 'function')
                win.move_to_monitor(monitorIndex);
            setWindowMaximized(win, true);
            return {rect: this.getWorkArea(monitorIndex), monitorIndex, zone};
        }

        const rect = this.computeZoneRectForWindow(win, zone, monitorIndex);

        if (wasMaximized)
            setWindowMaximized(win, false);

        if (win.minimized)
            win.unminimize();

        safeMoveResizeFrame(win, rect);
        this._ensureTracked(win, zone, monitorIndex, restoreRect, cloneRect(rect));

        // Follow-up frame ensure for Wayland clients unmaximizing asynchronously
        if (wasMaximized) {
            const id = GLib.timeout_add_once(GLib.PRIORITY_DEFAULT, 45, () => {
                this._settleTimeoutIds.delete(id);
                if (this._snapped.has(win) && win.get_compositor_private())
                    safeMoveResizeFrame(win, rect);
            });
            this._settleTimeoutIds.add(id);
        }

        return {rect, monitorIndex, zone};
    }

    /**
     * Restores a snapped or maximized window back to its pre-snap dimensions.
     * When `pointerX !== null`, re-anchors the window horizontally under the cursor.
     */
    restoreWindow(win, pointerX = null, pointerY = null) {
        if (!win)
            return false;

        const entry = this._snapped.get(win);
        const wasMaximized = isWindowMaximized(win);
        if (!entry && !wasMaximized)
            return false;

        const curRect = win.get_frame_rect();
        const fallbackW = Math.max(720, Math.round(curRect.width * 0.72));
        const fallbackH = Math.max(480, Math.round(curRect.height * 0.75));
        const restoreRect = entry?.restoreRect || {
            x: curRect.x + Math.round((curRect.width - fallbackW) / 2),
            y: curRect.y + Math.round((curRect.height - fallbackH) / 2),
            width: fallbackW,
            height: fallbackH,
        };

        this._removeEntry(win);

        if (wasMaximized)
            setWindowMaximized(win, false);

        let targetX = restoreRect.x;
        let targetY = restoreRect.y;
        if (pointerX !== null && pointerY !== null) {
            const monIndex = this.getMonitorIndexAtPointer(pointerX, pointerY);
            const workArea = this.getWorkArea(monIndex);
            const ratioX = curRect.width > 0
                ? Math.max(0.15, Math.min(0.85, (pointerX - curRect.x) / curRect.width))
                : 0.5;
            targetX = Math.round(pointerX - restoreRect.width * ratioX);
            targetY = Math.max(workArea.y, Math.round(pointerY - 18));
        }

        safeMoveResizeFrame(win, {
            x: targetX,
            y: targetY,
            width: restoreRect.width,
            height: restoreRect.height,
        });
        return true;
    }

    /**
     * Collects connected snapped neighbors along a dragged split border so halves,
     * 1-half+2-quarter groups, and 4-quarter grids resize smoothly together.
     */
    beginResizeSession(win, grabOp) {
        this._resizeSession = null;
        if (!this._settings.get_boolean(SettingsKey.LINKED_RESIZING))
            return false;

        const entry = this._snapped.get(win);
        if (!entry || isWindowMaximized(win))
            return false;

        const edges = getResizeEdgesForGrabOp(grabOp);
        if (!edges.east && !edges.west && !edges.north && !edges.south)
            return false;

        const startRect = cloneRect(win.get_frame_rect());
        const gap = this.getGap();
        const tol = gap + 14;
        const workspace = win.get_workspace();
        const candidates = [];

        for (const [otherWin, otherEntry] of this._snapped.entries()) {
            if (otherWin === win)
                continue;
            if (!otherWin.get_compositor_private() || otherWin.minimized || isWindowMaximized(otherWin))
                continue;
            if (otherEntry.monitorIndex !== entry.monitorIndex || otherEntry.workspace !== workspace)
                continue;
            candidates.push({
                win: otherWin,
                entry: otherEntry,
                startRect: cloneRect(otherWin.get_frame_rect()),
            });
        }

        if (candidates.length === 0)
            return false;

        const couplings = [];

        const collectVerticalSplitGroup = (movingSide) => {
            const splitX = movingSide === 'east'
                ? startRect.x + startRect.width + Math.floor(gap / 2)
                : startRect.x - Math.ceil(gap / 2);

            // Track connected component on this splitX border via vertical overlap
            const seed = {win, startRect, side: movingSide === 'east' ? 'leftOfSplit' : 'rightOfSplit'};
            const leftOfSplit = [];
            const rightOfSplit = [];
            const visited = new Set([win]);
            const queue = [seed];

            while (queue.length > 0) {
                const node = queue.shift();
                const ny1 = node.startRect.y;
                const ny2 = node.startRect.y + node.startRect.height;

                for (const cand of candidates) {
                    if (visited.has(cand.win))
                        continue;
                    const cy1 = cand.startRect.y;
                    const cy2 = cand.startRect.y + cand.startRect.height;
                    if (!spansOverlap(ny1, ny2, cy1, cy2))
                        continue;

                    const candRightMid = cand.startRect.x + cand.startRect.width + Math.floor(gap / 2);
                    const candLeftMid = cand.startRect.x - Math.ceil(gap / 2);

                    if (node.side === 'leftOfSplit' && Math.abs(candLeftMid - splitX) <= tol) {
                        visited.add(cand.win);
                        rightOfSplit.push(cand);
                        queue.push({win: cand.win, startRect: cand.startRect, side: 'rightOfSplit'});
                    } else if (node.side === 'rightOfSplit' && Math.abs(candRightMid - splitX) <= tol) {
                        visited.add(cand.win);
                        leftOfSplit.push(cand);
                        queue.push({win: cand.win, startRect: cand.startRect, side: 'leftOfSplit'});
                    }
                }
            }

            if (leftOfSplit.length > 0 || rightOfSplit.length > 0) {
                couplings.push({
                    axis: 'x',
                    movingSide,
                    leftOfSplit,
                    rightOfSplit,
                });
            }
        };

        const collectHorizontalSplitGroup = (movingSide) => {
            const splitY = movingSide === 'south'
                ? startRect.y + startRect.height + Math.floor(gap / 2)
                : startRect.y - Math.ceil(gap / 2);

            const seed = {win, startRect, side: movingSide === 'south' ? 'topOfSplit' : 'bottomOfSplit'};
            const topOfSplit = [];
            const bottomOfSplit = [];
            const visited = new Set([win]);
            const queue = [seed];

            while (queue.length > 0) {
                const node = queue.shift();
                const nx1 = node.startRect.x;
                const nx2 = node.startRect.x + node.startRect.width;

                for (const cand of candidates) {
                    if (visited.has(cand.win))
                        continue;
                    const cx1 = cand.startRect.x;
                    const cx2 = cand.startRect.x + cand.startRect.width;
                    if (!spansOverlap(nx1, nx2, cx1, cx2))
                        continue;

                    const candBottomMid = cand.startRect.y + cand.startRect.height + Math.floor(gap / 2);
                    const candTopMid = cand.startRect.y - Math.ceil(gap / 2);

                    if (node.side === 'topOfSplit' && Math.abs(candTopMid - splitY) <= tol) {
                        visited.add(cand.win);
                        bottomOfSplit.push(cand);
                        queue.push({win: cand.win, startRect: cand.startRect, side: 'bottomOfSplit'});
                    } else if (node.side === 'bottomOfSplit' && Math.abs(candBottomMid - splitY) <= tol) {
                        visited.add(cand.win);
                        topOfSplit.push(cand);
                        queue.push({win: cand.win, startRect: cand.startRect, side: 'topOfSplit'});
                    }
                }
            }

            if (topOfSplit.length > 0 || bottomOfSplit.length > 0) {
                couplings.push({
                    axis: 'y',
                    movingSide,
                    topOfSplit,
                    bottomOfSplit,
                });
            }
        };

        if (edges.east)
            collectVerticalSplitGroup('east');
        if (edges.west)
            collectVerticalSplitGroup('west');
        if (edges.south)
            collectHorizontalSplitGroup('south');
        if (edges.north)
            collectHorizontalSplitGroup('north');

        if (couplings.length === 0)
            return false;

        this._resizeSession = {win, entry, startRect, gap, couplings};
        return true;
    }

    updateResizeSession() {
        const session = this._resizeSession;
        if (!session)
            return;

        const {win, gap, couplings} = session;
        if (!win.get_compositor_private()) {
            this._resizeSession = null;
            return;
        }

        const curRect = win.get_frame_rect();
        session.entry.rect = cloneRect(curRect);

        // Compute desired target bounds per coupled neighbor
        const targetUpdates = new Map();
        const ensureTarget = cand => {
            if (!targetUpdates.has(cand.win))
                targetUpdates.set(cand.win, {cand, rect: cloneRect(cand.startRect)});
            return targetUpdates.get(cand.win).rect;
        };

        for (const coupling of couplings) {
            if (coupling.axis === 'x') {
                const newEdge = coupling.movingSide === 'east'
                    ? curRect.x + curRect.width
                    : curRect.x;

                for (const c of coupling.leftOfSplit) {
                    const r = ensureTarget(c);
                    const rightTarget = newEdge - (coupling.movingSide === 'west' ? gap : 0);
                    const newW = rightTarget - r.x;
                    if (newW >= Constraints.MIN_WINDOW_WIDTH)
                        r.width = newW;
                }
                for (const c of coupling.rightOfSplit) {
                    const r = ensureTarget(c);
                    const rightEdge = c.startRect.x + c.startRect.width;
                    const leftTarget = newEdge + (coupling.movingSide === 'east' ? gap : 0);
                    const newW = rightEdge - leftTarget;
                    if (newW >= Constraints.MIN_WINDOW_WIDTH) {
                        r.x = leftTarget;
                        r.width = newW;
                    }
                }
            } else {
                const newEdge = coupling.movingSide === 'south'
                    ? curRect.y + curRect.height
                    : curRect.y;

                for (const c of coupling.topOfSplit) {
                    const r = ensureTarget(c);
                    const bottomTarget = newEdge - (coupling.movingSide === 'north' ? gap : 0);
                    const newH = bottomTarget - r.y;
                    if (newH >= Constraints.MIN_WINDOW_HEIGHT)
                        r.height = newH;
                }
                for (const c of coupling.bottomOfSplit) {
                    const r = ensureTarget(c);
                    const bottomEdge = c.startRect.y + c.startRect.height;
                    const topTarget = newEdge + (coupling.movingSide === 'south' ? gap : 0);
                    const newH = bottomEdge - topTarget;
                    if (newH >= Constraints.MIN_WINDOW_HEIGHT) {
                        r.y = topTarget;
                        r.height = newH;
                    }
                }
            }
        }

        for (const {cand, rect} of targetUpdates.values()) {
            if (!cand.win.get_compositor_private() || cand.win.is_fullscreen?.())
                continue;
            if (typeof cand.win.allows_resize === 'function' && !cand.win.allows_resize())
                continue;
            const live = cand.win.get_frame_rect();
            if (live.x !== rect.x || live.y !== rect.y ||
                live.width !== rect.width || live.height !== rect.height) {
                safeMoveResizeFrame(cand.win, rect);
                cand.entry.rect = cloneRect(rect);
            }
        }
    }

    endResizeSession() {
        if (!this._resizeSession)
            return;
        this.updateResizeSession();
        this._resizeSession = null;
    }

    destroy() {
        if (this._squareSettingId && this._settings) {
            this._settings.disconnect(this._squareSettingId);
            this._squareSettingId = 0;
        }
        for (const id of this._settleTimeoutIds)
            GLib.source_remove(id);
        this._settleTimeoutIds.clear();

        for (const win of [...this._snapped.keys()])
            this._removeEntry(win);
        this._snapped.clear();
        this._resizeSession = null;
        this._settings = null;
    }
}
