import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Constraints, SettingsKey, Timing} from './src/constants.js';
import {
    detectEdgeTarget,
    findAdjacentMonitor,
    findCompanionZone,
    getNextKeyboardAction,
    isSnappableWindow,
    isWindowMaximized,
} from './src/layoutMath.js';
import {SnapAssistPopup} from './src/snapAssistPopup.js';
import {SnapManager} from './src/snapManager.js';
import {SnapOverlay} from './src/snapOverlay.js';

const MUTTER_SCHEMA = 'org.gnome.mutter';
const MUTTER_KEYS_SCHEMA = 'org.gnome.mutter.keybindings';
const WM_KEYS_SCHEMA = 'org.gnome.desktop.wm.keybindings';

/**
 * GWSnap — Windows 11-inspired window snapping for GNOME Shell 50.
 * Supports drag-to-halves/quarters, optional top Snap Layouts drop-down bar,
 * optional Snap Assist picker, linked split-border resizing, and Super+Arrows.
 */
export default class GwsnapExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._snapManager = new SnapManager(this._settings);
        this._overlay = new SnapOverlay();
        this._snapAssist = new SnapAssistPopup({snapManager: this._snapManager});

        this._dragState = null;
        this._dragPollId = 0;
        this._resizePollId = 0;
        this._assistTimeoutId = 0;
        this._dropSnapIdleId = 0;

        this._savedConflictingBindings = [];
        this._savedEdgeTiling = null;

        this._disableBuiltinEdgeTiling();

        this._grabBeginId = global.display.connect('grab-op-begin', (_d, win, op) => {
            this._onGrabBegin(win, op);
        });
        this._grabEndId = global.display.connect('grab-op-end', (_d, win, op) => {
            this._onGrabEnd(win, op);
        });

        this._keySettingsId = this._settings.connect(
            `changed::${SettingsKey.KEYBOARD_TILING}`,
            () => this._syncKeyboardBindings()
        );
        this._shortcutChangeIds = [
            SettingsKey.SNAP_LEFT_SHORTCUT,
            SettingsKey.SNAP_RIGHT_SHORTCUT,
            SettingsKey.SNAP_UP_SHORTCUT,
            SettingsKey.SNAP_DOWN_SHORTCUT,
        ].map(key => this._settings.connect(`changed::${key}`, () => this._syncKeyboardBindings()));

        this._syncKeyboardBindings();
    }

    _disableBuiltinEdgeTiling() {
        try {
            const mutter = new Gio.Settings({schema_id: MUTTER_SCHEMA});
            this._savedEdgeTiling = mutter.get_boolean('edge-tiling');
            if (this._savedEdgeTiling)
                mutter.set_boolean('edge-tiling', false);
        } catch {
            this._savedEdgeTiling = null;
        }
    }

    _restoreBuiltinEdgeTiling() {
        if (this._savedEdgeTiling === true) {
            try {
                const mutter = new Gio.Settings({schema_id: MUTTER_SCHEMA});
                mutter.set_boolean('edge-tiling', true);
            } catch {
                // Ignore schema errors on teardown
            }
        }
        this._savedEdgeTiling = null;
    }

    _clearConflictingKeybindings() {
        const claimed = new Set([
            ...this._settings.get_strv(SettingsKey.SNAP_LEFT_SHORTCUT),
            ...this._settings.get_strv(SettingsKey.SNAP_RIGHT_SHORTCUT),
            ...this._settings.get_strv(SettingsKey.SNAP_UP_SHORTCUT),
            ...this._settings.get_strv(SettingsKey.SNAP_DOWN_SHORTCUT),
        ].map(s => s.toLowerCase()));

        if (claimed.size === 0)
            return;

        const targets = [
            {schema: MUTTER_KEYS_SCHEMA, keys: ['toggle-tiled-left', 'toggle-tiled-right']},
            {schema: WM_KEYS_SCHEMA, keys: ['maximize', 'unmaximize']},
        ];

        for (const group of targets) {
            try {
                const gs = new Gio.Settings({schema_id: group.schema});
                for (const key of group.keys) {
                    const current = gs.get_strv(key);
                    const filtered = current.filter(accel => !claimed.has(accel.toLowerCase()));
                    if (filtered.length !== current.length) {
                        this._savedConflictingBindings.push({schema: group.schema, key, value: current});
                        gs.set_strv(key, filtered);
                    }
                }
            } catch {
                // Ignore unavailable schema keys
            }
        }
    }

    _restoreConflictingKeybindings() {
        for (const saved of this._savedConflictingBindings) {
            try {
                const gs = new Gio.Settings({schema_id: saved.schema});
                gs.set_strv(saved.key, saved.value);
            } catch {
                // Ignore restore errors
            }
        }
        this._savedConflictingBindings = [];
    }

    _syncKeyboardBindings() {
        this._removeKeyboardBindings();
        this._restoreConflictingKeybindings();

        if (!this._settings.get_boolean(SettingsKey.KEYBOARD_TILING))
            return;

        this._clearConflictingKeybindings();

        const bindings = [
            [SettingsKey.SNAP_LEFT_SHORTCUT, 'left'],
            [SettingsKey.SNAP_RIGHT_SHORTCUT, 'right'],
            [SettingsKey.SNAP_UP_SHORTCUT, 'up'],
            [SettingsKey.SNAP_DOWN_SHORTCUT, 'down'],
        ];
        for (const [key, dir] of bindings) {
            Main.wm.addKeybinding(
                key,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL,
                () => this._handleKeyboardSnap(dir)
            );
        }
    }

    _removeKeyboardBindings() {
        for (const key of [
            SettingsKey.SNAP_LEFT_SHORTCUT,
            SettingsKey.SNAP_RIGHT_SHORTCUT,
            SettingsKey.SNAP_UP_SHORTCUT,
            SettingsKey.SNAP_DOWN_SHORTCUT,
        ]) {
            try {
                Main.wm.removeKeybinding(key);
            } catch {
                // Not registered
            }
        }
    }

    _handleKeyboardSnap(direction) {
        const win = global.display.focus_window;
        if (!isSnappableWindow(win))
            return;

        this._snapAssist.close();

        const state = this._snapManager.getSnapState(win);
        const maximized = isWindowMaximized(win);
        const action = getNextKeyboardAction(state?.zoneId || null, maximized, direction);

        if (action.type === 'none')
            return;

        if (action.type === 'restore') {
            this._snapManager.restoreWindow(win);
            return;
        }

        if (action.type === 'minimize') {
            if (win.can_minimize())
                win.minimize();
            return;
        }

        let targetMonitor = win.get_monitor();
        if (action.type === 'monitor-left' || action.type === 'monitor-right') {
            const adj = findAdjacentMonitor(
                Main.layoutManager.monitors,
                targetMonitor,
                action.type === 'monitor-left' ? -1 : 1
            );
            if (adj === -1)
                return;
            targetMonitor = adj;
        }

        const result = this._snapManager.snapWindow(win, action.zone, targetMonitor);
        if (result)
            this._maybeShowSnapAssist(win, action.zone, null, targetMonitor);
    }

    _onGrabBegin(win, grabOp) {
        this._cancelAssistTimeout();
        this._cancelDropSnapIdle();
        this._snapAssist.close();

        if (!isSnappableWindow(win))
            return;

        const isMoveOp =
            grabOp === Meta.GrabOp.MOVING ||
            grabOp === Meta.GrabOp.KEYBOARD_MOVING ||
            (Meta.GrabOp.MOVING_UNCONSTRAINED !== undefined &&
                grabOp === Meta.GrabOp.MOVING_UNCONSTRAINED);

        if (isMoveOp) {
            const [startPx, startPy] = global.get_pointer();
            const isCurrentlySnapped =
                Boolean(this._snapManager.getSnapState(win)) || isWindowMaximized(win);

            this._dragState = {
                win,
                startPx,
                startPy,
                unsnappedPending: isCurrentlySnapped,
                pendingTarget: null,
                pendingSiblings: null,
                pendingMonitor: win.get_monitor(),
            };
            this._startDragPoll();
            return;
        }

        if (this._snapManager.beginResizeSession(win, grabOp))
            this._startResizePoll();
    }

    _cancelDropSnapIdle() {
        if (this._dropSnapIdleId) {
            GLib.source_remove(this._dropSnapIdleId);
            this._dropSnapIdleId = 0;
        }
    }

    _onGrabEnd(win, _grabOp) {
        this._stopDragPoll();
        this._stopResizePoll();
        this._snapManager.endResizeSession();

        if (this._dragState && this._dragState.win === win) {
            const {pendingTarget, pendingSiblings, pendingMonitor, unsnappedPending} = this._dragState;
            this._dragState = null;

            if (pendingTarget) {
                // Hide preview cleanly on drop and defer snap 1 tick so Mutter finishes
                // exiting end_grab_op before move_resize_frame runs (prevents drop stutter).
                this._overlay.hideImmediate();
                this._cancelDropSnapIdle();
                this._dropSnapIdleId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
                    this._dropSnapIdleId = 0;
                    if (!win.get_compositor_private())
                        return GLib.SOURCE_REMOVE;
                    const res = this._snapManager.snapWindow(win, pendingTarget, pendingMonitor);
                    if (res)
                        this._maybeShowSnapAssist(win, pendingTarget, pendingSiblings, pendingMonitor);
                    return GLib.SOURCE_REMOVE;
                });
            } else if (unsnappedPending) {
                // Nudged slightly (< UNSNAP_DRAG_DISTANCE_PX): keep locked in grid slot
                this._overlay.hideImmediate();
                this._cancelDropSnapIdle();
                this._dropSnapIdleId = GLib.idle_add(GLib.PRIORITY_HIGH, () => {
                    this._dropSnapIdleId = 0;
                    if (win.get_compositor_private())
                        this._snapManager.reapplyCurrentSnap(win);
                    return GLib.SOURCE_REMOVE;
                });
            } else {
                this._overlay.hideAll();
            }
            return;
        }

        this._dragState = null;
        this._overlay.hideAll();
    }

    _startDragPoll() {
        this._stopDragPoll();
        this._dragPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Timing.DRAG_POLL_MS, () => {
            if (!this._dragState) {
                this._dragPollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._updateDragState();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopDragPoll() {
        if (this._dragPollId) {
            GLib.source_remove(this._dragPollId);
            this._dragPollId = 0;
        }
    }

    _startResizePoll() {
        this._stopResizePoll();
        this._resizePollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Timing.RESIZE_POLL_MS, () => {
            if (!this._snapManager?.hasResizeSession()) {
                this._resizePollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._snapManager.updateResizeSession();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopResizePoll() {
        if (this._resizePollId) {
            GLib.source_remove(this._resizePollId);
            this._resizePollId = 0;
        }
    }

    _updateDragState() {
        const ds = this._dragState;
        if (!ds || !ds.win.get_compositor_private()) {
            this._overlay.hideAll();
            this._dragState = null;
            this._stopDragPoll();
            return;
        }

        const [px, py] = global.get_pointer();

        // Restore a previously snapped window cleanly once dragged beyond threshold
        if (ds.unsnappedPending) {
            const dist = Math.hypot(px - ds.startPx, py - ds.startPy);
            if (dist >= Constraints.UNSNAP_DRAG_DISTANCE_PX) {
                ds.unsnappedPending = false;
                this._snapManager.restoreWindow(ds.win, px, py);
            }
        }

        const monitorIndex = this._snapManager.getMonitorIndexAtPointer(px, py);
        const workArea = this._snapManager.getWorkArea(monitorIndex);
        const gap = this._snapManager.getGap();
        const threshold = this._settings.get_int(SettingsKey.EDGE_THRESHOLD);
        const showSnapBar = this._settings.get_boolean(SettingsKey.SHOW_SNAP_BAR);
        const squareCorners = this._settings.get_boolean(SettingsKey.SQUARE_TILED_WINDOWS);

        // If Snap Bar is open and pointer stays near top/inside it, hit-test its zones first
        if (showSnapBar && this._overlay.isBarVisible &&
            this._overlay.isPointerInBarVicinity(px, py, workArea)) {
            const barHit = this._overlay.hitTestBar(px, py, workArea, gap);
            if (barHit) {
                ds.pendingTarget = barHit.zone;
                ds.pendingSiblings = barHit.siblings;
                ds.pendingMonitor = monitorIndex;
                const adaptedRect = this._snapManager.computeZoneRectForWindow(
                    ds.win,
                    barHit.zone,
                    monitorIndex
                );
                this._overlay.showPreview(adaptedRect, ds.win.get_frame_rect(), squareCorners);
            } else {
                ds.pendingTarget = null;
                ds.pendingSiblings = null;
                this._overlay.hidePreview();
            }
            return;
        }

        const edgeTarget = detectEdgeTarget(px, py, workArea, threshold, showSnapBar);

        if (!edgeTarget) {
            ds.pendingTarget = null;
            ds.pendingSiblings = null;
            this._overlay.hideAll();
            return;
        }

        if (edgeTarget.kind === 'snap-bar') {
            ds.pendingTarget = null;
            ds.pendingSiblings = null;
            this._overlay.hidePreview();
            this._overlay.showSnapBar(workArea);
            return;
        }

        this._overlay.hideSnapBar();
        ds.pendingTarget = edgeTarget.zone;
        ds.pendingSiblings = null;
        ds.pendingMonitor = monitorIndex;
        const targetRect = this._snapManager.computeZoneRectForWindow(
            ds.win,
            edgeTarget.zone,
            monitorIndex
        );
        this._overlay.showPreview(targetRect, ds.win.get_frame_rect(), squareCorners);
    }

    _cancelAssistTimeout() {
        if (this._assistTimeoutId) {
            GLib.source_remove(this._assistTimeoutId);
            this._assistTimeoutId = 0;
        }
    }

    _maybeShowSnapAssist(win, snappedZone, siblingZones, monitorIndex) {
        if (!this._settings.get_boolean(SettingsKey.SNAP_ASSIST))
            return;
        if (!snappedZone || snappedZone.isMaximize)
            return;

        this._cancelAssistTimeout();
        this._assistTimeoutId = GLib.timeout_add_once(
            GLib.PRIORITY_DEFAULT,
            Timing.SNAP_ASSIST_DELAY_MS,
            () => {
                this._assistTimeoutId = 0;
                if (!win.get_compositor_private())
                    return;
                const workArea = this._snapManager.getWorkArea(monitorIndex);
                const gap = this._snapManager.getGap();
                const siblings = this._snapManager.getSnappedSiblings(
                    monitorIndex,
                    win.get_workspace(),
                    win
                );
                const companion = findCompanionZone(snappedZone, siblingZones, workArea, siblings, gap);
                if (companion) {
                    this._snapAssist.open({
                        snappedWindow: win,
                        targetZone: companion.zone,
                        targetRect: companion.rect,
                        monitorIndex,
                    });
                }
            }
        );
    }

    disable() {
        this._stopDragPoll();
        this._stopResizePoll();
        this._cancelAssistTimeout();
        this._cancelDropSnapIdle();

        this._removeKeyboardBindings();
        this._restoreConflictingKeybindings();
        this._restoreBuiltinEdgeTiling();

        if (this._grabBeginId) {
            global.display.disconnect(this._grabBeginId);
            this._grabBeginId = 0;
        }
        if (this._grabEndId) {
            global.display.disconnect(this._grabEndId);
            this._grabEndId = 0;
        }
        if (this._keySettingsId && this._settings) {
            this._settings.disconnect(this._keySettingsId);
            this._keySettingsId = 0;
        }
        if (this._shortcutChangeIds && this._settings) {
            for (const id of this._shortcutChangeIds)
                this._settings.disconnect(id);
            this._shortcutChangeIds = [];
        }

        this._dragState = null;

        this._snapAssist?.destroy();
        this._snapAssist = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._snapManager?.destroy();
        this._snapManager = null;

        this._settings = null;
    }
}
