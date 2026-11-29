import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    GestureAxisLock,
    LayoutMetrics,
    SettingsKey,
    ThreeFingerDownAction,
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
 *  - 3-finger down on desktop defaults to Show Desktop (minimize all), and 3-finger up
 *    right after restores them (otherwise opens GNOME Overview / Task View)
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
     * App Switcher or desktop Show Desktop / Restore action is active.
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

    _handleThreeFingerUpdate(event) {
        const [dx, dy] = event.get_gesture_motion_delta_unaccelerated();

        // If already locked to the 2D App Switcher, feed both horizontal (dx) and
        // vertical (dy) motion directly into the switcher's 2D grid controller.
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

            if (Math.abs(this._accumDx) >= Math.abs(this._accumDy) && !Main.overview.visible) {
                // Horizontal 3-finger motion -> Open the Windows 10/11-style 2D App Switcher
                this._axisLock = GestureAxisLock.HORIZONTAL_SWITCHER;
                this._suppressOverviewSwipeTracker();

                const opened = this._appSwitcher.open({
                    grabModal: false,
                    initialSelectionOffset: this._getInitialSelectionOffset(this._accumDx > 0),
                });

                if (!opened) {
                    this._axisLock = GestureAxisLock.UNDECIDED;
                    this._restoreOverviewSwipeTracker();
                    return Clutter.EVENT_PROPAGATE;
                }
                return Clutter.EVENT_STOP;
            } else if (!Main.overview.visible && this._accumDy > 0) {
                // Downward 3-finger motion from Desktop -> suppress native Overview tracker
                this._axisLock = GestureAxisLock.VERTICAL_DOWN_DESKTOP;
                this._suppressOverviewSwipeTracker();
            } else if (!Main.overview.visible && this._accumDy < 0 &&
                this._windowManager.hasShowDesktopWindows()) {
                // Upward 3-finger motion immediately after Show Desktop -> restore windows
                this._axisLock = GestureAxisLock.VERTICAL_RESTORE_DESKTOP;
                this._suppressOverviewSwipeTracker();
            } else {
                // Upward 3-finger motion or gesture inside Overview -> native Overview SwipeTracker
                this._axisLock = GestureAxisLock.VERTICAL_OVERVIEW;
            }
        }

        if (this._axisLock === GestureAxisLock.VERTICAL_DOWN_DESKTOP) {
            if (!this._verticalActionTriggered &&
                this._accumDy >= LayoutMetrics.VERTICAL_ACTION_THRESHOLD_PX) {
                this._verticalActionTriggered = true;
                const action = this._settings.get_string(
                    SettingsKey.THREE_FINGER_DOWN_ACTION
                );

                if (action === ThreeFingerDownAction.OVERVIEW)
                    Main.overview.show();
                else if (action === ThreeFingerDownAction.SHOW_DESKTOP)
                    this._windowManager.toggleShowDesktop();
            }
            return Clutter.EVENT_STOP;
        }

        if (this._axisLock === GestureAxisLock.VERTICAL_RESTORE_DESKTOP) {
            if (!this._verticalActionTriggered &&
                Math.abs(this._accumDy) >= LayoutMetrics.VERTICAL_ACTION_THRESHOLD_PX) {
                this._verticalActionTriggered = true;
                this._windowManager.restoreShowDesktop();
            }
            return Clutter.EVENT_STOP;
        }

        // In VERTICAL_OVERVIEW: let GNOME 50's Overview SwipeTracker handle vertical 1:1 tracking
        return Clutter.EVENT_PROPAGATE;
    }

    _handleThreeFingerEnd(cancelled) {
        this._setWorkspaceTouchpadGesturesEnabled(true);

        if (this._axisLock === GestureAxisLock.VERTICAL_DOWN_DESKTOP ||
            this._axisLock === GestureAxisLock.VERTICAL_RESTORE_DESKTOP) {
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
        const defaultHandler = Main.wm._startSwitcher.bind(Main.wm);
        Main.wm.setCustomKeybindingHandler(
            'switch-applications',
            Shell.ActionMode.NORMAL,
            defaultHandler
        );
        Main.wm.setCustomKeybindingHandler(
            'switch-applications-backward',
            Shell.ActionMode.NORMAL,
            defaultHandler
        );
        Main.wm.setCustomKeybindingHandler(
            'switch-windows',
            Shell.ActionMode.NORMAL,
            defaultHandler
        );
        Main.wm.setCustomKeybindingHandler(
            'switch-windows-backward',
            Shell.ActionMode.NORMAL,
            defaultHandler
        );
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
