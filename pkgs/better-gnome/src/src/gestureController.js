import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    GestureAxisLock,
    LayoutMetrics,
    SettingsKey,
    ThreeFingerVerticalAction,
} from './constants.js';

function primaryModifier(mask) {
    if (mask === 0)
        return 0;

    let primary = 1;
    while (mask > 1) {
        mask >>= 1;
        primary <<= 1;
    }
    return primary;
}

/**
 * Coordinates GNOME 50 touchpad gestures in Windows 10/11 style:
 *  - Enforces 4-finger-only horizontal workspace switching (desktop & overview)
 *  - 3-finger left/right opens the 2D Thumbnail App Switcher and activates on release
 *  - 3-finger up and 3-finger down are both configurable (Overview, Show Desktop,
 *    App Switcher, or Disabled)
 */
export class GestureController {
    /**
     * @param {object} params
     * @param {import('gi://Gio').default.Settings} params.settings
     * @param {import('./windowManager.js').WindowManager} params.windowManager
     * @param {import('./appSwitcherPopup.js').AppSwitcherPopup} params.appSwitcher
     */
    constructor({settings, windowManager, appSwitcher}) {
        this._settings = settings;
        this._windowManager = windowManager;
        this._appSwitcher = appSwitcher;

        this._stageCaptureId = 0;
        this._settingsChangedId = 0;
        this._overviewTrackerSuppressed = false;
        this._workspaceTrackersSuppressed = false;
        this._altTabOverridden = false;

        this._resetGestureState();
    }

    _resetGestureState() {
        this._axisLock = GestureAxisLock.UNDECIDED;
        this._accumDx = 0;
        this._accumDy = 0;
        this._startedWhileSwitcherOpen = false;
        this._verticalActionTriggered = false;
        this._pendingVerticalAction = null;
    }

    enable() {
        this._stageCaptureId = global.stage.connect(
            'captured-event::touchpad',
            (_actor, event) => this._onTouchpadEvent(event)
        );

        this._settingsChangedId = this._settings.connect(
            `changed::${SettingsKey.OVERRIDE_ALT_TAB}`,
            () => this._syncAltTabOverride()
        );
        this._syncAltTabOverride();
    }

    disable() {
        this._restoreAltTabOverride();

        if (this._settingsChangedId) {
            this._settings.disconnect(this._settingsChangedId);
            this._settingsChangedId = 0;
        }

        if (this._stageCaptureId) {
            global.stage.disconnect(this._stageCaptureId);
            this._stageCaptureId = 0;
        }

        this._restoreOverviewSwipeTracker();
        this._setWorkspaceTouchpadGesturesEnabled(true);
        this._resetGestureState();
    }

    /**
     * Suppresses or restores GNOME 50's horizontal workspace TouchpadSwipeGestures
     * so 3-finger horizontal swipes never trigger workspace switching while
     * 4-finger swipes continue to work natively on both Desktop and Overview.
     *
     * @param {boolean} enabled
     */
    _setWorkspaceTouchpadGesturesEnabled(enabled) {
        if (!enabled && this._workspaceTrackersSuppressed)
            return;
        if (enabled && !this._workspaceTrackersSuppressed)
            return;

        const candidateTrackers = [
            Main.wm._workspaceAnimation?._swipeTracker,
            Main.overview._overview?._controls?._workspacesDisplay?._swipeTracker,
        ];

        for (const tracker of candidateTrackers) {
            const touchpadGesture = tracker?._touchpadGesture;
            if (touchpadGesture)
                touchpadGesture.enabled = enabled ? tracker.enabled : false;
        }

        this._workspaceTrackersSuppressed = !enabled;
    }

    /**
     * Temporarily suppresses Main.overview._swipeTracker while the 3-finger 2D
     * App Switcher or a custom vertical 3-finger action is active.
     */
    _suppressOverviewSwipeTracker() {
        if (this._overviewTrackerSuppressed)
            return;
        if (Main.overview._swipeTracker) {
            Main.overview._swipeTracker.enabled = false;
            this._overviewTrackerSuppressed = true;
        }
    }

    _restoreOverviewSwipeTracker() {
        if (!this._overviewTrackerSuppressed)
            return;
        if (Main.overview._swipeTracker)
            Main.overview._swipeTracker.enabled = true;
        this._overviewTrackerSuppressed = false;
    }

    /**
     * Called when the AppSwitcherPopup closes (e.g. via Escape, click, or Enter).
     */
    onSwitcherClosed() {
        this._restoreOverviewSwipeTracker();
    }

    /**
     * Handles Clutter touchpad swipe events on global.stage (GNOME 50 / Clutter 18).
     *
     * @param {Clutter.Event} event
     * @returns {boolean} Clutter.EVENT_STOP or Clutter.EVENT_PROPAGATE
     */
    _onTouchpadEvent(event) {
        if (event.type() !== Clutter.EventType.TOUCHPAD_SWIPE)
            return Clutter.EVENT_PROPAGATE;

        // Avoid interfering while the user is actively moving/resizing a window
        const grabOp = global.display.get_grab_op?.();
        if (grabOp !== undefined && grabOp !== Meta.GrabOp.NONE && !this._appSwitcher.isOpen)
            return Clutter.EVENT_PROPAGATE;

        const fingerCount = event.get_touchpad_gesture_finger_count();

        // Ensure 4-finger gestures always reach GNOME's workspace SwipeTrackers
        if (fingerCount >= 4) {
            this._setWorkspaceTouchpadGesturesEnabled(true);
            return Clutter.EVENT_PROPAGATE;
        }

        if (fingerCount !== 3)
            return Clutter.EVENT_PROPAGATE;

        const phase = event.get_gesture_phase();

        switch (phase) {
        case Clutter.TouchpadGesturePhase.BEGIN:
            return this._handleThreeFingerBegin();

        case Clutter.TouchpadGesturePhase.UPDATE:
            return this._handleThreeFingerUpdate(event);

        case Clutter.TouchpadGesturePhase.END:
            return this._handleThreeFingerEnd(false);

        case Clutter.TouchpadGesturePhase.CANCEL:
            return this._handleThreeFingerEnd(true);

        default:
            return Clutter.EVENT_PROPAGATE;
        }
    }

    _handleThreeFingerBegin() {
        this._accumDx = 0;
        this._accumDy = 0;
        this._verticalActionTriggered = false;
        this._pendingVerticalAction = null;

        // Prevent workspace SwipeTrackers from picking up 3-finger horizontal swipes
        this._setWorkspaceTouchpadGesturesEnabled(false);

        if (this._appSwitcher.isOpen) {
            this._startedWhileSwitcherOpen = true;
            this._axisLock = GestureAxisLock.HORIZONTAL_SWITCHER;
            this._appSwitcher.resetScrubAccumulators();
            this._suppressOverviewSwipeTracker();
            return Clutter.EVENT_STOP;
        }

        this._startedWhileSwitcherOpen = false;
        this._axisLock = GestureAxisLock.UNDECIDED;
        return Clutter.EVENT_PROPAGATE;
    }

    _openSwitcherFromGesture(forward) {
        this._axisLock = GestureAxisLock.HORIZONTAL_SWITCHER;
        this._suppressOverviewSwipeTracker();

        const opened = this._appSwitcher.open({
            grabModal: false,
            initialSelectionOffset: this._getInitialSelectionOffset(forward),
        });

        if (!opened) {
            this._axisLock = GestureAxisLock.UNDECIDED;
            this._restoreOverviewSwipeTracker();
            return Clutter.EVENT_PROPAGATE;
        }
        return Clutter.EVENT_STOP;
    }

    _lockVerticalGesture(isUp) {
        const key = isUp
            ? SettingsKey.THREE_FINGER_UP_ACTION
            : SettingsKey.THREE_FINGER_DOWN_ACTION;
        const action = this._settings.get_string(key);

        if (Main.overview.visible) {
            if (action === ThreeFingerVerticalAction.DISABLED) {
                this._axisLock = GestureAxisLock.VERTICAL_CUSTOM;
                this._pendingVerticalAction = null;
                this._suppressOverviewSwipeTracker();
                return Clutter.EVENT_STOP;
            }
            this._axisLock = GestureAxisLock.VERTICAL_OVERVIEW;
            return Clutter.EVENT_PROPAGATE;
        }

        switch (action) {
        case ThreeFingerVerticalAction.APP_SWITCHER:
            return this._openSwitcherFromGesture(true);

        case ThreeFingerVerticalAction.OVERVIEW:
            if (isUp) {
                if (this._windowManager.hasShowDesktopWindows()) {
                    this._axisLock = GestureAxisLock.VERTICAL_CUSTOM;
                    this._pendingVerticalAction = () => this._windowManager.restoreShowDesktop();
                    this._suppressOverviewSwipeTracker();
                    return Clutter.EVENT_STOP;
                }
                this._axisLock = GestureAxisLock.VERTICAL_OVERVIEW;
                return Clutter.EVENT_PROPAGATE;
            }
            this._axisLock = GestureAxisLock.VERTICAL_CUSTOM;
            this._pendingVerticalAction = () => Main.overview.show();
            this._suppressOverviewSwipeTracker();
            return Clutter.EVENT_STOP;

        case ThreeFingerVerticalAction.SHOW_DESKTOP:
            this._axisLock = GestureAxisLock.VERTICAL_CUSTOM;
            this._pendingVerticalAction = () => this._windowManager.toggleShowDesktop();
            this._suppressOverviewSwipeTracker();
            return Clutter.EVENT_STOP;

        case ThreeFingerVerticalAction.CLOSE_OVERVIEW_ONLY:
        case ThreeFingerVerticalAction.DISABLED:
        default:
            this._axisLock = GestureAxisLock.VERTICAL_CUSTOM;
            this._pendingVerticalAction = null;
            this._suppressOverviewSwipeTracker();
            return Clutter.EVENT_STOP;
        }
    }

    _handleThreeFingerUpdate(event) {
        const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();

        // If already locked to the 2D App Switcher, feed both horizontal (dx) and
        // vertical (dy) motion directly into the switcher's 2D spatial cursor.
        if (this._axisLock === GestureAxisLock.HORIZONTAL_SWITCHER) {
            this._appSwitcher.handleTouchpadScrub(dx, dy, false);
            return Clutter.EVENT_STOP;
        }

        this._accumDx += dx;
        this._accumDy += dy;

        if (this._axisLock === GestureAxisLock.UNDECIDED) {
            const distance = Math.hypot(this._accumDx, this._accumDy);
            if (distance < LayoutMetrics.DIRECTION_LOCK_THRESHOLD_PX)
                return Clutter.EVENT_PROPAGATE;

            if (Math.abs(this._accumDx) >= Math.abs(this._accumDy)) {
                if (Main.overview.visible) {
                    this._axisLock = GestureAxisLock.VERTICAL_OVERVIEW;
                    return Clutter.EVENT_STOP;
                }
                return this._openSwitcherFromGesture(this._accumDx > 0);
            }

            const result = this._lockVerticalGesture(this._accumDy < 0);
            if (this._axisLock !== GestureAxisLock.VERTICAL_CUSTOM)
                return result;
        }

        if (this._axisLock === GestureAxisLock.VERTICAL_CUSTOM) {
            if (!this._verticalActionTriggered &&
                this._pendingVerticalAction &&
                Math.abs(this._accumDy) >= LayoutMetrics.VERTICAL_ACTION_THRESHOLD_PX) {
                this._verticalActionTriggered = true;
                this._pendingVerticalAction();
            }
            return Clutter.EVENT_STOP;
        }

        // In VERTICAL_OVERVIEW: let GNOME 50's Overview SwipeTracker handle vertical 1:1 tracking
        return Clutter.EVENT_PROPAGATE;
    }

    _handleThreeFingerEnd(cancelled) {
        this._setWorkspaceTouchpadGesturesEnabled(true);

        if (this._axisLock === GestureAxisLock.VERTICAL_CUSTOM) {
            this._restoreOverviewSwipeTracker();
            this._resetGestureState();
            return Clutter.EVENT_STOP;
        }

        if (this._axisLock === GestureAxisLock.HORIZONTAL_SWITCHER) {
            const releaseToActivate = this._settings.get_boolean(
                SettingsKey.RELEASE_TO_ACTIVATE
            );

            if (cancelled) {
                if (!this._startedWhileSwitcherOpen) {
                    this._appSwitcher.close(false);
                    this._restoreOverviewSwipeTracker();
                } else {
                    this._appSwitcher.ensureModal();
                }
            } else if (releaseToActivate) {
                // Windows 10/11 behavior: always switch to selected window on finger lift
                this._appSwitcher.close(true);
                this._restoreOverviewSwipeTracker();
            } else {
                this._appSwitcher.ensureModal();
            }

            this._resetGestureState();
            return Clutter.EVENT_STOP;
        }

        this._resetGestureState();
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * Optionally binds Alt+Tab (`switch-applications` / `switch-windows`) to the 2D Switcher.
     */
    _syncAltTabOverride() {
        const shouldOverride = this._settings.get_boolean(SettingsKey.OVERRIDE_ALT_TAB);
        if (shouldOverride && !this._altTabOverridden) {
            Main.wm.setCustomKeybindingHandler(
                'switch-applications',
                Shell.ActionMode.NORMAL,
                this._onAltTabTriggered.bind(this)
            );
            Main.wm.setCustomKeybindingHandler(
                'switch-applications-backward',
                Shell.ActionMode.NORMAL,
                this._onAltTabTriggered.bind(this)
            );
            Main.wm.setCustomKeybindingHandler(
                'switch-windows',
                Shell.ActionMode.NORMAL,
                this._onAltTabTriggered.bind(this)
            );
            Main.wm.setCustomKeybindingHandler(
                'switch-windows-backward',
                Shell.ActionMode.NORMAL,
                this._onAltTabTriggered.bind(this)
            );
            this._altTabOverridden = true;
        } else if (!shouldOverride && this._altTabOverridden) {
            this._restoreAltTabOverride();
        }
    }

    _restoreAltTabOverride() {
        if (!this._altTabOverridden)
            return;
        if (typeof Main.wm._startSwitcher === 'function') {
            const defaultHandler = Main.wm._startSwitcher.bind(Main.wm);
            for (const key of [
                'switch-applications',
                'switch-applications-backward',
                'switch-windows',
                'switch-windows-backward',
            ]) {
                Main.wm.setCustomKeybindingHandler(
                    key,
                    Shell.ActionMode.NORMAL,
                    defaultHandler
                );
            }
        }
        this._altTabOverridden = false;
    }

    _getInitialSelectionOffset(forward) {
        if (!forward)
            return -1;
        const focusedWindow = global.display.focus_window;
        const hasFocusedWindow = Boolean(focusedWindow && !focusedWindow.minimized);
        return hasFocusedWindow ? 1 : 0;
    }

    _onAltTabTriggered(_display, _window, _event, binding) {
        const backward = binding.get_name().endsWith('-backward');
        if (!this._appSwitcher.isOpen) {
            this._suppressOverviewSwipeTracker();
            const opened = this._appSwitcher.open({
                grabModal: true,
                initialSelectionOffset: this._getInitialSelectionOffset(!backward),
                modifierMask: primaryModifier(binding.get_mask()),
            });
            if (!opened)
                this._restoreOverviewSwipeTracker();
        } else {
            this._appSwitcher.moveHorizontal(backward ? -1 : 1, true);
        }
    }
}
