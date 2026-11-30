import Atspi from 'gi://Atspi';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import * as FocusCaretTracker from 'resource:///org/gnome/shell/ui/focusCaretTracker.js';
import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const EDGE_MARGIN = 12;
const CARET_GAP = 8;
const MAX_STALE_US = 12 * 1000 * 1000;

function isPointInsideRect(x, y, rect, tolerance = 24) {
    if (!rect)
        return false;
    return (
        x >= rect.x - tolerance &&
        x <= rect.x + rect.width + tolerance &&
        y >= rect.y - tolerance &&
        y <= rect.y + rect.height + tolerance
    );
}

function clampToWorkArea(x, y, width, height, workArea) {
    const minX = workArea.x + EDGE_MARGIN;
    const maxX = Math.max(minX, workArea.x + workArea.width - width - EDGE_MARGIN);
    const minY = workArea.y + EDGE_MARGIN;
    const maxY = Math.max(minY, workArea.y + workArea.height - height - EDGE_MARGIN);

    return {
        x: Math.round(Math.max(minX, Math.min(maxX, x))),
        y: Math.round(Math.max(minY, Math.min(maxY, y))),
    };
}

/**
 * Tracks the active text caret or focused text field across IBus, Mutter InputMethod,
 * and AT-SPI so GWClipb can open right beside the active input like Windows 11.
 */
export class CaretLocator {
    constructor() {
        this._paused = false;
        this._ibusRect = null;
        this._ibusWindow = null;
        this._ibusTimestamp = 0;

        this._atspiRect = null;
        this._atspiKind = null;
        this._atspiWindow = null;
        this._atspiTimestamp = 0;

        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            if (this._paused)
                return;
            const win = global.display.focus_window;
            if (win !== this._ibusWindow) {
                this._ibusRect = null;
                this._ibusWindow = null;
            }
            if (win !== this._atspiWindow) {
                this._atspiRect = null;
                this._atspiKind = null;
                this._atspiWindow = null;
            }
        });

        this._initIBusTracking();
        this._initAtspiTracking();
    }

    _initIBusTracking() {
        try {
            this._ibusManager = IBusManager.getIBusManager();
            this._ibusSignals = [
                this._ibusManager.connect('set-cursor-location', (_mgr, loc) => {
                    if (this._paused)
                        return;
                    this._scheduleDummyRead();
                    if (!loc || (loc.width === 0 && loc.height === 0 && loc.x === 0 && loc.y === 0))
                        return;
                    const win = global.display.focus_window;
                    if (!win)
                        return;
                    let rect = new Mtk.Rectangle({
                        x: loc.x,
                        y: loc.y,
                        width: loc.width,
                        height: loc.height,
                    });
                    if (typeof win.protocol_to_stage_rect === 'function')
                        rect = win.protocol_to_stage_rect(rect);
                    this._storeIBusRect(rect, win);
                }),
                this._ibusManager.connect('focus-out', () => {
                    if (this._paused)
                        return;
                    this._ibusRect = null;
                    this._ibusWindow = null;
                }),
            ];
        } catch {
            this._ibusManager = null;
            this._ibusSignals = [];
        }
    }

    _scheduleDummyRead() {
        if (this._dummyIdleId)
            return;
        this._dummyIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._dummyIdleId = 0;
            if (!this._paused) {
                const dummy = this._ibusManager?._candidatePopup?._dummyCursor;
                const win = global.display.focus_window;
                if (dummy && win && (dummy.x > 0 || dummy.y > 0) && (dummy.width > 0 || dummy.height > 0)) {
                    this._storeIBusRect(
                        {x: dummy.x, y: dummy.y, width: dummy.width, height: dummy.height},
                        win
                    );
                }
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _storeIBusRect(rect, win) {
        if (!rect || (rect.x <= 0 && rect.y <= 0))
            return;
        this._ibusRect = {
            x: rect.x,
            y: rect.y,
            width: Math.max(rect.width || 0, 2),
            height: Math.max(rect.height || 0, 18),
        };
        this._ibusWindow = win;
        this._ibusTimestamp = GLib.get_monotonic_time();
    }

    _initAtspiTracking() {
        // Only register global AT-SPI listeners if accessibility is already enabled,
        // avoiding synchronous 250ms AT-SPI D-Bus queries in normal desktop sessions.
        try {
            const iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
            if (!iface.get_boolean('toolkit-accessibility')) {
                this._caretTracker = null;
                this._caretSignals = [];
                return;
            }

            this._caretTracker = new FocusCaretTracker.FocusCaretTracker();
            this._caretSignals = [
                this._caretTracker.connect('caret-moved', (_caller, event) => {
                    if (!this._paused)
                        this._onAtspiCaretMoved(event);
                }),
                this._caretTracker.connect('focus-changed', (_caller, event) => {
                    if (!this._paused)
                        this._onAtspiFocusChanged(event);
                }),
            ];
            this._caretTracker.registerCaretListener();
            this._caretTracker.registerFocusListener();
        } catch {
            this._caretTracker = null;
            this._caretSignals = [];
        }
    }

    _toScreenSpace(accessible, extents) {
        const focusWindow = global.display.focus_window;
        if (!focusWindow || !extents)
            return null;
        if (extents.width === 0 && extents.height === 0)
            return null;

        try {
            let iter = accessible;
            while (iter) {
                if (iter.get_role() === Atspi.Role.APPLICATION) {
                    if (iter.get_name() === 'gnome-shell')
                        return null;
                    break;
                }
                iter = iter.get_parent();
            }
        } catch {
            // Continue with window conversion if accessible tree query fails
        }

        const winRect = focusWindow.get_client_content_rect();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        return {
            x: winRect.x + scale * extents.x,
            y: winRect.y + scale * extents.y,
            width: scale * extents.width,
            height: scale * extents.height,
        };
    }

    _onAtspiCaretMoved(event) {
        try {
            const text = event?.source?.get_text_iface?.();
            if (!text)
                return;
            const extents = text.get_character_extents(
                text.get_caret_offset(),
                Atspi.CoordType.WINDOW
            );
            const rect = this._toScreenSpace(event.source, extents);
            if (!rect)
                return;
            this._atspiRect = rect;
            this._atspiKind = 'caret';
            this._atspiWindow = global.display.focus_window;
            this._atspiTimestamp = GLib.get_monotonic_time();
        } catch {
            // Ignore transient AT-SPI errors
        }
    }

    _onAtspiFocusChanged(event) {
        try {
            if (!event || event.detail1 !== 1)
                return;
            const component = event.source?.get_component_iface?.();
            if (!component)
                return;
            const extents = component.get_extents(Atspi.CoordType.WINDOW);
            const rect = this._toScreenSpace(event.source, extents);
            if (!rect)
                return;
            // Only cache compact text-box/widget rects, not giant full-window containers
            if (rect.height > 200 && rect.width > 500)
                return;
            this._atspiRect = rect;
            this._atspiKind = 'focus';
            this._atspiWindow = global.display.focus_window;
            this._atspiTimestamp = GLib.get_monotonic_time();
        } catch {
            // Ignore transient AT-SPI errors
        }
    }

    setPaused(paused) {
        this._paused = paused;
    }

    _getLiveCaretRect(focusWindow, workArea) {
        const now = GLib.get_monotonic_time();
        const winFrame = focusWindow?.get_frame_rect?.() ?? null;

        const isUsable = rect => {
            if (!rect)
                return false;
            if (rect.x <= 0 && rect.y <= 0 && rect.width <= 0 && rect.height <= 0)
                return false;
            if (!isPointInsideRect(rect.x, rect.y, workArea, 0))
                return false;
            if (winFrame && !isPointInsideRect(rect.x, rect.y, winFrame, 32))
                return false;
            return true;
        };

        // 1. Live CandidatePopup._dummyCursor from IBus / Wayland text-input-v3
        const dummy = this._ibusManager?._candidatePopup?._dummyCursor;
        if (dummy && (dummy.width > 0 || dummy.height > 0)) {
            const dummyRect = {
                x: dummy.x,
                y: dummy.y,
                width: Math.max(dummy.width, 2),
                height: Math.max(dummy.height, 18),
            };
            if (isUsable(dummyRect))
                return dummyRect;
        }

        // 2. Cached IBus rect for current focus window
        if (this._ibusWindow === focusWindow &&
            now - this._ibusTimestamp < MAX_STALE_US &&
            isUsable(this._ibusRect))
            return this._ibusRect;

        // 3. Direct Mutter InputMethod cursor rect when IM focus is active
        if (Main.inputMethod?.currentFocus && Main.inputMethod?._cursorRect && focusWindow) {
            const cr = Main.inputMethod._cursorRect;
            if (cr.width > 0 || cr.height > 0 || cr.x > 0 || cr.y > 0) {
                let rect = new Mtk.Rectangle({
                    x: cr.x,
                    y: cr.y,
                    width: cr.width,
                    height: cr.height,
                });
                if (typeof focusWindow.protocol_to_stage_rect === 'function')
                    rect = focusWindow.protocol_to_stage_rect(rect);
                const imRect = {
                    x: rect.x,
                    y: rect.y,
                    width: Math.max(rect.width, 2),
                    height: Math.max(rect.height, 18),
                };
                if (isUsable(imRect))
                    return imRect;
            }
        }

        // 4. AT-SPI caret or compact focused text-entry box
        if (this._atspiWindow === focusWindow &&
            now - this._atspiTimestamp < MAX_STALE_US &&
            isUsable(this._atspiRect))
            return this._atspiRect;

        return null;
    }

    /**
     * Computes monitor-relative (x, y) coordinates for the popup panel.
     */
    computePopupPosition({monitorIndex, monitor, popupWidth, popupHeight, focusWindow, smartPosition}) {
        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIndex) || monitor;

        if (!smartPosition) {
            const centered = clampToWorkArea(
                workArea.x + Math.round((workArea.width - popupWidth) / 2),
                workArea.y + Math.round((workArea.height - popupHeight) / 2),
                popupWidth,
                popupHeight,
                workArea
            );
            return {x: centered.x - monitor.x, y: centered.y - monitor.y};
        }

        // Priority 1: Anchor right beside the active text caret or focused text field
        const caret = this._getLiveCaretRect(focusWindow, workArea);
        if (caret) {
            const belowY = caret.y + Math.max(caret.height, 18) + CARET_GAP;
            const aboveY = caret.y - popupHeight - CARET_GAP;
            const targetY = belowY + popupHeight + EDGE_MARGIN <= workArea.y + workArea.height
                ? belowY
                : aboveY >= workArea.y + EDGE_MARGIN
                    ? aboveY
                    : belowY;

            const pos = clampToWorkArea(caret.x - 24, targetY, popupWidth, popupHeight, workArea);
            return {x: pos.x - monitor.x, y: pos.y - monitor.y};
        }

        // Priority 2: Mouse pointer when inside the focused window (or on empty desktop)
        const [px, py] = global.get_pointer();
        const winFrame = focusWindow?.get_frame_rect?.() ?? null;
        if (isPointInsideRect(px, py, workArea, 0) &&
            (!winFrame || isPointInsideRect(px, py, winFrame, 0))) {
            const rightX = px + 14;
            const leftX = px - popupWidth - 14;
            const targetX = rightX + popupWidth + EDGE_MARGIN <= workArea.x + workArea.width
                ? rightX
                : leftX;

            const belowY = py + 16;
            const aboveY = py - popupHeight - 12;
            const targetY = belowY + popupHeight + EDGE_MARGIN <= workArea.y + workArea.height
                ? belowY
                : aboveY;

            const pos = clampToWorkArea(targetX, targetY, popupWidth, popupHeight, workArea);
            return {x: pos.x - monitor.x, y: pos.y - monitor.y};
        }

        // Priority 3: Windows 11-style bottom-right corner of focused window or work area
        const anchorRect = winFrame || workArea;
        const corner = clampToWorkArea(
            anchorRect.x + anchorRect.width - popupWidth - 20,
            anchorRect.y + anchorRect.height - popupHeight - 20,
            popupWidth,
            popupHeight,
            workArea
        );
        return {x: corner.x - monitor.x, y: corner.y - monitor.y};
    }

    destroy() {
        if (this._dummyIdleId) {
            GLib.source_remove(this._dummyIdleId);
            this._dummyIdleId = 0;
        }
        if (this._focusWindowId) {
            global.display.disconnect(this._focusWindowId);
            this._focusWindowId = 0;
        }
        if (this._ibusManager && this._ibusSignals) {
            for (const id of this._ibusSignals)
                this._ibusManager.disconnect(id);
            this._ibusSignals = [];
        }
        this._ibusManager = null;

        if (this._caretTracker) {
            try {
                for (const id of this._caretSignals || [])
                    this._caretTracker.disconnect(id);
                this._caretTracker.deregisterCaretListener();
                this._caretTracker.deregisterFocusListener();
            } catch {
                // Ignore cleanup errors
            }
            this._caretSignals = [];
            this._caretTracker = null;
        }
    }
}
